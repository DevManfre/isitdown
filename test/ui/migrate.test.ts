import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../../src/ui/db/open.ts";
import { migrate, SCHEMA_VERSION } from "../../src/ui/db/migrate.ts";
import { migrateDown } from "../../src/ui/db/migrateDown.ts";
import { seedDefaults } from "../../src/ui/db/seed.ts";
import pkg from "../../package.json" with { type: "json" };

async function freshDb(): Promise<DatabaseSync> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-db-"));
  return openDatabase(join(dir, "isitdown.db"));
}

const names = (db: DatabaseSync, type: "table" | "index"): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name").all(type) as {
    name: string;
  }[])
    .map((row) => row.name)
    .filter((name) => !name.startsWith("sqlite_"));

test("migrate creates every table the dashboard reads", async () => {
  const db = await freshDb();
  migrate(db);
  assert.deepEqual(names(db, "table"), [
    "acks",
    "annotations",
    "api_tokens",
    "channels",
    "component_samples",
    "config_audit",
    "config_snapshots",
    "daily_rollups",
    "dashboards",
    "day_buckets",
    "fire_drills",
    "heartbeats",
    "incident_follows",
    "incident_notes",
    "incident_revisions",
    "incident_versions",
    "incidents",
    "maintenances",
    "map_geo_state",
    "map_points",
    "message_refs",
    "notifications",
    "operator_points",
    "operator_series",
    "poll_cycles",
    "provider_state",
    "push_receipts",
    "push_subscriptions",
    "recipients",
    "routing_rules",
    "services",
    "settings",
    "sla_notices",
    "status_readings",
    "status_samples",
    "trust_episodes",
  ]);
  db.close();
});

test("migrate indexes the columns the history queries filter on", async () => {
  const db = await freshDb();
  migrate(db);
  const indexes = names(db, "index");
  assert.ok(
    indexes.some((name) => name.includes("status_samples")),
    `expected a status_samples index, got ${indexes.join(", ")}`,
  );
  assert.ok(indexes.some((name) => name.includes("incidents")));
  assert.ok(indexes.some((name) => name.includes("notifications")));
  db.close();
});

test("migrate records the schema version", async () => {
  const db = await freshDb();
  migrate(db);
  const [row] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(row?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrate is idempotent and never touches existing rows", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("github", "GitHub", "statuspage", "https://www.githubstatus.com", null, 1, "2026-08-19T00:00:00.000Z");

  migrate(db);
  migrate(db);

  const rows = db.prepare("SELECT id FROM services").all() as { id: string }[];
  assert.deepEqual(
    rows.map((row) => row.id),
    ["github"],
  );
  db.close();
});

test("a fresh database has one default dashboard following the code default", async () => {
  const db = await freshDb();
  migrate(db);
  const rows = db.prepare("SELECT id, name, layout FROM dashboards").all() as {
    id: string;
    name: string;
    layout: string | null;
  }[];
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [{ id: "default", name: "Overview", layout: null }],
  );
  migrate(db);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM dashboards").get() as { n: number }).n, 1);
  db.close();
});

test("migrating from user_version 33 adds the dashboards table and keeps a stored layout", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare("UPDATE dashboards SET layout = ? WHERE id = 'default'").run('{"version":1,"widgets":[]}');
  db.exec("PRAGMA user_version = 33");
  migrate(db);
  const row = db.prepare("SELECT layout FROM dashboards WHERE id = 'default'").get() as { layout: string | null };
  assert.equal(row.layout, '{"version":1,"widgets":[]}');

  const old = new DatabaseSync(":memory:");
  migrate(old);
  old.exec("DROP TABLE dashboards; PRAGMA user_version = 33");
  migrate(old);
  assert.equal((old.prepare("SELECT COUNT(*) AS n FROM dashboards").get() as { n: number }).n, 1);
  db.close();
  old.close();
});

test("migrating from user_version 34 makes the existing dashboard home, first in the rail", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec(`
    DROP TABLE dashboards;
    CREATE TABLE dashboards (id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT, updated_at TEXT NOT NULL);
    INSERT INTO dashboards VALUES ('default', 'Overview', '{"version":1,"widgets":[]}', '2026-10-01T00:00:00.000Z');
    PRAGMA user_version = 34;
  `);
  migrate(db);
  const row = db.prepare("SELECT layout, position, home FROM dashboards WHERE id = 'default'").get() as {
    layout: string;
    position: number;
    home: number;
  };
  assert.deepEqual({ ...row }, { layout: '{"version":1,"widgets":[]}', position: 0, home: 1 });
  db.close();
});

test("a fresh database gets the v2 component schema", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => (row as { name: string }).name);
  assert.ok(tables.includes("component_samples"));
  const serviceColumns = db.prepare("PRAGMA table_info(services)").all().map((row) => (row as { name: string }).name);
  assert.ok(serviceColumns.includes("components"));
  assert.ok(serviceColumns.includes("scope_to_components"));
  const stateColumns = db.prepare("PRAGMA table_info(provider_state)").all().map((row) => (row as { name: string }).name);
  assert.ok(stateColumns.includes("components"));
});

test("migrating from user_version 1 adds columns and keeps data", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE services (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, adapter TEXT NOT NULL,
      base_url TEXT NOT NULL, options TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE provider_state (
      provider_id TEXT PRIMARY KEY, overall_status TEXT NOT NULL,
      active_incidents TEXT NOT NULL, fetched_at TEXT NOT NULL,
      failure_count INTEGER NOT NULL DEFAULT 0, degraded_notified INTEGER NOT NULL DEFAULT 0
    );
    PRAGMA user_version = 1;
  `);
  db.prepare("INSERT INTO services (id, name, adapter, base_url, created_at) VALUES (?, ?, ?, ?, ?)").run(
    "github", "GitHub", "statuspage", "https://www.githubstatus.com", "2026-08-20T00:00:00.000Z",
  );
  migrate(db);
  const columns = db.prepare("PRAGMA table_info(services)").all().map((row) => (row as { name: string }).name);
  assert.ok(columns.includes("components"));
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM services").get() as { n: number } | undefined)?.n, 1);
  assert.equal(
    (db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined)?.user_version,
    SCHEMA_VERSION,
  );
});

test("migrating from user_version 2 adds the scope column, defaulting to the whole page", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE services (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, adapter TEXT NOT NULL,
      base_url TEXT NOT NULL, options TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      components TEXT, created_at TEXT NOT NULL
    );
    PRAGMA user_version = 2;
  `);
  db.prepare("INSERT INTO services (id, name, adapter, base_url, created_at) VALUES (?, ?, ?, ?, ?)").run(
    "github", "GitHub", "statuspage", "https://www.githubstatus.com", "2026-08-20T00:00:00.000Z",
  );
  migrate(db);
  const row = db.prepare("SELECT scope_to_components FROM services WHERE id = 'github'").get() as
    | { scope_to_components: number }
    | undefined;
  // An upgrade must not narrow a provider the operator never asked to narrow.
  assert.equal(row?.scope_to_components, 0);
});

test("seedDefaults gives a fresh database three providers to watch", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db);
  const rows = db.prepare("SELECT id, adapter, base_url, enabled FROM services ORDER BY id").all() as {
    id: string;
    adapter: string;
    base_url: string;
    enabled: number;
  }[];
  assert.deepEqual(
    rows.map((row) => row.id),
    ["anthropic", "cloudflare", "github"],
  );
  assert.ok(rows.every((row) => row.adapter === "statuspage"));
  assert.ok(rows.every((row) => row.enabled === 1));
  assert.equal(rows.find((row) => row.id === "anthropic")?.base_url, "https://status.claude.com");
  db.close();
});

test("seedDefaults can leave the provider list empty for the first-run wizard", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db, { providers: false });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM services").get() as { n: number }).n, 0);
  db.close();
});

test("seedDefaults writes the polling and preference defaults", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db);
  const settings = Object.fromEntries(
    (db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]).map(
      (row) => [row.key, row.value],
    ),
  );
  assert.deepEqual(settings, {
    pollIntervalMinutes: "3",
    requestTimeoutSeconds: "8",
    maxRetries: "3",
    failureThreshold: "5",
    retentionDays: "120",
    theme: "system",
    timeZone: "auto",
    uiLocale: "en",
    notificationLocale: "en",
    // Roadmap 10.2: which IsItDown moved the schema, for an older one to name.
    schemaWrittenBy: pkg.version,
  });
  db.close();
});

test("seedDefaults registers every channel, disabled, referencing environment variables by name", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db);
  const rows = db.prepare("SELECT id, enabled, config FROM channels ORDER BY id").all() as {
    id: string;
    enabled: number;
    config: string;
  }[];
  assert.deepEqual(
    rows.map((row) => row.id),
    [
      "apprise",
      "bark",
      "bluesky",
      "datadog",
      "discord",
      "email",
      "google-chat",
      "gotify",
      "grafana",
      "grafana-oncall",
      "incident-io",
      "mastodon",
      "matrix",
      "mattermost",
      "mqtt",
      "ntfy",
      "opsgenie",
      "pagerduty",
      "pushover",
      "rocketchat",
      "signal",
      "slack",
      "splunk-oncall",
      "squadcast",
      "syslog",
      "teams",
      "telegram",
      "twilio-call",
      "twilio-sms",
      "webhook",
      "webpush",
      "zenduty",
      "zulip",
    ],
  );
  assert.ok(rows.every((row) => row.enabled === 0), "a seeded channel must start disabled");

  const byId = new Map(rows.map((row) => [row.id, JSON.parse(row.config) as Record<string, string>]));
  assert.deepEqual(byId.get("telegram"), {
    botTokenEnv: "TELEGRAM_BOT_TOKEN",
    chatIdEnv: "TELEGRAM_CHAT_ID",
  });
  assert.deepEqual(byId.get("webhook"), { urlEnv: "WEBHOOK_URL", secretEnv: "WEBHOOK_SECRET" });
  assert.deepEqual(byId.get("discord"), { webhookUrlEnv: "DISCORD_WEBHOOK_URL" });
  assert.deepEqual(byId.get("slack"), { webhookUrlEnv: "SLACK_WEBHOOK_URL" });
  // The self-hosted push pair — roadmap 3.4.
  assert.deepEqual(byId.get("ntfy"), { topicUrlEnv: "NTFY_TOPIC_URL", tokenEnv: "NTFY_TOKEN" });
  assert.deepEqual(byId.get("gotify"), { serverUrlEnv: "GOTIFY_URL", tokenEnv: "GOTIFY_TOKEN" });
  // Pushover (roadmap 3.5) and Teams (3.8).
  assert.deepEqual(byId.get("pushover"), {
    tokenEnv: "PUSHOVER_TOKEN",
    userKeyEnv: "PUSHOVER_USER_KEY",
    deviceEnv: "PUSHOVER_DEVICE",
  });
  assert.deepEqual(byId.get("teams"), { webhookUrlEnv: "TEAMS_WEBHOOK_URL" });
  // SMTP submission (roadmap 3.3): every setting is an env name, because those
  // are the only fields the dashboard offers — the host and the addresses no
  // less than the password.
  assert.deepEqual(byId.get("email"), {
    hostEnv: "SMTP_HOST",
    portEnv: "SMTP_PORT",
    secureEnv: "SMTP_SECURE",
    allowInsecureAuthEnv: "SMTP_ALLOW_INSECURE_AUTH",
    allowSelfSignedEnv: "SMTP_ALLOW_SELF_SIGNED",
    usernameEnv: "SMTP_USERNAME",
    passwordEnv: "SMTP_PASSWORD",
    fromEnv: "SMTP_FROM",
    toEnv: "SMTP_TO",
  });
  // Matrix (roadmap 3.6), the on-call pair (3.7) and the Apprise bridge (3.9).
  assert.deepEqual(byId.get("matrix"), {
    homeserverUrlEnv: "MATRIX_HOMESERVER_URL",
    roomIdEnv: "MATRIX_ROOM_ID",
    accessTokenEnv: "MATRIX_ACCESS_TOKEN",
  });
  assert.deepEqual(byId.get("pagerduty"), {
    routingKeyEnv: "PAGERDUTY_ROUTING_KEY",
    regionEnv: "PAGERDUTY_REGION",
  });
  assert.deepEqual(byId.get("opsgenie"), {
    apiKeyEnv: "OPSGENIE_API_KEY",
    regionEnv: "OPSGENIE_REGION",
  });
  assert.deepEqual(byId.get("apprise"), {
    serverUrlEnv: "APPRISE_SERVER_URL",
    configKeyEnv: "APPRISE_CONFIG_KEY",
    urlsEnv: "APPRISE_URLS",
  });
  // webpush carries no reference at all: its VAPID pair is generated by the
  // server on first use (src/ui/vapidKeys.ts), so the channel has nothing for
  // the operator to configure beyond its switch.
  assert.deepEqual(byId.get("webpush"), {});

  // Every stored key names a variable; none holds a value.
  for (const row of rows) {
    for (const key of Object.keys(JSON.parse(row.config) as Record<string, string>)) {
      assert.match(key, /Env$/, `${row.id}.${key} must be an environment variable reference`);
    }
  }
  db.close();
});

test("seedDefaults leaves a database that already has services alone", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("vercel", "Vercel", "statuspage", "https://www.vercel-status.com", null, 1, "2026-08-19T00:00:00.000Z");

  seedDefaults(db);

  const rows = db.prepare("SELECT id FROM services").all() as { id: string }[];
  assert.deepEqual(
    rows.map((row) => row.id),
    ["vercel"],
    "an operator's provider list must never be overwritten",
  );
  db.close();
});

test("seedDefaults run twice does not duplicate anything", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db);
  seedDefaults(db);
  const [services] = db.prepare("SELECT COUNT(*) AS n FROM services").all() as { n: number }[];
  const [channels] = db.prepare("SELECT COUNT(*) AS n FROM channels").all() as { n: number }[];
  assert.equal(services?.n, 3);
  assert.equal(channels?.n, 33);
  db.close();
});

test("the database enforces foreign keys and runs in WAL mode", async () => {
  const db = await freshDb();
  const [fk] = db.prepare("PRAGMA foreign_keys").all() as { foreign_keys: number }[];
  const [journal] = db.prepare("PRAGMA journal_mode").all() as { journal_mode: string }[];
  assert.equal(fk?.foreign_keys, 1);
  assert.equal(journal?.journal_mode, "wal");
  db.close();
});

test("deleting a service takes its history with it", async () => {
  const db = await freshDb();
  migrate(db);
  seedDefaults(db);
  db.prepare(
    "INSERT INTO status_samples (provider_id, observed_at, overall_status, ok) VALUES (?, ?, ?, ?)",
  ).run("github", "2026-08-19T14:00:00.000Z", "operational", 1);

  db.prepare("DELETE FROM services WHERE id = ?").run("github");

  const [samples] = db
    .prepare("SELECT COUNT(*) AS n FROM status_samples WHERE provider_id = ?")
    .all("github") as { n: number }[];
  assert.equal(samples?.n, 0, "orphaned history would keep showing a deleted provider");
  db.close();
});

test("migrating to v4 creates the map tables", async () => {
  const db = await freshDb();
  migrate(db);

  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name);
  assert.ok(tables.includes("map_points"), "map_points missing");
  assert.ok(tables.includes("map_geo_state"), "map_geo_state missing");

  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrating to v6 creates the push_subscriptions table", async () => {
  const db = await freshDb();
  migrate(db);

  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name);
  assert.ok(tables.includes("push_subscriptions"), "push_subscriptions missing");

  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrating from schema 5 adds push_subscriptions without touching existing data", async () => {
  const db = await freshDb();
  migrate(db);
  // Roll the database back to how it looked before this task: every table
  // this task's migration didn't touch, minus the one it adds.
  db.exec("DROP TABLE push_subscriptions");
  db.exec("PRAGMA user_version = 5");
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("github", "GitHub", "statuspage", "https://www.githubstatus.com", null, 1, "2026-08-19T00:00:00.000Z");

  migrate(db);

  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name);
  assert.ok(tables.includes("push_subscriptions"), "push_subscriptions missing after upgrade from schema 5");

  const rows = db.prepare("SELECT id FROM services").all() as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["github"], "an upgrade must not touch existing rows");

  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrating from schema 7 adds the maintenances column and table without losing rows", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("github", "GitHub", "statuspage", "https://www.githubstatus.com", null, 1, "2026-08-19T00:00:00.000Z");
  db.prepare(
    "INSERT INTO provider_state (provider_id, overall_status, active_incidents, components, maintenances, fetched_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("github", "operational", "[]", "[]", "[]", "2026-08-19T00:00:00.000Z");
  // Roll the database back to how it looked before this task: drop the table
  // this task adds and the column it adds to provider_state.
  db.exec("DROP TABLE maintenances");
  db.exec("ALTER TABLE provider_state DROP COLUMN maintenances");
  db.exec("PRAGMA user_version = 7");

  migrate(db);

  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name);
  assert.ok(tables.includes("maintenances"), "maintenances table missing after upgrade from schema 7");

  const stateColumns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
    (column) => column.name,
  );
  assert.ok(stateColumns.includes("maintenances"), "provider_state.maintenances missing after upgrade from schema 7");

  const state = db.prepare("SELECT overall_status, maintenances FROM provider_state WHERE provider_id = ?").get(
    "github",
  ) as { overall_status: string; maintenances: string } | undefined;
  assert.equal(state?.overall_status, "operational", "an upgrade must not touch existing rows");
  assert.equal(state?.maintenances, "[]", "a row written before the migration reads back as an empty array");

  const rows = db.prepare("SELECT id FROM services").all() as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["github"], "an upgrade must not touch existing rows");

  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrating from schema 6 drops the webpush channel's environment references", async () => {
  const db = await freshDb();
  migrate(db);
  // Roll back to how a running instance looked before this change: the webpush
  // row still pointing at the two VAPID variables the operator had to fill in.
  db.prepare("INSERT INTO channels (id, enabled, config) VALUES (?, 1, ?)").run(
    "webpush",
    JSON.stringify({ publicKeyEnv: "VAPID_PUBLIC_KEY", privateKeyEnv: "VAPID_PRIVATE_KEY" }),
  );
  db.prepare("INSERT INTO channels (id, enabled, config) VALUES (?, 1, ?)").run(
    "telegram",
    JSON.stringify({ botTokenEnv: "TELEGRAM_BOT_TOKEN", chatIdEnv: "TELEGRAM_CHAT_ID" }),
  );
  db.prepare(
    "INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("abc", "https://push.example/abc", "p", "a", "Chrome · Windows", "2026-08-31T00:00:00.000Z");
  db.exec("PRAGMA user_version = 6");

  migrate(db);

  const webpush = db.prepare("SELECT enabled, config FROM channels WHERE id = 'webpush'").get() as {
    enabled: number;
    config: string;
  };
  assert.deepEqual(JSON.parse(webpush.config), {});
  // An operator who had the channel on keeps it on: the migration removes a
  // configuration surface, it does not turn notifications off.
  assert.equal(webpush.enabled, 1);

  const devices = db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get() as { n: number };
  // Subscriptions made against the old environment key pair cannot receive a
  // push signed with the generated one, so they go rather than linger as dead
  // rows in the device list.
  assert.equal(devices.n, 0);

  const telegram = db.prepare("SELECT config FROM channels WHERE id = 'telegram'").get() as { config: string };
  assert.deepEqual(JSON.parse(telegram.config), {
    botTokenEnv: "TELEGRAM_BOT_TOKEN",
    chatIdEnv: "TELEGRAM_CHAT_ID",
  });
  db.close();
});

test("map_points is keyed by provider and component", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare(
    `INSERT INTO services (id, name, adapter, base_url, enabled, scope_to_components, created_at)
     VALUES ('cloudflare', 'Cloudflare', 'statuspage', 'https://x', 1, 0, '2026-08-27T00:00:00.000Z')`,
  ).run();

  const insert = db.prepare(
    `INSERT INTO map_points (provider_id, component_id, name, lat, lon, source, status, observed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run("cloudflare", "c1", "Amsterdam - (AMS)", 52.31, 4.76, "iata", "operational", "2026-08-27T00:00:00.000Z");
  assert.throws(() => {
    insert.run("cloudflare", "c1", "Amsterdam - (AMS)", 52.31, 4.76, "iata", "degraded", "2026-08-27T00:15:00.000Z");
  }, /UNIQUE|PRIMARY/i);
  db.close();
});

test("deleting a service clears its map rows", async () => {
  const db = await freshDb();
  migrate(db);
  db.prepare(
    `INSERT INTO services (id, name, adapter, base_url, enabled, scope_to_components, created_at)
     VALUES ('cloudflare', 'Cloudflare', 'statuspage', 'https://x', 1, 0, '2026-08-27T00:00:00.000Z')`,
  ).run();
  db.prepare(
    `INSERT INTO map_points (provider_id, component_id, name, lat, lon, source, status, observed_at)
     VALUES ('cloudflare', 'c1', 'n', 1, 2, 'iata', 'operational', '2026-08-27T00:00:00.000Z')`,
  ).run();
  db.prepare(`INSERT INTO map_geo_state (provider_id, located, total, checked_at)
              VALUES ('cloudflare', 1, 12, '2026-08-27T00:00:00.000Z')`).run();

  db.exec("PRAGMA foreign_keys = ON");
  db.prepare("DELETE FROM services WHERE id = 'cloudflare'").run();

  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM map_points").all() as { n: number }[])[0]?.n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM map_geo_state").all() as { n: number }[])[0]?.n, 0);
  db.close();
});

test("migrate is idempotent at the current version", async () => {
  const db = await freshDb();
  migrate(db);
  migrate(db);
  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

/**
 * The paged incident list's plan, not its result — the result is covered in
 * sqliteStateStore.test.ts. A page is fetched on every filter switch and every
 * poll tick, and without an index covering `started_at DESC, incident_id DESC`
 * SQLite sorts the whole table into a temp b-tree before it can skip to the
 * requested offset, on each of those requests.
 */
const plan = (db: DatabaseSync, sql: string): string =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
    .map((row) => row.detail)
    .join(" | ");

const PAGE_ORDER = "ORDER BY started_at DESC, incident_id DESC LIMIT 20 OFFSET 40";

test("every incident page is served by an index instead of a temp b-tree sort", async () => {
  const db = await freshDb();
  migrate(db);

  for (const [label, sql] of [
    ["all", `SELECT * FROM incidents ${PAGE_ORDER}`],
    ["active", `SELECT * FROM incidents WHERE resolved_at IS NULL ${PAGE_ORDER}`],
    ["resolved", `SELECT * FROM incidents WHERE resolved_at IS NOT NULL ${PAGE_ORDER}`],
  ] as const) {
    const detail = plan(db, sql);
    assert.ok(
      !detail.includes("TEMP B-TREE"),
      `the ${label} page sorts in a temp b-tree: ${detail}`,
    );
    assert.match(detail, /INDEX idx_incidents/, `the ${label} page uses no incident index: ${detail}`);
  }
  db.close();
});

test("migrating schema 11 adds latency_ms without touching existing samples", async () => {
  const db = await freshDb();
  migrate(db);
  // Roll the database back to how it looked before this column existed.
  db.exec("ALTER TABLE status_samples DROP COLUMN latency_ms");
  db.exec("PRAGMA user_version = 11");
  db.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("github", "GitHub", "statuspage", "https://www.githubstatus.com", null, 1, "2026-08-19T00:00:00.000Z");
  db.prepare(
    "INSERT INTO status_samples (provider_id, observed_at, overall_status, ok) VALUES (?, ?, ?, ?)",
  ).run("github", "2026-08-19T14:05:00.000Z", "operational", 1);

  migrate(db);

  const rows = db.prepare("SELECT overall_status, latency_ms FROM status_samples").all() as {
    overall_status: string;
    latency_ms: number | null;
  }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.overall_status, "operational");
  assert.equal(rows[0]?.latency_ms, null);
  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("migrating from schema 12 counts every stored send as one attempt", async () => {
  const db = await freshDb();
  migrate(db);
  // Roll the database back to how it looked before retries existed.
  db.exec("ALTER TABLE notifications DROP COLUMN attempts");
  db.exec("PRAGMA user_version = 12");
  db.prepare(
    "INSERT INTO notifications (provider_id, channel, kind, text, sent_at, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("github", "telegram", "status_change", "GitHub is down", "2026-09-07T14:02:11.000Z", 0, "401");

  migrate(db);

  // One, not null: before retries a failed send was tried exactly once, so
  // that is what the row actually records — nothing has to be guessed.
  const rows = db.prepare("SELECT ok, attempts FROM notifications").all() as {
    ok: number;
    attempts: number;
  }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.ok, 0);
  assert.equal(rows[0]?.attempts, 1);
  const [version] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(version?.user_version, SCHEMA_VERSION);
  db.close();
});

test("an existing database gains the message reference table", async () => {
  const db = await freshDb();
  // A database from before message editing existed (roadmap 3.19).
  db.exec("PRAGMA user_version = 14");
  migrate(db);
  assert.ok(names(db, "table").includes("message_refs"));
  db.close();
});

test("a schema-24 database gains the detection-delay columns and the push receipts table", async () => {
  const db = await freshDb();
  migrate(db);
  db.exec("DROP TABLE push_receipts");
  db.exec("ALTER TABLE incidents DROP COLUMN declared_at");
  db.exec("ALTER TABLE incidents DROP COLUMN first_seen_at");
  db.exec("PRAGMA user_version = 24");

  migrate(db);

  const columns = (db.prepare("PRAGMA table_info(incidents)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(columns.includes("declared_at"), "declared_at missing after upgrade");
  assert.ok(columns.includes("first_seen_at"), "first_seen_at missing after upgrade");
  assert.ok(names(db, "table").includes("push_receipts"), "push_receipts missing after upgrade");
  db.close();
});

test("a schema-25 database gains the suspicions column, empty on every existing row", async () => {
  const db = await freshDb();
  migrate(db);
  db.exec("INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES ('github', 'GitHub', 'statuspage', 'https://x', NULL, 1, '2026-01-01')");
  db.exec("INSERT INTO provider_state (provider_id, overall_status, active_incidents, components, maintenances, fetched_at, failure_count, degraded_notified) VALUES ('github', 'operational', '[]', '[]', '[]', '2026-01-01', 0, 0)");
  db.exec("ALTER TABLE provider_state DROP COLUMN suspicions");
  db.exec("PRAGMA user_version = 25");

  migrate(db);

  const row = db.prepare("SELECT suspicions FROM provider_state WHERE provider_id = 'github'").get() as { suspicions: string };
  assert.equal(row.suspicions, "[]");
  db.close();
});

test("a schema-27 database gains the freshness column, null on every existing row", async () => {
  const db = await freshDb();
  migrate(db);
  db.exec("INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES ('github', 'GitHub', 'statuspage', 'https://x', NULL, 1, '2026-01-01')");
  db.exec("INSERT INTO provider_state (provider_id, overall_status, active_incidents, components, maintenances, fetched_at, failure_count, degraded_notified) VALUES ('github', 'operational', '[]', '[]', '[]', '2026-01-01', 0, 0)");
  db.exec("ALTER TABLE provider_state DROP COLUMN freshness");
  db.exec("PRAGMA user_version = 27");

  migrate(db);

  const row = db.prepare("SELECT freshness FROM provider_state WHERE provider_id = 'github'").get() as { freshness: string | null };
  assert.equal(row.freshness, null);
  db.close();
});

test("a schema-29 database gains the heartbeats table", async () => {
  const db = await freshDb();
  migrate(db);
  db.exec("DROP TABLE heartbeats");
  db.exec("PRAGMA user_version = 29");

  migrate(db);

  assert.ok(names(db, "table").includes("heartbeats"), "heartbeats missing after upgrade");
  db.close();
});

test("a database left with only one pending-damping column is repaired on the next boot", async () => {
  const db = await freshDb();
  migrate(db);
  // A boot that died between the two ALTER TABLE statements of the damping step.
  db.exec("ALTER TABLE provider_state DROP COLUMN pending_count");
  db.exec("PRAGMA user_version = 13");

  migrate(db);

  const columns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
    (column) => column.name,
  );
  assert.ok(columns.includes("pending_signature"));
  assert.ok(columns.includes("pending_count"));
  db.close();
});

test("an upgrade that fails half way leaves the previous schema, not a half-applied one", async () => {
  const db = await freshDb();
  // A stray `dashboards` table without the `layout` column: CREATE TABLE IF NOT
  // EXISTS skips it, so the version-34 step's INSERT fails long after the
  // earlier steps have created their tables.
  db.exec("CREATE TABLE dashboards (id TEXT PRIMARY KEY)");

  assert.throws(() => migrate(db));

  assert.deepEqual(names(db, "table"), ["dashboards"]);
  const [row] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  assert.equal(row?.user_version, 0);
  db.close();
});

test("migrating from schema 47 gives an existing mqtt channel its discovery field, and going down takes it away", async () => {
  const db = await freshDb();
  migrate(db);
  // How an installation from before roadmap 7.6 looks: the mqtt row as it was
  // seeded then, already filled in and switched on by its operator.
  const before = { brokerUrlEnv: "MY_BROKER", topicEnv: "MQTT_TOPIC", usernameEnv: "MQTT_USERNAME", passwordEnv: "MQTT_PASSWORD" };
  db.prepare("INSERT INTO channels (id, enabled, config) VALUES ('mqtt', 1, ?)").run(JSON.stringify(before));
  db.exec("PRAGMA user_version = 47");

  migrate(db);

  const row = () => db.prepare("SELECT enabled, config FROM channels WHERE id = 'mqtt'").get() as { enabled: number; config: string };
  assert.deepEqual(JSON.parse(row().config), { ...before, discoveryEnv: "MQTT_DISCOVERY" });
  assert.equal(row().enabled, 1);

  migrateDown(db, 47);
  assert.deepEqual(JSON.parse(row().config), before);
  db.close();
});
