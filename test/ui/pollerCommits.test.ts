import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { createPoller } from "../../src/core/poller.ts";
import { createLogger } from "../../src/core/logger.ts";
import { CATCH_ALL_RULE } from "../../src/core/routing.ts";
import { openDatabase } from "../../src/ui/db/open.ts";
import { migrate } from "../../src/ui/db/migrate.ts";
import { createSqliteStateStore } from "../../src/ui/sqliteStateStore.ts";
import { manualClock } from "../helpers/manualClock.ts";
import type { Adapter } from "../../src/core/adapter.interface.ts";
import type { RuntimeConfig, ServiceDefinition } from "../../src/core/configSource.interface.ts";
import type { OverallStatus } from "../../src/core/types.ts";

/**
 * ALE-242: with `synchronous = FULL` every commit is an fsync the event loop
 * waits through, so what a cycle costs is how many commits it makes. Counted
 * here off the connection itself: an explicit `COMMIT` or outermost `RELEASE`,
 * and every write that ran outside a transaction — SQLite's autocommit.
 */
function countingCommits(db: DatabaseSync): { db: DatabaseSync; commits: () => number } {
  let commits = 0;
  const isWrite = (sql: string): boolean => !/^\s*(SELECT|PRAGMA|WITH\b[\s\S]*\bSELECT)\b/i.test(sql);
  const wrapped = new Proxy(db, {
    get(target, key) {
      if (key === "exec") {
        return (sql: string) => {
          const result = target.exec(sql);
          if (/^\s*(COMMIT|END|RELEASE)\b/i.test(sql) && !target.isTransaction) commits += 1;
          return result;
        };
      }
      if (key === "prepare") {
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!isWrite(sql)) return statement;
          return new Proxy(statement, {
            get(inner: StatementSync, name) {
              const value = Reflect.get(inner, name, inner) as unknown;
              if (name !== "run" || typeof value !== "function") {
                return typeof value === "function" ? value.bind(inner) : value;
              }
              return (...args: unknown[]) => {
                if (!target.isTransaction) commits += 1;
                return (value as (...a: unknown[]) => unknown).apply(inner, args);
              };
            },
          });
        };
      }
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: wrapped, commits: () => commits };
}

const PROVIDERS = ["p1", "p2", "p3", "p4", "p5", "p6"];

const service = (id: string): ServiceDefinition => ({
  id,
  name: id,
  adapter: "fixed",
  baseUrl: `https://${id}.example`,
  enabled: true,
  components: [],
});

const config: RuntimeConfig = {
  polling: {
    intervalMinutes: 3,
    requestTimeoutSeconds: 1,
    maxRetries: 1,
    failureThreshold: 1,
    adaptivePolling: false,
    adaptiveIntervalMinutes: 1,
    confirmSamples: 1,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  },
  locale: "en",
  services: PROVIDERS.map(service),
  channels: [],
  rules: [CATCH_ALL_RULE],
};

async function harness(readings: Map<string, OverallStatus | "fail">) {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-poller-commits-"));
  const raw = openDatabase(join(dir, "isitdown.db"));
  migrate(raw);
  const insert = raw.prepare(
    "INSERT INTO services (id, name, adapter, base_url, options, enabled, created_at) VALUES (?, ?, 'statuspage', ?, NULL, 1, ?)",
  );
  for (const id of PROVIDERS) insert.run(id, id, `https://${id}.example`, "2026-09-01T00:00:00.000Z");

  const clock = manualClock();
  const counted = countingCommits(raw);
  const store = createSqliteStateStore(counted.db, { now: () => new Date(clock.now()) });
  const fixed: Adapter = {
    id: "fixed",
    async fetchStatus(ref) {
      const reading = readings.get(ref.id) ?? "operational";
      if (reading === "fail") throw new Error("page unreachable");
      return {
        provider: ref.id,
        overallStatus: reading,
        activeIncidents: [],
        components: [],
        maintenances: [],
        fetchedAt: new Date(clock.now()).toISOString(),
      };
    },
  };
  const poller = createPoller({
    getAdapter: () => fixed,
    store,
    logger: createLogger("error", () => {}),
    clock,
    acks: store,
  });
  return { raw, store, poller, commits: counted.commits };
}

test("a poll cycle commits once, however many providers it writes", async () => {
  const readings = new Map<string, OverallStatus | "fail">([["p2", "major_outage"], ["p5", "fail"]]);
  const { store, poller, commits } = await harness(readings);
  try {
    const before = commits();
    const cycle = await poller.runCycle(config, { ignoreSchedule: true });
    assert.equal(cycle.results.length, PROVIDERS.length);
    assert.equal(commits() - before, 1);
  } finally {
    await store.close();
  }
});

test("everything a cycle wrote is there after it, failures included", async () => {
  const readings = new Map<string, OverallStatus | "fail">([["p2", "major_outage"], ["p5", "fail"]]);
  const { raw, store, poller } = await harness(readings);
  try {
    await poller.runCycle(config, { ignoreSchedule: true });
    const p2 = await store.getState("p2");
    assert.equal(p2.last?.overallStatus, "major_outage");
    assert.equal(p2.notifyBaseline?.overallStatus, "major_outage");
    const p5 = await store.getState("p5");
    assert.equal(p5.failureCount, 1);
    assert.equal(p5.degradedNotified, true);
    const [samples] = raw.prepare("SELECT COUNT(*) AS n FROM status_samples").all() as { n: number }[];
    assert.equal(samples?.n, PROVIDERS.length - 1);
    assert.equal(raw.isTransaction, false, "the cycle leaves no transaction open");
  } finally {
    await store.close();
  }
});

test("a cycle whose commit fails announces nothing, and the next cycle finds the same news", async () => {
  const readings = new Map<string, OverallStatus | "fail">();
  const { store, poller } = await harness(readings);
  // A first reading only sets the baseline; the outage is news on the second.
  await poller.runCycle(config, { ignoreSchedule: true });
  readings.set("p2", "major_outage");
  const original = store.transaction.bind(store);
  let failCommit = true;
  let depth = 0;
  // The cycle's unit fails at its very end, as a commit would: everything in it
  // is rolled back.
  store.transaction = async (work) => {
    depth += 1;
    const outermost = depth === 1;
    try {
      return await original(async () => {
        const result = await work();
        if (outermost && failCommit) throw new Error("disk I/O error");
        return result;
      });
    } finally {
      depth -= 1;
    }
  };
  try {
    const lost = await poller.runCycle(config, { ignoreSchedule: true });
    assert.deepEqual(lost.changes, []);
    assert.ok(lost.results.every((result) => !result.ok && result.error === "disk I/O error"));

    failCommit = false;
    const next = await poller.runCycle(config, { ignoreSchedule: true });
    assert.ok(next.changes.some((change) => change.providerId === "p2"), "the outage is announced on the cycle that records it");
  } finally {
    await store.close();
  }
});

test("a write that throws costs its own provider, and the rest of the cycle still lands", async () => {
  const { store, poller } = await harness(new Map());
  const original = store.saveNotifyState.bind(store);
  store.saveNotifyState = async (id, baseline, pending) => {
    if (id === "p3") throw new Error("disk on fire");
    return original(id, baseline, pending);
  };
  try {
    const cycle = await poller.runCycle(config, { ignoreSchedule: true });
    const byId = new Map(cycle.results.map((result) => [result.providerId, result]));
    assert.equal(byId.get("p3")?.ok, false);
    assert.equal(byId.get("p3")?.error, "disk on fire");
    assert.equal((await store.getState("p4")).notifyBaseline?.overallStatus, "operational");
  } finally {
    await store.close();
  }
});
