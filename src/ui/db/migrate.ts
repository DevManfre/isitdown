import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import pkg from "../../../package.json" with { type: "json" };
import { rollback } from "./open.ts";
import { snapshotInto } from "./snapshot.ts";

export const SCHEMA_VERSION = 49;

/**
 * The `settings` row naming the IsItDown version that last moved the schema —
 * roadmap 10.2. What an older build reads back to say which version the file
 * needs, rather than only a schema number nobody can map to a release.
 */
export const SCHEMA_WRITTEN_BY_KEY = "schemaWrittenBy";

/** The file holding the database as it was before the upgrade to `version`. */
export const preUpgradeBackupName = (version: number): string => `pre-v${version}.db`;

/**
 * A database a newer IsItDown has already upgraded — roadmap 10.2. Thrown
 * before anything is written to it: rolling an image back is a normal thing to
 * do, and the older build reading a schema it does not know would at best
 * ignore columns and at worst write rows the newer one cannot trust.
 */
export class NewerDatabaseError extends Error {
  /** The schema version the file carries. */
  readonly found: number;
  /** The newest schema version this build knows. */
  readonly known: number;
  /** The IsItDown version that wrote it, when it said. */
  readonly writtenBy: string | null;

  constructor(found: number, known: number, writtenBy: string | null) {
    super(`the database is at schema ${found}, newer than the ${known} this version knows`);
    this.name = "NewerDatabaseError";
    this.found = found;
    this.known = known;
    this.writtenBy = writtenBy;
  }
}

export interface MigrateOptions {
  /**
   * Where the copy taken before an upgrade goes (`pre-v<N>.db`). Unset — a
   * restore's scratch file, a test — means no copy: only the instance's own
   * database is worth one.
   */
  backupDir?: string;
}

export const schemaVersionOf = (db: DatabaseSync): number => {
  const [row] = db.prepare("PRAGMA user_version").all() as { user_version: number }[];
  return row?.user_version ?? 0;
};

/**
 * Creates the schema. Idempotent and version-tracked in `PRAGMA user_version`, so
 * it runs on every boot and does nothing once the database is current.
 *
 * A provider's history hangs off its service row with ON DELETE CASCADE: removing
 * a provider from the dashboard must not leave uptime bars and incidents behind
 * for something no longer monitored.
 *
 * Returns the path of the copy taken before upgrading, or null when there was
 * nothing to upgrade, nothing to copy (a new database) or nowhere to put it.
 */
export function migrate(db: DatabaseSync, options: MigrateOptions = {}): string | null {
  const from = schemaVersionOf(db);
  if (from > SCHEMA_VERSION) throw new NewerDatabaseError(from, SCHEMA_VERSION, writtenBy(db));
  if (from === SCHEMA_VERSION) return null;

  // Roadmap 10.2: the way back from an upgrade is the file as it was, so it is
  // taken before the first write — and an upgrade that cannot take it does not
  // start. A new database (`from` 0) has nothing to keep.
  let backup: string | null = null;
  if (from > 0 && options.backupDir !== undefined) {
    backup = join(options.backupDir, preUpgradeBackupName(SCHEMA_VERSION));
    snapshotInto(db, backup);
  }

  // One transaction for the whole upgrade: SQLite's DDL and `user_version` are
  // both transactional, so an upgrade that dies half way leaves the previous
  // schema rather than a half-applied one — and a fresh database pays one
  // commit instead of one fsync per statement.
  db.exec("BEGIN");
  try {
    upgrade(db, from);
    db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(SCHEMA_WRITTEN_BY_KEY, pkg.version);
    db.exec("COMMIT");
  } catch (error) {
    rollback(db);
    throw error;
  }
  return backup;
}

/** Which IsItDown last moved the schema; null on a file older than the question. */
function writtenBy(db: DatabaseSync): string | null {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SCHEMA_WRITTEN_BY_KEY) as
      | { value: unknown }
      | undefined;
    return typeof row?.value === "string" ? row.value : null;
  } catch {
    return null;
  }
}

function upgrade(db: DatabaseSync, from: number): void {

  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      adapter     TEXT NOT NULL,
      base_url    TEXT NOT NULL,
      options     TEXT,
      enabled     INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_state (
      provider_id       TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
      overall_status    TEXT NOT NULL,
      active_incidents  TEXT NOT NULL,
      fetched_at        TEXT NOT NULL,
      failure_count     INTEGER NOT NULL DEFAULT 0,
      degraded_notified INTEGER NOT NULL DEFAULT 0,
      notify_baseline   TEXT,
      pending_signature TEXT,
      pending_count     INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS status_samples (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id    TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      observed_at    TEXT NOT NULL,
      overall_status TEXT NOT NULL,
      ok             INTEGER NOT NULL,
      latency_ms     INTEGER
    );

    CREATE TABLE IF NOT EXISTS incidents (
      provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      incident_id TEXT NOT NULL,
      name        TEXT NOT NULL,
      impact      TEXT NOT NULL,
      status      TEXT NOT NULL,
      started_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      resolved_at TEXT,
      PRIMARY KEY (provider_id, incident_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id TEXT NOT NULL,
      channel     TEXT NOT NULL,
      kind        TEXT NOT NULL,
      text        TEXT NOT NULL,
      sent_at     TEXT NOT NULL,
      ok          INTEGER NOT NULL,
      error       TEXT,
      attempts    INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channels (
      id      TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      config  TEXT NOT NULL
    );

    -- No foreign key to services(id): "*" is not a service id, and a key here
    -- would block deleting a provider. purgeService drops a provider's rules
    -- explicitly instead, where it already cascades samples and incidents.
    CREATE TABLE IF NOT EXISTS routing_rules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      position     INTEGER NOT NULL,
      provider     TEXT NOT NULL,
      classes      TEXT NOT NULL,
      min_severity TEXT NOT NULL,
      channels     TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_status_samples_provider_time
      ON status_samples (provider_id, observed_at);
    CREATE INDEX IF NOT EXISTS idx_incidents_provider_started
      ON incidents (provider_id, started_at);
    -- The incident list is paged, and its order is the page's identity: without
    -- these three, every page sorts the whole table into a temp b-tree before it
    -- can skip to the requested offset. The two partial indexes cover the
    -- state-filtered pages, so a filtered page reads only the rows it returns
    -- instead of testing resolved_at over all of them.
    CREATE INDEX IF NOT EXISTS idx_incidents_started
      ON incidents (started_at, incident_id);
    CREATE INDEX IF NOT EXISTS idx_incidents_open_started
      ON incidents (started_at, incident_id) WHERE resolved_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_incidents_closed_started
      ON incidents (started_at, incident_id) WHERE resolved_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_notifications_sent
      ON notifications (sent_at);
  `);

  if (from < 2) {
    // PRAGMA guards make a half-applied upgrade safe to re-run.
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!serviceColumns.includes("components")) {
      db.exec("ALTER TABLE services ADD COLUMN components TEXT");
    }
    const stateColumns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!stateColumns.includes("components")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN components TEXT NOT NULL DEFAULT '[]'");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS component_samples (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id  TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        component_id TEXT NOT NULL,
        observed_at  TEXT NOT NULL,
        status       TEXT NOT NULL,
        ok           INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_component_samples_provider_component_time
        ON component_samples (provider_id, component_id, observed_at);
    `);
  }

  if (from < 3) {
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!serviceColumns.includes("scope_to_components")) {
      db.exec("ALTER TABLE services ADD COLUMN scope_to_components INTEGER NOT NULL DEFAULT 0");
    }
  }

  if (from < 4) {
    // Latest-snapshot only, on purpose: the map answers "where is the fleet
    // right now", and an append-only table at 450 components a poll would add
    // roughly 216k rows a day for one provider. Replay is an explicit non-goal.
    db.exec(`
      CREATE TABLE IF NOT EXISTS map_points (
        provider_id  TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        component_id TEXT NOT NULL,
        name         TEXT NOT NULL,
        lat          REAL NOT NULL,
        lon          REAL NOT NULL,
        source       TEXT NOT NULL,
        status       TEXT NOT NULL,
        observed_at  TEXT NOT NULL,
        PRIMARY KEY (provider_id, component_id)
      );

      -- Two jobs: the honest "N could not be placed" line the card shows, and
      -- the skip that keeps the map lane from re-fetching a provider whose
      -- components are all functional (GitHub) on every cycle.
      CREATE TABLE IF NOT EXISTS map_geo_state (
        provider_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
        located     INTEGER NOT NULL,
        total       INTEGER NOT NULL,
        checked_at  TEXT NOT NULL
      );
    `);
  }

  if (from < 6) {
    // A push subscription is a delivery address the browser hands out, not an
    // operator credential: it is useless without the VAPID private key, which
    // never leaves this process. `id` hashes the endpoint so re-subscribing the
    // same browser replaces the row instead of adding a second toast target.
    db.exec(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id         TEXT PRIMARY KEY,
        endpoint   TEXT NOT NULL UNIQUE,
        p256dh     TEXT NOT NULL,
        auth       TEXT NOT NULL,
        label      TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  if (from < 7) {
    // The VAPID pair is generated and stored by src/ui/vapidKeys.ts now, so the
    // webpush row's two `*Env` references — the only reason the channel ever
    // showed environment-variable fields in the dashboard — are dropped. A
    // stale reference left here would still be described to the UI and would
    // still be checked against the environment for a value nothing reads.
    const row = db.prepare("SELECT config FROM channels WHERE id = 'webpush'").get() as
      | { config?: string }
      | undefined;
    if (row?.config !== undefined) {
      const config = JSON.parse(row.config) as Record<string, string>;
      delete config["publicKeyEnv"];
      delete config["privateKeyEnv"];
      db.prepare("UPDATE channels SET config = ? WHERE id = 'webpush'").run(JSON.stringify(config));
    }
    // Every existing subscription was registered against the key pair that used
    // to come from the environment, and the server now signs with one of its
    // own: those endpoints would reject each push (403, not the 410 that prunes
    // a device) and the operator would watch a device list that can no longer
    // receive anything. Clearing them makes the one working repair — press
    // "enable on this browser" again — the obvious one.
    db.exec("DELETE FROM push_subscriptions");
  }

  if (from < 8) {
    const stateColumns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!stateColumns.includes("maintenances")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN maintenances TEXT NOT NULL DEFAULT '[]'");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS maintenances (
        provider_id    TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        maintenance_id TEXT NOT NULL,
        name           TEXT NOT NULL,
        status         TEXT NOT NULL,
        starts_at      TEXT NOT NULL,
        ends_at        TEXT,
        component_ids  TEXT NOT NULL,
        first_seen_at  TEXT NOT NULL,
        last_seen_at   TEXT NOT NULL,
        PRIMARY KEY (provider_id, maintenance_id)
      );
      CREATE INDEX IF NOT EXISTS idx_maintenances_provider_start ON maintenances (provider_id, starts_at);
    `);
  }

  if (from < 9) {
    // An installation upgrading here has no rules and would otherwise match
    // nothing, which means notifying nobody. The catch-all reproduces the
    // previous behaviour exactly, and being a real row it is visible and
    // editable in the dashboard instead of being a special case in the matcher.
    //
    // It targets every channel by wildcard rather than by name so that a
    // channel shipped in a future version is covered too. Enumerating would
    // leave the new channel in no rule at all, and it would silently never
    // notify — the same hazard seed.ts avoids by re-seeding channels on boot.
    const [existing] = db.prepare("SELECT COUNT(*) AS n FROM routing_rules").all() as { n: number }[];
    if ((existing?.n ?? 0) === 0) {
      db.prepare(
        "INSERT INTO routing_rules (position, provider, classes, min_severity, channels) VALUES (?, ?, ?, ?, ?)",
      ).run(
        0,
        "*",
        JSON.stringify(["status", "incident", "maintenance", "monitoring"]),
        "any",
        JSON.stringify(["*"]),
      );
    }
  }

  if (from < 10) {
    // Null means "the global cadence", which is what every existing provider
    // was on: a default here would freeze today's global interval onto every
    // row and stop a later change to it from reaching them.
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!serviceColumns.includes("interval_minutes")) {
      db.exec("ALTER TABLE services ADD COLUMN interval_minutes INTEGER");
    }
  }

  if (from < 11) {
    // A removal is a soft delete now: the row stays, marked, for a grace period
    // in which it can be restored, and only then does the cascade take its
    // samples, incidents, maintenances and rules. Null is "not removed", which
    // is what every existing row is.
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!serviceColumns.includes("deleted_at")) {
      db.exec("ALTER TABLE services ADD COLUMN deleted_at TEXT");
    }
  }

  if (from < 12) {
    // How long the provider's page took to answer the read behind the sample.
    // Null is "not measured", which every existing row is, and which a
    // backfilled row stays: an incident feed says nothing about response times.
    const sampleColumns = (db.prepare("PRAGMA table_info(status_samples)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!sampleColumns.includes("latency_ms")) {
      db.exec("ALTER TABLE status_samples ADD COLUMN latency_ms INTEGER");
    }
  }

  if (from < 13) {
    // How many times the channel was asked to take the message. One is what
    // every existing row was: before retries, a failed send was logged and
    // dropped, so a stored failure is a row that was tried exactly once.
    const notificationColumns = (
      db.prepare("PRAGMA table_info(notifications)").all() as { name: string }[]
    ).map((column) => column.name);
    if (!notificationColumns.includes("attempts")) {
      db.exec("ALTER TABLE notifications ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1");
    }
  }

  if (from < 14) {
    // Flap damping's two columns. Both nullable and empty on an existing row:
    // no baseline of its own means the last sample stands in, which is exactly
    // how the store behaved before damping existed.
    const stateColumns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!stateColumns.includes("notify_baseline")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN notify_baseline TEXT");
    }
    if (!stateColumns.includes("pending_signature")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN pending_signature TEXT");
    }
    if (!stateColumns.includes("pending_count")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN pending_count INTEGER NOT NULL DEFAULT 0");
    }
    // A mute is per provider and set by the operator, so it belongs beside the
    // provider's own configuration rather than in its runtime state — it
    // survives a state reset, and it is part of what /config reports.
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!serviceColumns.includes("muted_until")) {
      db.exec("ALTER TABLE services ADD COLUMN muted_until TEXT");
    }

    // The webhook channel's signing secret (roadmap 3.16). Seeding only covers
    // a fresh database, so an existing installation is given the *field* here —
    // the variable it names may well not be set, and an unset secret is an
    // unsigned request, exactly as before.
    const webhook = db.prepare("SELECT config FROM channels WHERE id = 'webhook'").get() as
      | { config: string }
      | undefined;
    if (webhook !== undefined) {
      const config = JSON.parse(webhook.config) as Record<string, string>;
      if (config["secretEnv"] === undefined) {
        db.prepare("UPDATE channels SET config = ? WHERE id = 'webhook'").run(
          JSON.stringify({ ...config, secretEnv: "WEBHOOK_SECRET" }),
        );
      }
    }
  }

  if (from < 15) {
    // One row per channel per incident: the id of the message we sent about it,
    // so the next update can edit that message instead of adding another
    // (roadmap 3.19). Cascaded with the provider like its samples and
    // incidents — a reference to a message about a provider that is gone can
    // never be useful again.
    //
    // The incident id is the provider's own, not a row in `incidents`: an
    // incident can be notified about before the history service has written it,
    // and a foreign key here would turn that ordering into a failed insert.
    db.exec(`
      CREATE TABLE IF NOT EXISTS message_refs (
        channel TEXT NOT NULL,
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        incident_id TEXT NOT NULL,
        ref TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (channel, provider_id, incident_id)
      );
    `);
  }

  if (from < 16) {
    // Provider groups — "my stack" (roadmap 2.6). A column rather than a table:
    // a group is a name a provider carries, exactly as the Light edition's
    // `config.yml` writes it, and a table would make the two editions describe
    // the same thing two ways. Nullable, because a fleet is flat until an
    // operator groups it.
    const columns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("group_name")) {
      db.exec("ALTER TABLE services ADD COLUMN group_name TEXT");
    }
  }

  if (from < 17) {
    // Operator notes on an incident — roadmap 5.3. "This is why our deploy
    // failed on Tuesday" is the one thing about an incident that IsItDown can
    // never observe and nobody else will write down.
    //
    // Cascaded with the provider like its samples and incidents, and keyed by
    // the provider's own incident id rather than by a row in `incidents`: a note
    // can be written about an incident the history service has not finished
    // recording, and a foreign key there would turn that ordering into a failed
    // insert.
    db.exec(`
      CREATE TABLE IF NOT EXISTS incident_notes (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        incident_id TEXT NOT NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_incident_notes_incident
        ON incident_notes (provider_id, incident_id, created_at);
    `);
  }

  if (from < 18) {
    // Silent-outage cross-check — roadmap 1.10. A column beside `group_name`
    // for the same reason: it is a name a probe carries, written identically in
    // the Light edition's `config.yml`, and a table would let the two editions
    // describe one relationship two ways. Nullable, because a probe checks
    // nothing but itself until an operator says otherwise.
    const columns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("cross_checks")) {
      db.exec("ALTER TABLE services ADD COLUMN cross_checks TEXT");
    }
  }

  if (from < 19) {
    // Per-provider SLA target and error budget — roadmap 4.13. A column beside
    // `group_name` and `cross_checks` for the same reason both of those are
    // one: it is a number the provider carries, written identically in the
    // Light edition's `config.yml`, and a table would let the two editions
    // describe one fact two ways. Nullable, because most providers are watched
    // without anybody having promised anything about them.
    const columns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("sla_target")) {
      db.exec("ALTER TABLE services ADD COLUMN sla_target REAL");
    }

    // One row per provider per month it has already been warned about (roadmap
    // 4.13). The burn alert is a statement about a month, so it is said once a
    // month — and unlike the dispatcher's hourly cap, that state cannot live in
    // memory: a restart on the 12th would say it again, and an operator who
    // reads the same sentence twice stops reading it.
    db.exec(`
      CREATE TABLE IF NOT EXISTS sla_notices (
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        month       TEXT NOT NULL,
        notified_at TEXT NOT NULL,
        PRIMARY KEY (provider_id, month)
      );
    `);
  }

  if (from < 20) {
    // Provider trust episodes — roadmap 8.1. One row per closed disagreement
    // between a probe and the page that is supposed to speak for it.
    //
    // A table rather than an aggregation over `status_samples` on every read,
    // for the reason 7.4 measured: the two endpoints that fall over at scale
    // are exactly the ones that aggregate over samples, and a card with a
    // selectable window would re-aggregate on every change of window. Episodes
    // are few — ten of them is the floor for showing anything at all — so the
    // window filter here reads a small table instead.
    //
    // `component_id` is `''` rather than NULL for the aggregate comparison:
    // SQLite counts NULLs as distinct in a UNIQUE constraint, so a nullable
    // column would let the same episode be written twice.
    db.exec(`
      CREATE TABLE IF NOT EXISTS trust_episodes (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        probe_id           TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        page_id            TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        component_id       TEXT NOT NULL DEFAULT '',
        probe_down_at      TEXT NOT NULL,
        probe_up_at        TEXT NOT NULL,
        page_admitted_at   TEXT,
        page_cleared_at    TEXT,
        outcome            TEXT NOT NULL,
        excluded           TEXT,
        delay_minutes      INTEGER,
        observed_minutes   INTEGER NOT NULL,
        admitted_minutes   INTEGER NOT NULL,
        resolution_minutes INTEGER NOT NULL,
        UNIQUE (probe_id, page_id, component_id, probe_down_at)
      );
      CREATE INDEX IF NOT EXISTS idx_trust_episodes_pair_time
        ON trust_episodes (probe_id, page_id, component_id, probe_down_at);
    `);
  }

  if (from < 21) {
    // Which revision of the adapter read this sample — roadmap 10.4. Nullable
    // rather than defaulted to 1: an existing row was written before any
    // adapter declared a version, and "1" there would be a claim nobody made.
    // A null reads as "unknown revision", which is the honest answer and the
    // one an uptime figure spanning the seam has to be able to say.
    const sampleColumns = (db.prepare("PRAGMA table_info(status_samples)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!sampleColumns.includes("adapter_version")) {
      db.exec("ALTER TABLE status_samples ADD COLUMN adapter_version INTEGER");
    }
    // Existence-checked, unlike the table above: `component_samples` is created
    // by the step below rather than by the base schema, so a database old
    // enough to predate it reaches here without one.
    const hasComponentSamples =
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'component_samples'")
        .all().length > 0;
    if (hasComponentSamples) {
      const componentColumns = (
        db.prepare("PRAGMA table_info(component_samples)").all() as { name: string }[]
      ).map((column) => column.name);
      if (!componentColumns.includes("adapter_version")) {
        db.exec("ALTER TABLE component_samples ADD COLUMN adapter_version INTEGER");
      }
    }
  }

  if (from < 22) {
    // Poller liveness as a trace of its own — roadmap 10.1. Until now a stretch
    // where nothing was running left no mark at all: the samples are simply
    // absent, and absent reads as "nothing bad happened" on a bar and as a hole
    // in a line, depending on which query asked. One row per finished cycle is
    // what lets a gap be named as a gap.
    //
    // `interval_minutes` is stored rather than read from today's configuration
    // because it is what decides how long a silence has to be before it is an
    // outage of ours, and the cadence the operator has since changed says
    // nothing about a cycle that ran under the old one.
    db.exec(`
      CREATE TABLE IF NOT EXISTS poll_cycles (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at      TEXT NOT NULL,
        finished_at     TEXT NOT NULL,
        interval_minutes REAL NOT NULL,
        providers       INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_poll_cycles_started ON poll_cycles (started_at);
    `);
  }

  if (from < 23) {
    // The operator's own timeline markers — roadmap 12.1. "We deployed at
    // 14:05" is the one thing on a chart IsItDown can never observe, and it is
    // the difference between "Cloudflare had a bad afternoon" and "our release
    // did", which is the question actually being asked during an incident.
    //
    // `provider_id` is nullable and carries no foreign key on purpose: a
    // deploy is usually about the whole fleet, and a marker that named a
    // provider would vanish with it — which is wrong, because the note about
    // the afternoon outlives the decision to stop watching that page.
    //
    // `colour` is a token name, never a hex value: the dashboard resolves it
    // through `chartConfig.ts` like every other chart colour, so a marker is
    // legible in both themes and cannot be set to something invisible.
    db.exec(`
      CREATE TABLE IF NOT EXISTS annotations (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        at          TEXT NOT NULL,
        label       TEXT NOT NULL,
        colour      TEXT NOT NULL,
        provider_id TEXT,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_annotations_at ON annotations (at);
    `);
  }

  if (from < 24) {
    // Which source is the record for this provider — roadmap 9.1. A column
    // beside `group_name`, `cross_checks` and `sla_target` for the same reason
    // all three are one: it is a fact the provider carries, written identically
    // in the Light edition's `config.yml`, and a table would let the two
    // editions describe one fact two ways.
    //
    // Nullable and left null on every existing row: absent means "whatever this
    // adapter implies" (`src/adapters/authority.ts`), so a probe reads
    // `observed` and a status page reads `declared` without anybody being
    // migrated into an answer they did not give — and the rule stays a rule
    // rather than being frozen onto rows the day it was written.
    const columns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("authority")) {
      db.exec("ALTER TABLE services ADD COLUMN authority TEXT");
    }
  }

  if (from < 25) {
    // Detection delay — roadmap 1.1. `started_at` cannot answer it: it is the
    // provider's last-update time at first sight, clamped to the poll, so it is
    // neither when the provider declared the incident nor when we noticed.
    //
    // `declared_at` is the provider's own publication stamp, null for a page
    // that publishes none. `first_seen_at` is the poll that first carried the
    // incident, and stays null when that poll was the provider's very first
    // reading: an incident already open on the day a page is added was not
    // *detected* late, it predates the watching. Both stay null on every
    // existing row for the same reason — nobody was measuring.
    const columns = (db.prepare("PRAGMA table_info(incidents)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("declared_at")) db.exec("ALTER TABLE incidents ADD COLUMN declared_at TEXT");
    if (!columns.includes("first_seen_at")) db.exec("ALTER TABLE incidents ADD COLUMN first_seen_at TEXT");

    // The provider push subscription's only proof of life — roadmap 1.2.
    // Statuspage sends no test event, so "this works" can only ever mean "a
    // real one arrived", and that has to outlive a restart to be worth
    // showing. One row per provider, overwritten: the question the dashboard
    // asks is "when did the last one come", never "list them all".
    db.exec(`
      CREATE TABLE IF NOT EXISTS push_receipts (
        provider_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
        received_at TEXT NOT NULL,
        count INTEGER NOT NULL
      );
    `);
  }

  if (from < 26) {
    // Suspected readings — roadmap 1.3. A column on the provider's live state
    // rather than a table: they are part of "what we currently believe", read
    // with it on every cycle and every /status, and only the open ones matter.
    const columns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("suspicions")) {
      db.exec("ALTER TABLE provider_state ADD COLUMN suspicions TEXT NOT NULL DEFAULT '[]'");
    }
  }

  if (from < 27) {
    // A probe's cadence in seconds — roadmap 1.6. A column of its own rather
    // than a fractional `interval_minutes`: the minute column stays the integer
    // every reader of it has always assumed.
    const columns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("interval_seconds")) db.exec("ALTER TABLE services ADD COLUMN interval_seconds INTEGER");
  }

  if (from < 28) {
    // How long each reading has looked the same — roadmap 1.8. A column on the
    // live state for the reason suspicions are one: it is read with it on every
    // cycle, and only the current value matters. Null until first read.
    const columns = (db.prepare("PRAGMA table_info(provider_state)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("freshness")) db.exec("ALTER TABLE provider_state ADD COLUMN freshness TEXT");
  }

  if (from < 29) {
    // Retroactive incident edits — roadmap 1.11. `incidents` cannot answer it:
    // its row is overwritten on every poll, which is right for "what is open
    // now" and exactly wrong for "what did the page first say".
    //
    // `incident_versions` holds the first version of a resolved incident read
    // back from the provider's own feed, and never moves once written. Its
    // impact is the one last seen live when we watched the incident open,
    // because a downgrade at resolution time is the commonest rewrite of all.
    // `incident_revisions` is every field later found to differ from it, one
    // row per field and new value, so a re-read finding the same edit again
    // adds nothing.
    db.exec(`
      CREATE TABLE IF NOT EXISTS incident_versions (
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        incident_id TEXT NOT NULL,
        impact      TEXT NOT NULL,
        started_at  TEXT NOT NULL,
        resolved_at TEXT NOT NULL,
        read_at     TEXT NOT NULL,
        PRIMARY KEY (provider_id, incident_id)
      );
      CREATE TABLE IF NOT EXISTS incident_revisions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        incident_id TEXT NOT NULL,
        field       TEXT NOT NULL,
        before      TEXT NOT NULL,
        after       TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        UNIQUE (provider_id, incident_id, field, after)
      );
    `);
  }

  if (from < 30) {
    // Passive monitors — roadmap 2.5. One row per heartbeat provider, written
    // by the job's own call rather than by a poll. `armed_at` is when the
    // monitor started waiting, so a job that never calls at all is late from
    // then on instead of pending forever.
    db.exec(`
      CREATE TABLE IF NOT EXISTS heartbeats (
        provider_id  TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
        armed_at     TEXT NOT NULL,
        last_ping_at TEXT,
        pings        INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  if (from < 31) {
    // Provider dependencies - roadmap 2.9. A JSON list of provider ids a
    // provider runs on, on the row like `group_name` and `cross_checks`: the
    // Light edition's `config.yml` writes it as a field of the provider too,
    // and a table would make the two editions describe one thing two ways.
    const dependencyColumns = (
      db.prepare("PRAGMA table_info(services)").all() as { name: string }[]
    ).map((column) => column.name);
    if (!dependencyColumns.includes("depends_on")) {
      db.exec("ALTER TABLE services ADD COLUMN depends_on TEXT");
    }
  }

  if (from < 32) {
    // "I'm on it" — roadmap 3.1. One row per provider whose current trouble has
    // been taken in charge, read back by the escalation in 3.2. Cascaded with
    // the provider: an acknowledgement of a provider that is gone is about
    // nothing. Not part of a backup — see `dbBackup.ts` — because a restored
    // acknowledgement would silence an escalation for trouble nobody is
    // looking at any more.
    db.exec(`
      CREATE TABLE IF NOT EXISTS acks (
        provider_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
        acked_at TEXT NOT NULL,
        acked_by TEXT NOT NULL
      );
    `);
  }

  if (from < 33) {
    // Why a provider matters and who answers for it — roadmap 3.7. On the row
    // like `sla_target`: the Light edition writes both as fields of the
    // provider, and a side table would describe one thing two ways.
    const contextColumns = (
      db.prepare("PRAGMA table_info(services)").all() as { name: string }[]
    ).map((column) => column.name);
    if (!contextColumns.includes("impact")) db.exec("ALTER TABLE services ADD COLUMN impact TEXT");
    if (!contextColumns.includes("owner")) db.exec("ALTER TABLE services ADD COLUMN owner TEXT");
    // Recipients — roadmap 3.5. Channels as a JSON list in order of
    // preference, like a routing rule's; `position` keeps the list in the
    // order the operator wrote it, which the dashboard shows it back in.
    // Incident follows — roadmap 3.6. Cascaded with the provider, and not part
    // of a backup for the reason acks are not: a restored follow would page
    // every channel about an incident nobody is watching any more.
    db.exec(`
      CREATE TABLE IF NOT EXISTS recipients (
        id TEXT PRIMARY KEY,
        position INTEGER NOT NULL,
        name TEXT NOT NULL,
        channels TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS incident_follows (
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        incident_id TEXT NOT NULL,
        followed_at TEXT NOT NULL,
        PRIMARY KEY (provider_id, incident_id)
      );
    `);
  }

  if (from < 34) {
    // The composable Overview — roadmap 4.1. A table rather than a settings
    // key so several named dashboards (4.2) are rows, not a migration. A NULL
    // layout follows the default in code, so an operator who never customised
    // still gets the blocks later releases add.
    db.exec(`
      CREATE TABLE IF NOT EXISTS dashboards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        layout TEXT,
        updated_at TEXT NOT NULL
      );
    `);
    db.prepare("INSERT OR IGNORE INTO dashboards (id, name, layout, updated_at) VALUES ('default', 'Overview', NULL, ?)").run(
      new Date().toISOString(),
    );
  }

  if (from < 35) {
    // Named dashboards — roadmap 4.2. `position` is the rail's order; `home` the
    // one the Overview opens on. A row with no home flag at all (a backup taken
    // before this version) is not an error: the first by position is home.
    const dashboardColumns = (db.prepare("PRAGMA table_info(dashboards)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!dashboardColumns.includes("position")) {
      db.exec("ALTER TABLE dashboards ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
    }
    if (!dashboardColumns.includes("home")) {
      db.exec("ALTER TABLE dashboards ADD COLUMN home INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE dashboards SET home = 1 WHERE id = 'default'");
    }
  }

  if (from < 36) {
    // Runbook, tags, planned mutes and the operator's own maintenance windows —
    // roadmap 5.1–5.4. On the row, like `impact` and `owner`: the Light edition
    // writes all four as fields of the provider, and a side table would describe
    // one thing two ways. The three lists are JSON, like `depends_on`.
    const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    for (const column of ["runbook", "tags", "mute_schedules", "maintenance_windows"]) {
      if (!serviceColumns.includes(column)) db.exec(`ALTER TABLE services ADD COLUMN ${column} TEXT`);
    }
  }

  if (from < 37) {
    // Named configuration snapshots — roadmap 5.8. The `config.yml` export as
    // text, kept under a name the operator chose; credentials are `${VAR}`
    // references in it, so nothing secret is stored.
    db.exec(`
      CREATE TABLE IF NOT EXISTS config_snapshots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL UNIQUE,
        yaml       TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  if (from < 38) {
    // Configuration history — roadmap 5.7. One row per value a write moved:
    // when, who (a configurable header, `local` by default), what it was and
    // what it became. Credentials appear as events only, never as values.
    db.exec(`
      CREATE TABLE IF NOT EXISTS config_audit (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        at     TEXT NOT NULL,
        actor  TEXT NOT NULL,
        method TEXT NOT NULL,
        route  TEXT NOT NULL,
        kind   TEXT NOT NULL,
        target TEXT NOT NULL,
        field  TEXT NOT NULL,
        before TEXT,
        after  TEXT
      );
      CREATE INDEX IF NOT EXISTS config_audit_at ON config_audit (at DESC, id DESC);
    `);
  }

  if (from < 39) {
    // A star on a provider — roadmap 5.14. On the row like `scope_to_components`: the
    // Light edition writes it as a field of the provider, so a side table would
    // describe one thing two ways.
    const starColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!starColumns.includes("favorite")) {
      db.exec("ALTER TABLE services ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0");
    }
  }

  if (from < 40) {
    // The last readings a provider gave, whole — roadmap 5.12. `status_samples`
    // keeps one number per poll, enough to draw a bar but not to say why an alert
    // was sent; replaying the diff needs the incidents and components the
    // reading carried. Normalized rather than the provider's raw JSON: the diff
    // engine never saw the raw body, and a Cloudflare summary is a hundred
    // kilobytes a poll. Bounded per provider in the store, not here.
    db.exec(`
      CREATE TABLE IF NOT EXISTS status_readings (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        observed_at TEXT NOT NULL,
        reading     TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS status_readings_provider ON status_readings (provider_id, observed_at);
    `);
  }

  if (from < 41) {
    // What retention keeps of a day it deletes — roadmap 6.1. One row per
    // provider per UTC day: the worst severity rank, the sample counts and the
    // incidents that started that day. Kept forever, a few dozen bytes a day,
    // so a year-old bar and a year-on-year comparison have something to read.
    db.exec(`
      CREATE TABLE IF NOT EXISTS daily_rollups (
        provider_id   TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        day           TEXT NOT NULL,
        worst         INTEGER NOT NULL DEFAULT 0,
        ok_samples    INTEGER NOT NULL DEFAULT 0,
        total_samples INTEGER NOT NULL DEFAULT 0,
        incidents     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (provider_id, day)
      );
    `);
    // The operator's own price of an hour of this provider being down —
    // roadmap 6.3. NULL means no figure was declared.
    const costColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!costColumns.includes("outage_cost_per_hour")) {
      db.exec("ALTER TABLE services ADD COLUMN outage_cost_per_hour REAL");
    }
  }

  if (from < 42) {
    // The operator's own metric, drawn under the incidents — roadmap 6.11.
    // A Prometheus series stores only where to ask; a CSV one stores its points,
    // because nowhere else has them. Deleting a series takes its points along.
    db.exec(`
      CREATE TABLE IF NOT EXISTS operator_series (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        unit       TEXT NOT NULL DEFAULT '',
        source     TEXT NOT NULL CHECK (source IN ('prometheus', 'csv')),
        url        TEXT,
        query      TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operator_points (
        series_id INTEGER NOT NULL REFERENCES operator_series(id) ON DELETE CASCADE,
        at        TEXT NOT NULL,
        value     REAL NOT NULL,
        PRIMARY KEY (series_id, at)
      );
    `);
  }

  if (from < 43) {
    // Named, scoped, revocable API tokens — roadmap 9.11. Only a hash is kept:
    // the token is shown once, at creation, and nothing can read it back.
    // Revoking stamps `revoked_at` rather than deleting, so the list can still
    // say what a token was called and when it was last used.
    db.exec(`
      CREATE TABLE IF NOT EXISTS api_tokens (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,
        scopes       TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at   TEXT
      );
    `);
  }

  if (from < 44) {
    // Who put a marker on the timeline — roadmap 9.3: the name the trusted
    // reverse proxy asserted, null without one. Nullable rather than defaulted
    // to "local": every marker before this column had nobody to name.
    const annotationColumns = (db.prepare("PRAGMA table_info(annotations)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!annotationColumns.includes("created_by")) {
      db.exec("ALTER TABLE annotations ADD COLUMN created_by TEXT");
    }
  }

  if (from < 45) {
    // How a provider appears on the public page — roadmap 9.12. One JSON column,
    // null for "as before" (shown, real name, full detail), so no existing row
    // changes meaning on upgrade.
    const publicColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!publicColumns.includes("public_page")) {
      db.exec("ALTER TABLE services ADD COLUMN public_page TEXT");
    }
  }

  if (from < 46) {
    // A closed day's bucket, kept once computed — roadmap 8.1. Aggregating
    // `status_samples` on every read is what put `/status` and `/history` at
    // seconds past ~400 providers; a day that is over does not change, so it is
    // aggregated once and read back.
    //
    // Keyed by the UTC instants the day runs between rather than by
    // `daily_rollups`' UTC day: a bucket is the operator's calendar day
    // (roadmap 10.7), and the same key under another zone is another row
    // instead of a wrong answer. A row with no samples is kept too, so a day
    // nothing was measured on is not re-aggregated on every read.
    //
    // The trigger is what keeps a row honest: any sample landing inside a
    // kept day — a backfill, an outpost's late answer — drops it, and the next
    // read aggregates that day again.
    db.exec(`
      CREATE TABLE IF NOT EXISTS day_buckets (
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        starts_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        day TEXT NOT NULL,
        worst INTEGER NOT NULL,
        ok_samples INTEGER NOT NULL,
        total_samples INTEGER NOT NULL,
        PRIMARY KEY (provider_id, starts_at, ends_at)
      );
      CREATE TRIGGER IF NOT EXISTS day_buckets_on_sample AFTER INSERT ON status_samples
      BEGIN
        DELETE FROM day_buckets
        WHERE provider_id = NEW.provider_id AND starts_at <= NEW.observed_at AND ends_at > NEW.observed_at;
      END;
    `);
  }

  if (from < 47) {
    // Fire drills — roadmap 15.10. A drill is a row rather than a timer in
    // memory so a restart in the middle of one still sends the all-clear: the
    // people it paged are otherwise left believing in an outage that never was.
    // `baseline` is the real reading the drill started from, which is what the
    // all-clear is diffed back to; `reading` is the pretend one.
    //
    // The notification flag keeps a drill's messages in the delivery log, to
    // show who it reached, and out of everything that counts real alerts.
    const notificationColumns = (db.prepare("PRAGMA table_info(notifications)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!notificationColumns.includes("drill")) {
      db.exec("ALTER TABLE notifications ADD COLUMN drill INTEGER NOT NULL DEFAULT 0");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS fire_drills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        ended_at TEXT,
        baseline TEXT NOT NULL,
        reading TEXT NOT NULL
      );
    `);
  }

  if (from < 48) {
    // The mqtt channel's Home Assistant discovery switch (roadmap 7.6). Seeding
    // only covers a fresh database, so an existing installation is given the
    // *field* here, like the webhook's secret at 14: the variable it names is
    // unset until the operator sets it, and unset is off — as before.
    const mqtt = db.prepare("SELECT config FROM channels WHERE id = 'mqtt'").get() as { config: string } | undefined;
    if (mqtt !== undefined) {
      const config = JSON.parse(mqtt.config) as Record<string, string>;
      if (config["discoveryEnv"] === undefined) {
        db.prepare("UPDATE channels SET config = ? WHERE id = 'mqtt'").run(
          JSON.stringify({ ...config, discoveryEnv: "MQTT_DISCOVERY" }),
        );
      }
    }
  }

  if (from < 49) {
    // The maintenance calendar feed (roadmap 7.3). A subscribed calendar keeps
    // one event per UID and only takes a changed copy when its SEQUENCE climbs,
    // so a window counts its own edits; and a future window the provider stops
    // declaring is remembered as cancelled rather than left looking scheduled.
    const columns = (db.prepare("PRAGMA table_info(maintenances)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    // No columns means no table to extend (a hand-pruned database): nothing to do.
    if (columns.length > 0 && !columns.includes("revision")) {
      db.exec("ALTER TABLE maintenances ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
    }
    if (columns.length > 0 && !columns.includes("cancelled_at")) db.exec("ALTER TABLE maintenances ADD COLUMN cancelled_at TEXT");
  }

  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}
