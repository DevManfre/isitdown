import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../../src/ui/db/open.ts";
import { migrate } from "../../src/ui/db/migrate.ts";
import { seedDefaults } from "../../src/ui/db/seed.ts";
import { readSettings, writeSettings } from "../../src/ui/dbSettings.ts";
import {
  describeServiceImpact,
  insertService,
  listRemovedServices,
  listServices,
  purgeExpiredServices,
  purgeService,
  restoreService,
  softDeleteService,
  updateService,
} from "../../src/ui/dbServices.ts";
import {
  describeRouting,
  replaceRoutingRules,
} from "../../src/ui/dbRouting.ts";
import {
  describeChannels,
  listChannels,
  updateChannel,
} from "../../src/ui/dbChannels.ts";
import { createDbConfigSource } from "../../src/ui/dbConfigSource.ts";
import { createLogger } from "../../src/core/logger.ts";
import type { RoutingRule } from "../../src/core/routing.ts";

const silent = createLogger("error", () => {});

async function freshDb(): Promise<DatabaseSync> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-cfg-"));
  const db = openDatabase(join(dir, "isitdown.db"));
  migrate(db);
  seedDefaults(db);
  return db;
}

/** Migrated but unseeded, so tests are free to use ids like "github" themselves. */
async function freshDbNoSeed(): Promise<DatabaseSync> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-cfg-"));
  const db = openDatabase(join(dir, "isitdown.db"));
  migrate(db);
  return db;
}

test("load maps the seeded database onto a usable runtime config", async () => {
  const db = await freshDb();
  const config = await createDbConfigSource(db, {}, silent).load();

  assert.deepEqual(config.polling, {
    intervalMinutes: 3,
    requestTimeoutSeconds: 8,
    maxRetries: 3,
    failureThreshold: 5,
    adaptivePolling: true,
    confirmSamples: 1,
    adaptiveIntervalMinutes: 1,
    // Stable providers keep their own cadence until asked (roadmap 8.5).
    calmCeilingMinutes: 0,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  });
  assert.equal(config.locale, "en");
  assert.deepEqual(
    config.services.map((service) => service.id).sort(),
    ["anthropic", "cloudflare", "github"],
  );
  assert.ok(config.services.every((service) => service.enabled));
  db.close();
});

test("a disabled service is excluded from the config the poller sees", async () => {
  const db = await freshDb();
  updateService(db, "github", { enabled: false });
  const config = await createDbConfigSource(db, {}, silent).load();
  assert.ok(!config.services.some((service) => service.id === "github"));
  db.close();
});

test("an enabled channel resolves its secret from the environment by name", async () => {
  const db = await freshDb();
  updateChannel(db, "telegram", { enabled: true });
  const config = await createDbConfigSource(
    db,
    { TELEGRAM_BOT_TOKEN: "123:ABC", TELEGRAM_CHAT_ID: "-100" },
    silent,
  ).load();

  const telegram = config.channels.find((channel) => channel.id === "telegram");
  assert.equal(telegram?.enabled, true);
  assert.equal(telegram?.settings["botToken"], "123:ABC");
  assert.equal(telegram?.settings["chatId"], "-100");
  db.close();
});

test("an enabled channel whose variable is unset comes back disabled with a warning, not a crash", async () => {
  const db = await freshDb();
  updateChannel(db, "telegram", { enabled: true });
  const warnings: string[] = [];
  const config = await createDbConfigSource(
    db,
    {},
    createLogger("warn", (line) => warnings.push(line)),
  ).load();

  const telegram = config.channels.find((channel) => channel.id === "telegram");
  assert.equal(telegram?.enabled, false, "the dashboard must keep serving, just without that channel");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /TELEGRAM_BOT_TOKEN/);
  db.close();
});

test("a service row that violates the shared schema is skipped, not fatal", async () => {
  const db = await freshDb();
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, NULL, 1, ?)",
  ).run("broken", "Broken", "statuspage", "not-a-url", "2026-08-19T00:00:00.000Z");

  const warnings: string[] = [];
  const config = await createDbConfigSource(
    db,
    {},
    createLogger("warn", (line) => warnings.push(line)),
  ).load();

  assert.ok(!config.services.some((service) => service.id === "broken"));
  assert.equal(config.services.length, 3, "one bad row must not poison the whole cycle");
  assert.match(warnings.join(" "), /broken/);
  db.close();
});

test("writing a setting is visible to the next load, which is what makes it hot", async () => {
  const db = await freshDb();
  const source = createDbConfigSource(db, {}, silent);
  assert.equal((await source.load()).polling.intervalMinutes, 3);

  writeSettings(db, { pollIntervalMinutes: 10 });

  assert.equal((await source.load()).polling.intervalMinutes, 10);
  db.close();
});

test("settings are validated on the way out, so a corrupt row falls back instead of crashing", async () => {
  const db = await freshDb();
  db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("banana", "pollIntervalMinutes");
  const warnings: string[] = [];
  const settings = readSettings(db, createLogger("warn", (line) => warnings.push(line)));
  assert.equal(settings.pollIntervalMinutes, 3);
  assert.match(warnings.join(" "), /pollIntervalMinutes/);
  db.close();
});

test("describeChannels reports which variable carries each credential and whether it is set", async () => {
  const db = await freshDb();
  const described = describeChannels(db, { TELEGRAM_BOT_TOKEN: "123:ABC" });
  const telegram = described.find((channel) => channel.id === "telegram");

  assert.equal(telegram?.enabled, false);
  assert.deepEqual(telegram?.fields, [
    { name: "botToken", envVar: "TELEGRAM_BOT_TOKEN", isSet: true, optional: false },
    { name: "chatId", envVar: "TELEGRAM_CHAT_ID", isSet: false, optional: false },
  ]);
  db.close();
});

test("describeChannels never exposes a secret value", async () => {
  const db = await freshDb();
  const described = describeChannels(db, {
    TELEGRAM_BOT_TOKEN: "123:SUPERSECRET",
    TELEGRAM_CHAT_ID: "-100",
    WEBHOOK_URL: "https://hooks.example/secret-path",
  });
  const serialised = JSON.stringify(described);
  assert.ok(!serialised.includes("SUPERSECRET"), serialised);
  assert.ok(!serialised.includes("secret-path"), serialised);
  db.close();
});

test("services can be added, edited and removed through the helpers", async () => {
  const db = await freshDb();
  insertService(db, {
    id: "vercel",
    name: "Vercel",
    adapter: "statuspage",
    baseUrl: "https://www.vercel-status.com",
    enabled: true,
  });
  assert.ok(listServices(db).some((service) => service.id === "vercel"));

  updateService(db, "vercel", { name: "Vercel Platform" });
  assert.equal(listServices(db).find((service) => service.id === "vercel")?.name, "Vercel Platform");

  purgeService(db, "vercel");
  assert.ok(!listServices(db).some((service) => service.id === "vercel"));
  db.close();
});

test("inserting a duplicate service id is refused", async () => {
  const db = await freshDb();
  assert.throws(() =>
    insertService(db, {
      id: "github",
      name: "GitHub again",
      adapter: "statuspage",
      baseUrl: "https://example.com",
      enabled: true,
    }),
  );
  db.close();
});

test("updating or deleting an unknown service is reported rather than silently ignored", async () => {
  const db = await freshDb();
  assert.equal(updateService(db, "nope", { name: "x" }), false);
  assert.equal(purgeService(db, "nope"), false);
  assert.equal(updateService(db, "github", { name: "GitHub" }), true);
  db.close();
});

test("a component selection round-trips through insert and list", async () => {
  const db = await freshDbNoSeed();
  insertService(db, {
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
    enabled: true,
    components: [{ id: "8l4ygp009s5s", name: "Git Operations" }],
  });
  const [service] = listServices(db);
  assert.deepEqual(service?.components, [{ id: "8l4ygp009s5s", name: "Git Operations" }]);
  db.close();
});

test("scoping to the selection round-trips and can be switched back off", async () => {
  const db = await freshDbNoSeed();
  insertService(db, {
    id: "cloudflare",
    name: "Cloudflare",
    adapter: "statuspage",
    baseUrl: "https://www.cloudflarestatus.com",
    enabled: true,
    components: [{ id: "57ctn3f2qsyj", name: "Amsterdam, Netherlands - (AMS)" }],
    scopeToComponents: true,
  });
  assert.equal(listServices(db)[0]?.scopeToComponents, true);

  updateService(db, "cloudflare", { scopeToComponents: false });
  assert.equal(listServices(db)[0]?.scopeToComponents, false);
  db.close();
});

test("updating the selection replaces it wholesale", async () => {
  const db = await freshDbNoSeed();
  insertService(db, {
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
    enabled: true,
    components: [{ id: "8l4ygp009s5s", name: "Git Operations" }],
  });
  updateService(db, "github", { components: [{ id: "4230lsnqdsld", name: "Webhooks" }] });
  const [service] = listServices(db);
  assert.deepEqual(service?.components, [{ id: "4230lsnqdsld", name: "Webhooks" }]);
  db.close();
});

test("a service stored before v2 lists an empty selection", async () => {
  const db = await freshDbNoSeed();
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at, components) VALUES (?, ?, ?, ?, NULL, 1, ?, NULL)",
  ).run("legacy", "Legacy", "statuspage", "https://status.example.com", "2026-08-20T00:00:00.000Z");
  const service = listServices(db).find((entry) => entry.id === "legacy");
  assert.deepEqual(service?.components, []);
  db.close();
});

test("a channel's environment variable name can be changed but a value cannot be stored", async () => {
  const db = await freshDb();
  updateChannel(db, "webhook", { fields: { urlEnv: "MY_OWN_HOOK" } });
  const stored = listChannels(db).find((channel) => channel.id === "webhook");
  assert.deepEqual(stored?.config, { urlEnv: "MY_OWN_HOOK", secretEnv: "WEBHOOK_SECRET" });

  assert.throws(
    () => updateChannel(db, "webhook", { fields: { url: "https://hooks.example/x" } }),
    /Env/,
    "the store must refuse anything that is not an environment variable reference",
  );
  db.close();
});

// Review finding 6: the cross-channel collision scan used to run on every
// patch, including an enabled-only toggle that touches no *Env field at all.
// An existing database that already has two *Env fields sharing a variable
// name (from before the guard existed, or a direct edit) would then lock the
// operator out of toggling *any* channel with a 400 about a field they never
// touched. The scan must run only when the patch actually carries `fields`.
test("an enabled-only patch succeeds even when a pre-existing collision is present in the database", async () => {
  const db = await freshDb();
  // Force a pre-existing collision directly, bypassing updateChannel's own
  // write-time guard — the scenario this guards against is a database that
  // reached this state before the guard existed, or via a direct edit.
  db.prepare("UPDATE channels SET config = ? WHERE id = ?").run(
    JSON.stringify({ publicKeyEnv: "SHARED_VAR", privateKeyEnv: "VAPID_PRIVATE_KEY" }),
    "webpush",
  );
  db.prepare("UPDATE channels SET config = ? WHERE id = ?").run(
    JSON.stringify({ urlEnv: "SHARED_VAR" }),
    "webhook",
  );

  // Toggling telegram — a channel with no part in the collision at all — must
  // not be blocked by a collision that lives entirely between two other rows.
  const ok = updateChannel(db, "telegram", { enabled: true });

  assert.equal(ok, true);
  assert.equal(listChannels(db).find((channel) => channel.id === "telegram")?.enabled, true);
  db.close();
});

test("migration seeds one catch-all rule, so an upgraded install behaves as before", async () => {
  const db = await freshDb();
  const { rules, invalidRules } = describeRouting(db, silent);

  assert.deepEqual(rules, [
    { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
  ]);
  assert.equal(invalidRules, 0);
  db.close();
});

test("rules are read back in the order they were written", async () => {
  const db = await freshDb();
  replaceRoutingRules(db, [
    { provider: "sentry", classes: ["status"], minSeverity: "any", channels: [] },
    { provider: "*", classes: ["status", "incident"], minSeverity: "major_outage", channels: ["telegram"] },
    { provider: "*", classes: ["maintenance", "monitoring"], minSeverity: "any", channels: ["slack"] },
  ]);

  const { rules } = describeRouting(db, silent);
  assert.deepEqual(
    rules.map((rule) => rule.provider),
    ["sentry", "*", "*"],
  );
  assert.deepEqual(rules[0]?.channels, []);
  db.close();
});

test("replacing the list is atomic: a rejected write leaves the previous order intact", async () => {
  const db = await freshDb();
  const good: RoutingRule[] = [
    { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
  ];
  replaceRoutingRules(db, good);

  assert.throws(() =>
    replaceRoutingRules(db, [
      { provider: "*", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
      { provider: "*", classes: ["nope" as never], minSeverity: "any", channels: ["slack"] },
    ]),
  );

  assert.deepEqual(describeRouting(db, silent).rules, good);
  db.close();
});

test("an unreadable rule row is dropped, counted and logged rather than served", async () => {
  // Dropping a rule silently changes routing invisibly: losing a muting rule
  // resumes notifications, losing a broad one stops them. Both must be visible.
  const lines: string[] = [];
  const noisy = createLogger("error", (line) => lines.push(line));
  const db = await freshDb();
  db.prepare(
    "INSERT INTO routing_rules (position, provider, classes, min_severity, channels) VALUES (?, ?, ?, ?, ?)",
  ).run(1, "*", "not json", "any", '["*"]');

  const { rules, invalidRules } = describeRouting(db, noisy);
  assert.equal(rules.length, 1);
  assert.equal(invalidRules, 1);
  assert.equal(lines.length, 1);
  db.close();
});

test("a routing rule row whose JSON parses but whose values are illegal is dropped, counted and logged", async () => {
  // Sibling to the "unreadable rule row" (malformed JSON) test above: this
  // one parses as JSON fine, but min_severity is not a legal floor, so
  // routingRuleSchema itself rejects it — a different failure branch in
  // listRoutingRules with its own invalid += 1 / logger.error / continue.
  const lines: string[] = [];
  const noisy = createLogger("error", (line) => lines.push(line));
  const db = await freshDb();
  db.prepare(
    "INSERT INTO routing_rules (position, provider, classes, min_severity, channels) VALUES (?, ?, ?, ?, ?)",
  ).run(1, "*", '["status"]', "catastrophic", '["*"]');

  const { rules, invalidRules } = describeRouting(db, noisy);
  assert.equal(rules.length, 1);
  assert.equal(invalidRules, 1);
  assert.equal(lines.length, 1);
  db.close();
});

test("load falls back to the catch-all when the table is empty", async () => {
  const db = await freshDb();
  db.exec("DELETE FROM routing_rules");

  const config = await createDbConfigSource(db, {}, silent).load();
  assert.deepEqual(config.rules, [
    { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
  ]);
  db.close();
});

test("purging a service deletes the rules that named it and leaves the others", async () => {
  const db = await freshDb();
  replaceRoutingRules(db, [
    { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
    { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
  ]);

  assert.equal(purgeService(db, "github"), true);

  assert.deepEqual(
    describeRouting(db, silent).rules.map((rule) => rule.provider),
    ["*"],
  );
  db.close();
});

test("purging a service takes its components' rules with it, and counts them first", async () => {
  // `github#api` names this provider as surely as `github` does (roadmap 2.9),
  // so a removal that left it behind would leave a rule matching nothing.
  const db = await freshDb();
  replaceRoutingRules(db, [
    { provider: "github#api", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
    { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
    { provider: "gitlab#api", classes: ["status"], minSeverity: "any", channels: ["slack"] },
  ]);

  assert.equal(describeServiceImpact(db, "github")?.routingRules, 2);
  assert.equal(purgeService(db, "github"), true);

  assert.deepEqual(
    describeRouting(db, silent).rules.map((rule) => rule.provider),
    ["gitlab#api"],
  );
  db.close();
});

test("a database at the previous schema version gains the catch-all on migration", async () => {
  // The one test that shows nobody loses notifications by upgrading.
  const dir = await mkdtemp(join(tmpdir(), "isitdown-upgrade-"));
  const db = openDatabase(join(dir, "isitdown.db"));
  migrate(db);
  seedDefaults(db);
  db.exec("DELETE FROM routing_rules");
  db.exec("PRAGMA user_version = 8");

  migrate(db);

  assert.deepEqual(describeRouting(db, silent).rules, [
    { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
  ]);
  db.close();
});

test("the removal impact counts every row the cascade would take", async () => {
  const db = await freshDb();
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const sampleAt = (daysAgo: number): string => new Date(now - daysAgo * day).toISOString();
  // The oldest sample sits mid-day on purpose: a part-day of history rounds up
  // to a whole one, so 9.5 days ago is "10 days of history", not 9.
  const sample = db.prepare(
    "INSERT INTO status_samples (provider_id, observed_at, overall_status, ok) VALUES (?, ?, 'operational', 1)",
  );
  sample.run("github", sampleAt(9.5));
  sample.run("github", sampleAt(1));
  sample.run("cloudflare", sampleAt(30));
  db.prepare(
    "INSERT INTO component_samples (provider_id, component_id, observed_at, status, ok) VALUES (?, 'api', ?, 'operational', 1)",
  ).run("github", sampleAt(2));
  db.prepare(
    "INSERT INTO incidents (provider_id, incident_id, name, impact, status, started_at, updated_at) VALUES (?, 'i1', 'Outage', 'major', 'resolved', ?, ?)",
  ).run("github", sampleAt(9), sampleAt(9));
  db.prepare(
    "INSERT INTO maintenances (provider_id, maintenance_id, name, status, starts_at, component_ids, first_seen_at, last_seen_at) VALUES (?, 'm1', 'Upgrade', 'scheduled', ?, '[]', ?, ?)",
  ).run("github", sampleAt(3), sampleAt(3), sampleAt(3));
  replaceRoutingRules(db, [
    { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
    { provider: "*", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
  ]);

  assert.deepEqual(describeServiceImpact(db, "github"), {
    samples: 2,
    componentSamples: 1,
    incidents: 1,
    maintenances: 1,
    routingRules: 1,
    historyDays: 10,
  });
  db.close();
});

test("a provider with no history reports zeros rather than nothing", async () => {
  const db = await freshDb();
  assert.deepEqual(describeServiceImpact(db, "github"), {
    samples: 0,
    componentSamples: 0,
    incidents: 0,
    maintenances: 0,
    routingRules: 0,
    historyDays: 0,
  });
  db.close();
});

test("the removal impact of an unknown service is null, so the route can answer 404", async () => {
  const db = await freshDb();
  assert.equal(describeServiceImpact(db, "nope"), null);
  db.close();
});

test("removing a service hides it everywhere while its history waits", async () => {
  const db = await freshDb();
  const at = new Date("2026-09-07T10:00:00.000Z");

  assert.equal(softDeleteService(db, "github", at), true);
  assert.ok(!listServices(db).some((service) => service.id === "github"));
  // A second removal must not restart the clock.
  assert.equal(softDeleteService(db, "github", new Date()), false);

  const [removed] = listRemovedServices(db);
  assert.equal(removed?.id, "github");
  assert.equal(removed?.removedAt, at.toISOString());
  assert.equal(removed?.restoreUntil, new Date("2026-09-14T10:00:00.000Z").toISOString());
  db.close();
});

test("restoring a removed service brings it back with its rules intact", async () => {
  const db = await freshDb();
  replaceRoutingRules(db, [
    { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
  ]);

  softDeleteService(db, "github");
  assert.equal(restoreService(db, "github"), true);

  assert.ok(listServices(db).some((service) => service.id === "github"));
  assert.deepEqual(listRemovedServices(db), []);
  // Nothing was taken, so nothing had to be rebuilt.
  assert.deepEqual(
    describeRouting(db, silent).rules.map((rule) => rule.provider),
    ["github"],
  );
  // A service that is not removed cannot be restored.
  assert.equal(restoreService(db, "github"), false);
  db.close();
});

test("only a removal past its window is purged, and the purge names what it took", async () => {
  const db = await freshDb();
  const [older, newer] = listServices(db).map((service) => service.id);

  softDeleteService(db, older!, new Date("2026-09-01T10:00:00.000Z"));
  softDeleteService(db, newer!, new Date("2026-09-07T10:00:00.000Z"));

  // Eight days after the first removal, one day after the second.
  const purged = purgeExpiredServices(db, new Date("2026-09-09T10:00:00.000Z"));

  assert.deepEqual(purged, [older]);
  assert.deepEqual(
    listRemovedServices(db).map((service) => service.id),
    [newer],
  );
  db.close();
});

test("a removed service's id cannot be updated or re-described", async () => {
  const db = await freshDb();
  softDeleteService(db, "github");

  // Both answer the way they do for an id that was never there: the row is on
  // its way out, and a route must 404 rather than edit it back into service.
  assert.equal(updateService(db, "github", { name: "GitHub" }), false);
  assert.equal(describeServiceImpact(db, "github"), null);
  db.close();
});

test("retention defaults to 120 days and refuses a value outside its bounds", async () => {
  const db = await freshDb();
  assert.equal(readSettings(db, silent).retentionDays, 120);

  writeSettings(db, { retentionDays: 365 });
  assert.equal(readSettings(db, silent).retentionDays, 365);

  writeSettings(db, { retentionDays: 4000 });
  const warnings: string[] = [];
  assert.equal(readSettings(db, createLogger("warn", (line) => warnings.push(line))).retentionDays, 120);
  assert.match(warnings.join(" "), /retentionDays/);
  db.close();
});

test("adaptive polling is a stored setting, off when the operator switched it off", async () => {
  // Roadmap 2.3. The switch lives in SQLite like every other setting, so a
  // dashboard change reaches the poller on the next cycle with no restart.
  const db = await freshDb();
  writeSettings(db, { adaptivePolling: false, adaptiveIntervalMinutes: 5 });

  const config = await createDbConfigSource(db, {}, silent).load();

  assert.equal(config.polling.adaptivePolling, false);
  assert.equal(config.polling.adaptiveIntervalMinutes, 5);
  db.close();
});

test("an unusable adaptive cadence falls back rather than stopping the cycle", async () => {
  const db = await freshDb();
  writeSettings(db, { adaptiveIntervalMinutes: "every so often" });

  const config = await createDbConfigSource(db, {}, silent).load();

  assert.equal(config.polling.adaptiveIntervalMinutes, 1);
  db.close();
});

test("what a provider runs on survives the database, and null clears it", async () => {
  const db = await freshDbNoSeed();
  insertService(db, {
    id: "vercel",
    name: "Vercel",
    adapter: "statuspage",
    baseUrl: "https://www.vercel-status.com",
    enabled: true,
    components: [],
    scopeToComponents: false,
    dependsOn: ["cloudflare", "aws"],
  });

  assert.deepEqual(listServices(db)[0]?.dependsOn, ["cloudflare", "aws"]);

  updateService(db, "vercel", { dependsOn: null });
  assert.equal(listServices(db)[0]?.dependsOn, undefined);
});
