import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createLogger } from "../../src/core/logger.ts";
import { getAdapter } from "../../src/adapters/index.ts";
import { openDatabase } from "../../src/ui/db/open.ts";
import { migrate } from "../../src/ui/db/migrate.ts";
import { seedDefaults } from "../../src/ui/db/seed.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { DEMO_ADAPTER_ID, buildDemoPlan, readingAt, useDemoSeed } from "../../src/ui/demoSeed.ts";

const silent = createLogger("error", () => {});
const NOW = Date.parse("2026-09-01T12:00:00.000Z");

/** The tables the seed writes, hashed row by row in a fixed order. */
const TABLES: Record<string, string> = {
  services: "SELECT id, name, adapter, base_url, components, created_at FROM services ORDER BY id",
  provider_state: "SELECT * FROM provider_state ORDER BY provider_id",
  status_samples: "SELECT provider_id, observed_at, overall_status, ok, latency_ms FROM status_samples ORDER BY provider_id, observed_at",
  component_samples: "SELECT provider_id, component_id, observed_at, status, ok FROM component_samples ORDER BY provider_id, component_id, observed_at",
  incidents: "SELECT * FROM incidents ORDER BY provider_id, incident_id",
  maintenances: "SELECT * FROM maintenances ORDER BY provider_id, maintenance_id",
  annotations: "SELECT at, label, colour, provider_id FROM annotations ORDER BY at, label",
  notifications: "SELECT provider_id, channel, kind, text, sent_at FROM notifications ORDER BY sent_at, provider_id, kind",
  poll_cycles: "SELECT started_at, finished_at, interval_minutes, providers FROM poll_cycles ORDER BY started_at",
};

function hashTables(db: DatabaseSync): Record<string, string> {
  return Object.fromEntries(
    Object.entries(TABLES).map(([table, sql]) => [
      table,
      createHash("sha256").update(JSON.stringify(db.prepare(sql).all())).digest("hex"),
    ]),
  );
}

/** A migrated database with its defaults, as the runtime opens one — providers left out. */
function freshDb(): DatabaseSync {
  const db = openDatabase(":memory:");
  migrate(db);
  seedDefaults(db, { providers: false });
  return db;
}

function seed(env: NodeJS.ProcessEnv): DatabaseSync {
  const db = freshDb();
  useDemoSeed(db, { DEMO_SEED: "true", ...env }, silent, NOW);
  return db;
}

/** A seed takes seconds: the tests that only read one share it. */
const shared = new Map<string, DatabaseSync>();
function seeded(env: NodeJS.ProcessEnv): DatabaseSync {
  const key = JSON.stringify(env);
  const db = shared.get(key) ?? seed(env);
  shared.set(key, db);
  return db;
}

const count = (db: DatabaseSync, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("the same seed writes the same database, table by table", () => {
  const first = seed({});
  const second = seed({ DEMO_SEED_VALUE: "42" });
  shared.set(JSON.stringify({}), first);
  assert.deepEqual(hashTables(first), hashTables(second));
});

test("another seed plans another history", () => {
  const incidents = (value: number) =>
    buildDemoPlan(value, NOW).providers.flatMap((provider) => provider.incidents.map((incident) => incident.startsAt));
  assert.deepEqual(incidents(1), incidents(1));
  assert.notDeepEqual(incidents(1), incidents(2));
});

test("ninety days of every kind of row, ending at the anchor", () => {
  const db = seeded({});
  for (const table of Object.keys(TABLES)) assert.ok(count(db, table) > 0, `${table} is empty`);

  const span = db.prepare("SELECT MIN(observed_at) AS first, MAX(observed_at) AS last FROM status_samples").get() as {
    first: string;
    last: string;
  };
  assert.equal(span.last, new Date(NOW).toISOString());
  assert.equal(Date.parse(span.last) - Date.parse(span.first), 90 * 86_400_000);

  // Incidents resolved and open; some sample in trouble; the wizard out of the way.
  assert.ok(count(db, "incidents WHERE resolved_at IS NOT NULL") > 10);
  assert.ok(count(db, "incidents WHERE resolved_at IS NULL") >= 1, "a demo should open with something going on");
  assert.ok(count(db, "status_samples WHERE ok = 0") > 0);
  const wizard = db.prepare("SELECT value FROM settings WHERE key = 'wizardDone'").get() as { value: string };
  assert.equal(wizard.value, "true");
  // No sample after the anchor: the future half of the plan is the adapter's.
  assert.equal(count(db, `status_samples WHERE observed_at > '${new Date(NOW).toISOString()}'`), 0);
});

test("the seeded providers read the demo adapter, unless DEMO_SEED_LIVE", () => {
  const demo = seeded({});
  const adapters = (demo.prepare("SELECT DISTINCT adapter FROM services").all() as { adapter: string }[]).map((row) => row.adapter);
  assert.deepEqual(adapters, [DEMO_ADAPTER_ID]);

  const live = seeded({ DEMO_SEED_LIVE: "true" });
  const real = live.prepare("SELECT adapter FROM services WHERE id = 'github'").get() as { adapter: string };
  assert.equal(real.adapter, "statuspage");
});

test("the demo adapter carries the plan on past the anchor", async () => {
  seeded({});
  const plan = buildDemoPlan(42, NOW);
  const provider = plan.providers[0];
  assert.ok(provider !== undefined);
  const reading = await getAdapter(DEMO_ADAPTER_ID).fetchStatus(
    { id: provider.id, name: provider.name, baseUrl: provider.baseUrl },
    { timeoutMs: 1000 },
  );
  assert.equal(reading.provider, provider.id);
  assert.deepEqual(reading.components.map((component) => component.id), provider.components.map((component) => component.id));

  // A planned incident, read while it is open, says so — with its updates.
  const incident = provider.incidents.find((candidate) => candidate.startsAt > NOW);
  assert.ok(incident !== undefined, "the plan runs past the anchor");
  const during = readingAt(provider, incident.startsAt + 60_000);
  assert.notEqual(during.overallStatus, "operational");
  assert.equal(during.activeIncidents[0]?.id, incident.id);
  assert.equal(readingAt(provider, incident.endsAt).activeIncidents.length, 0);
});

test("a database with providers is refused, with the way out", () => {
  const db = freshDb();
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, enabled, created_at) VALUES ('mine', 'Mine', 'statuspage', 'https://status.example.com', 1, ?)",
  ).run(new Date(NOW).toISOString());
  assert.throws(() => useDemoSeed(db, { DEMO_SEED: "true" }, silent, NOW), /needs an empty database.*DB_PATH/);
  assert.equal(count(db, "status_samples"), 0);
});

test("DEMO_SEED with SEED_PROVIDERS is refused", () => {
  assert.throws(
    () => useDemoSeed(freshDb(), { DEMO_SEED: "true", SEED_PROVIDERS: "github" }, silent, NOW),
    /set one/,
  );
});

test("a seed value that is not a whole number is refused", () => {
  assert.throws(() => useDemoSeed(freshDb(), { DEMO_SEED: "true", DEMO_SEED_VALUE: "abc" }, silent, NOW), /DEMO_SEED_VALUE/);
});

test("a demo database boots again without seeding twice, adapter in place", async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-demo-"));
  const dbPath = join(dir, "isitdown.db");
  const first = await buildUiRuntime({ dbPath, env: { DEMO_SEED: "true" }, logger: silent, seedProviders: true });
  const samples = count(first.db, "status_samples");
  // The starter providers stay out of a demo's way.
  assert.equal(count(first.db, "services WHERE adapter = 'statuspage'"), 0);
  await first.close();

  const again = await buildUiRuntime({ dbPath, env: { DEMO_SEED: "true" }, logger: silent });
  try {
    assert.equal(count(again.db, "status_samples"), samples);
    assert.doesNotThrow(() => getAdapter(DEMO_ADAPTER_ID));
  } finally {
    await again.close();
  }
});
