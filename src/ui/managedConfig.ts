import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { LineCounter, parseDocument } from "yaml";
import { z } from "zod";
import { USER_AGENT } from "../core/http.ts";
import type { Logger } from "../core/logger.ts";
import { readCapped } from "../core/outboundPolicy.ts";
import { watchConfigFile } from "../light/config/hotReload.ts";
import { resolveIncludes } from "../light/config/include.ts";
import { SETTING_ALIASES, auditDocument, diffAuditDocuments, recordChanges, type AuditEntry } from "./configAudit.ts";
import { importConfigDocument, type ImportReport } from "./configFile.ts";
import { savepoint } from "./db/open.ts";
import { updateChannel } from "./dbChannels.ts";
import { listServices } from "./dbServices.ts";

/**
 * The dashboard's configuration kept in step with a file — roadmap 7.14.
 *
 * `CONFIG_SOURCE` names a `config.yml` in the Light edition's schema: a path,
 * or the https address a Git host serves the raw file at. Unlike `SEED_CONFIG`,
 * which is read once into an empty database, this one stays the source of
 * truth for what it states: applied at boot, when the file changes, every few
 * minutes, and on request.
 *
 * What the file states is read-only in the dashboard; everything else stays
 * the operator's. Which is which is one JSON row in `settings` rather than a
 * column on five tables: the file owns whole things — a provider, a channel,
 * the rules, a setting — and a row that is gone when the feature is off leaves
 * no mark on the schema.
 *
 * A file that stops being valid changes nothing: the last version that applied
 * stays in force and the problem is reported. Only a first boot has nothing to
 * fall back on, and refuses to start, as the Light edition does.
 */

export const MANAGED_KEY = "managedConfig";

/** How often the source is read again: the only way a remote file is noticed at all. */
export const RECONCILE_INTERVAL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_CONFIG_BYTES = 1024 * 1024;

/** Light settings this edition takes from its environment instead. */
const FILE_ONLY_KEYS = ["egress", "heartbeat", "kumaPush", "history"];

/** Provider fields that stay the operator's: day-to-day actions, not configuration. */
const FREE_SERVICE_FIELDS = new Set(["mutedUntil", "favorite"]);

const recordSchema = z.object({
  services: z.array(z.string()),
  channels: z.array(z.string()),
  settings: z.array(z.string()),
  routing: z.boolean(),
  recipients: z.boolean(),
  appliedAt: z.string(),
});
type ManagedRecord = z.infer<typeof recordSchema>;

/** What `GET /config` says about the file. */
export interface ManagedDescription extends ManagedRecord {
  /** The path, or the address without its query. */
  source: string;
  checkedAt: string;
  /** Why the last read was not applied; null when it was. */
  error: string | null;
}

export type ReconcileTrigger = "boot" | "watch" | "interval" | "request";

export interface ManagedConfig {
  /** Whether `CONFIG_SOURCE` is set at all. */
  readonly following: boolean;
  describe(): ManagedDescription | null;
  /** Reads the source and applies it. Throws, having written nothing, when it cannot. */
  reconcile(trigger: ReconcileTrigger): Promise<{ changes: number }>;
  /** Starts watching; the server calls it, so a test's runtime stays still. */
  start(): void;
  stop(): void;
  /** Each answers why the write is refused, or null when the file has no say in it. */
  refusesService(id: string, fields?: readonly string[]): string | null;
  refusesChannel(id: string): string | null;
  refusesSettings(keys: readonly string[]): string | null;
  refuses(what: "routing" | "recipients" | "everything"): string | null;
  refusesRevert(entry: Pick<AuditEntry, "kind" | "target" | "field">): string | null;
}

export interface ManagedConfigOptions {
  db: DatabaseSync;
  env: NodeJS.ProcessEnv;
  logger: Logger;
  /** Called after an apply that moved something, except the one at boot. */
  onApplied?: ((report: ImportReport, trigger: ReconcileTrigger) => void) | undefined;
  intervalMs?: number | undefined;
}

/** Whether this boot follows a file — the starter providers then stay out of its way. */
export const configSourceRequested = (env: NodeJS.ProcessEnv): boolean => (env["CONFIG_SOURCE"] ?? "").trim() !== "";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createManagedConfig(options: ManagedConfigOptions): ManagedConfig {
  const { db, env, logger } = options;
  const source = (env["CONFIG_SOURCE"] ?? "").trim();
  const active = source !== "";
  const remote = /^https?:\/\//i.test(source);
  const label = remote ? withoutQuery(source) : source;

  if (active) {
    const rival = ["SEED_CONFIG", "SEED_PROVIDERS", "DEMO_SEED"].find((name) => (env[name] ?? "") !== "" && env[name] !== "false");
    if (rival !== undefined) {
      throw new Error(`CONFIG_SOURCE is set together with ${rival}: set one — the file already says which providers to watch`);
    }
  }

  let checkedAt = "";
  let failure: string | null = null;
  /** The document last applied, so an unchanged file is not written again every five minutes. */
  let applied: string | undefined;
  let etag: string | null = null;
  let ignoredReported = false;
  let queue: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let unwatch: (() => void) | undefined;

  const readRecord = (): ManagedRecord | null => {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MANAGED_KEY) as { value: string } | undefined;
    if (row === undefined) return null;
    try {
      return recordSchema.parse(JSON.parse(row.value));
    } catch {
      logger.warn("the record of what the configuration file manages is unreadable; it is rebuilt from the file");
      return null;
    }
  };

  if (!active && readRecord() !== null) {
    db.prepare("DELETE FROM settings WHERE key = ?").run(MANAGED_KEY);
    logger.info("CONFIG_SOURCE is no longer set: what the file managed is editable in the dashboard again");
  }

  /** The document, or null when a remote answered that nothing changed. */
  async function read(trigger: ReconcileTrigger): Promise<unknown> {
    if (!remote) {
      let raw: string;
      try {
        raw = await readFile(source, "utf8");
      } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        throw new Error(`${source} ${missing ? "was not found — mount it, or unset CONFIG_SOURCE" : "could not be read"}`, { cause: error });
      }
      const { document, lines } = parseSource(raw);
      const included = await resolveIncludes(source, { name: source, document, lines }, document.toJS());
      if (included.problems.length > 0) throw new Error(included.problems.join("; "));
      return included.value;
    }
    const token = (env["CONFIG_SOURCE_TOKEN"] ?? "").trim();
    // Plain `fetch`, as the outbound heartbeat: the address is the deploy's own,
    // and a private Git host is usually on the network the egress policy refuses.
    const response = await fetch(source, {
      headers: {
        "user-agent": USER_AGENT,
        ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
        ...(etag === null || trigger !== "interval" ? {} : { "if-none-match": etag }),
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).catch((error: unknown) => {
      // The address may carry a token in its query, so only the label is said.
      throw new Error(`${label} could not be reached: ${error instanceof Error ? error.name : "error"}`);
    });
    if (response.status === 304) return null;
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${label} answered HTTP ${response.status}`);
    }
    const { document } = parseSource(new TextDecoder().decode(await readCapped(response, MAX_CONFIG_BYTES)));
    const value: unknown = document.toJS();
    if (value !== null && typeof value === "object" && "include" in value) {
      throw new Error("include works only for a mounted file: a remote config.yml has to be one document");
    }
    etag = response.headers.get("etag");
    return value;
  }

  function apply(document: unknown): { report: ImportReport; changes: number } {
    const file = { ...(document as Record<string, unknown>) };
    const ignored = FILE_ONLY_KEYS.filter((key) => key in file);
    for (const key of [...ignored, "include"]) delete file[key];
    if (ignored.length > 0 && !ignoredReported) {
      ignoredReported = true;
      logger.info("the configuration file sets keys this edition reads from its environment; they are ignored", { keys: ignored });
    }

    const previous = readRecord();
    const owned = new Set(previous?.services ?? []);
    const existing = new Set(listServices(db).map((service) => service.id));
    const before = auditDocument(db, logger);
    const report = savepoint(db, "reconcile_config", () => {
      const done = importConfigDocument(db, file, logger, { owned });
      // A channel is never deleted, so one the file dropped is switched off:
      // left on, it would keep sending what the file no longer asks for.
      for (const id of previous?.channels ?? []) {
        if (!done.channels.includes(id)) updateChannel(db, id, { enabled: false });
      }
      const record: ManagedRecord = {
        services: [...done.added, ...done.updated],
        channels: done.channels,
        settings: done.settings,
        routing: file["routing"] !== undefined,
        recipients: file["recipients"] !== undefined,
        appliedAt: new Date().toISOString(),
      };
      db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(MANAGED_KEY, JSON.stringify(record));
      return done;
    });

    const adopted = report.updated.filter((id) => existing.has(id) && !owned.has(id));
    if (adopted.length > 0) {
      logger.info("providers added in the dashboard are in the configuration file too: the file manages them now, history kept", { providers: adopted });
    }
    const changes = diffAuditDocuments(before, auditDocument(db, logger));
    try {
      recordChanges(db, changes, { at: new Date(), actor: "config file", method: "RECONCILE", route: label });
    } catch (error) {
      logger.warn("config audit: the reconcile could not be recorded", { error: messageOf(error) });
    }
    return { report, changes: changes.length };
  }

  async function run(trigger: ReconcileTrigger): Promise<{ changes: number }> {
    checkedAt = new Date().toISOString();
    try {
      const document = await read(trigger);
      const text = document === null ? applied : JSON.stringify(document);
      // Only when nobody asked: a request or a restored backup may be putting
      // back rows that no longer match a file that has not moved.
      if (text === applied && failure === null && (trigger === "interval" || trigger === "watch")) return { changes: 0 };
      if (document === null) return { changes: 0 };
      const { report, changes } = apply(document);
      applied = text;
      failure = null;
      logger.info("configuration file applied", { trigger, source: label, changes });
      if (changes > 0 && trigger !== "boot") options.onApplied?.(report, trigger);
      return { changes };
    } catch (error) {
      const problem = messageOf(error);
      // Forgotten, so the next timed read is a full one and not a 304.
      etag = null;
      if (problem !== failure) {
        logger.error("the configuration file was not applied: the previous configuration stays in force", { trigger, source: label, problem });
      }
      failure = problem;
      throw new Error(problem, { cause: error });
    }
  }

  const reconcile: ManagedConfig["reconcile"] = (trigger) => {
    if (!active) return Promise.reject(new Error("CONFIG_SOURCE is not set"));
    // One at a time: a save, the timer and a button press can coincide.
    const next = queue.then(() => run(trigger));
    queue = next.catch(() => undefined);
    return next;
  };

  const quietly = (trigger: ReconcileTrigger): void => {
    // Already logged by `run`.
    void reconcile(trigger).catch(() => undefined);
  };

  const refusal = (what: string): string => `${what} is managed by ${label}: change it there`;
  const owning = (): ManagedRecord | null => (active ? readRecord() : null);

  const guards: Pick<ManagedConfig, "refusesService" | "refusesChannel" | "refusesSettings" | "refuses"> = {
    refusesService(id, fields) {
      if (fields !== undefined && fields.every((field) => FREE_SERVICE_FIELDS.has(field))) return null;
      return owning()?.services.includes(id) === true ? refusal(`service ${id}`) : null;
    },
    refusesChannel: (id) => (owning()?.channels.includes(id) === true ? refusal(`channel ${id}`) : null),
    refusesSettings(keys) {
      const taken = keys.filter((key) => owning()?.settings.includes(key) === true);
      return taken.length === 0 ? null : refusal(taken.join(", "));
    },
    refuses(what) {
      const record = owning();
      if (record === null) return null;
      if (what === "everything") return refusal("this configuration");
      return record[what] ? refusal(what) : null;
    },
  };

  return {
    ...guards,
    following: active,
    refusesRevert({ kind, target, field }) {
      switch (kind) {
        case "service":
          return guards.refusesService(target, field === "*" ? undefined : [field]);
        case "channel":
          return guards.refusesChannel(target);
        case "setting":
          return guards.refusesSettings([SETTING_ALIASES[field] ?? field]);
        case "routing":
        case "recipients":
          return guards.refuses(kind);
        case "credential":
          return null;
      }
    },
    describe() {
      const record = owning();
      return record === null ? null : { source: label, checkedAt, error: failure, ...record };
    },
    reconcile(trigger) {
      return trigger !== "boot"
        ? reconcile(trigger)
        : reconcile(trigger).catch((error: unknown) => {
            if (readRecord() !== null) return { changes: 0 };
            throw new Error(`CONFIG_SOURCE: ${messageOf(error)}`, { cause: error });
          });
    },
    start() {
      if (!active || timer !== undefined) return;
      if (!remote) unwatch = watchConfigFile(source, () => quietly("watch"));
      // For a mounted file too: a Kubernetes ConfigMap is swapped by a symlink
      // the watcher does not see, and some mounts send no events at all.
      timer = setInterval(() => quietly("interval"), options.intervalMs ?? RECONCILE_INTERVAL_MS);
      timer.unref();
    },
    stop() {
      unwatch?.();
      clearInterval(timer);
      timer = undefined;
    },
  };
}

function parseSource(raw: string) {
  const lines = new LineCounter();
  const document = parseDocument(raw, { lineCounter: lines });
  const problem = document.errors[0];
  if (problem !== undefined) throw new Error(`not valid YAML: ${problem.message}`);
  const value: unknown = document.toJS();
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("not a config.yml: the file must be a mapping of its keys");
  }
  return { document, lines };
}

/** The address without credentials: a Git host's raw link may carry a token in its query. */
function withoutQuery(address: string): string {
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`;
  } catch {
    throw new Error("CONFIG_SOURCE is not a valid address");
  }
}
