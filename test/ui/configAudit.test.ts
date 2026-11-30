import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request, Response } from "express";
import { createLogger } from "../../src/core/logger.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import {
  actorOf,
  auditWrites,
  diffAuditDocuments,
  listAudit,
  readAuditEntry,
  recordChanges,
  revertEntry,
  type AuditChange,
  type AuditEntry,
} from "../../src/ui/configAudit.ts";

const silent = createLogger("error", () => {});

async function runtime() {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-audit-unit-"));
  return buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env: {}, logger: silent });
}

const context = (actor = "local") => ({ at: new Date("2026-11-01T10:00:00Z"), actor, method: "PATCH", route: "/config/x" });

/** Records one change and reads it back as the trail would show it. */
function recorded(db: Awaited<ReturnType<typeof runtime>>["db"], change: AuditChange): AuditEntry {
  recordChanges(db, [change], context());
  const [entry] = listAudit(db, { limit: 1 });
  assert.ok(entry);
  return entry;
}

test("the diff: services added, removed and edited field by field, settings, channels, routing and recipients", () => {
  const before = {
    services: [{ id: "a", name: "A", group: "x", extra: 1 }, { id: "gone", name: "Gone" }],
    pollIntervalMinutes: 5,
    notifications: { telegram: { enabled: true, chatIdEnv: "CHAT" }, old: { enabled: true } },
    routing: [],
    recipients: [{ id: "r" }],
  };
  const after = {
    services: [{ id: "a", name: "A", group: "y" }, { id: "new", name: "New" }],
    pollIntervalMinutes: 10,
    notifications: { telegram: { enabled: false, chatIdEnv: "CHAT" }, fresh: { enabled: true } },
    routing: [{ id: "rule" }],
    recipients: [{ id: "r" }],
  };
  const changes = diffAuditDocuments(before, after).map((c) => `${c.kind}:${c.target}:${c.field}`);
  assert.deepEqual(changes.sort(), [
    "channel:fresh:enabled",
    "channel:old:enabled",
    "channel:telegram:enabled",
    "routing:routing:rules",
    "service:a:extra",
    "service:a:group",
    "service:gone:*",
    "service:new:*",
    "setting:settings:pollIntervalMinutes",
  ]);
  const extra = diffAuditDocuments(before, after).find((c) => c.field === "extra");
  assert.deepEqual([extra?.before, extra?.after], [1, null]);
  assert.deepEqual(diffAuditDocuments({}, { recipients: [{ id: "r" }] }).map((c) => [c.kind, c.before, c.after]), [["recipients", [], [{ id: "r" }]]]);
  assert.deepEqual(diffAuditDocuments({}, {}), []);
  assert.deepEqual(diffAuditDocuments({ services: [{ id: "s", name: "S" }] }, { services: [] }).map((c) => c.field), ["*"]);
});

test("what the trail can restore: only values the dashboard can write back", async () => {
  const app = await runtime();
  try {
    const revertible = (change: AuditChange): boolean => recorded(app.db, change).revertible;
    assert.equal(revertible({ kind: "credential", target: "telegram", field: "*", before: null, after: "set" }), false);
    assert.equal(revertible({ kind: "service", target: "s", field: "*", before: null, after: { name: "S" } }), true);
    assert.equal(revertible({ kind: "service", target: "s", field: "name", before: "Old", after: "New" }), true);
    assert.equal(revertible({ kind: "service", target: "s", field: "name", before: null, after: "New" }), false);
    assert.equal(revertible({ kind: "service", target: "s", field: "owner", before: null, after: "me" }), true);
    assert.equal(revertible({ kind: "setting", target: "settings", field: "retentionDays", before: 30, after: 60 }), true);
    assert.equal(revertible({ kind: "setting", target: "settings", field: "delivery", before: { a: 1 }, after: null }), false);
    assert.equal(revertible({ kind: "channel", target: "t", field: "enabled", before: true, after: false }), true);
    assert.equal(revertible({ kind: "channel", target: "t", field: "enabled", before: "yes", after: false }), false);
    assert.equal(revertible({ kind: "channel", target: "t", field: "chatId", before: "${CHAT}", after: null }), true);
    assert.equal(revertible({ kind: "channel", target: "t", field: "chatId", before: null, after: "${CHAT}" }), true);
    assert.equal(revertible({ kind: "channel", target: "t", field: "chatId", before: 5, after: null }), false);
    assert.equal(revertible({ kind: "routing", target: "routing", field: "rules", before: [], after: [{}] }), true);
    assert.equal(revertible({ kind: "recipients", target: "recipients", field: "list", before: { not: "a list" }, after: [] }), false);
  } finally {
    await app.close();
  }
});

test("the trail filters by kind and target, newest first, and reads one entry or none", async () => {
  const app = await runtime();
  try {
    recordChanges(app.db, [{ kind: "setting", target: "settings", field: "retentionDays", before: 30, after: 60 }], { ...context(), at: new Date("2026-11-01T10:00:00Z") });
    recordChanges(app.db, [{ kind: "channel", target: "telegram", field: "enabled", before: true, after: false }], { ...context("alice"), at: new Date("2026-11-02T10:00:00Z") });
    assert.deepEqual(listAudit(app.db, { limit: 10 }).map((e) => e.kind), ["channel", "setting"]);
    assert.deepEqual(listAudit(app.db, { limit: 10, kind: "setting" }).map((e) => e.field), ["retentionDays"]);
    assert.deepEqual(listAudit(app.db, { limit: 10, target: "telegram" }).map((e) => e.actor), ["alice"]);
    assert.deepEqual(listAudit(app.db, { limit: 10, kind: "setting", target: "telegram" }), []);
    assert.equal(listAudit(app.db, { limit: 1 }).length, 1);
    const [first] = listAudit(app.db, { limit: 10 });
    assert.equal(readAuditEntry(app.db, first?.id as number)?.target, "telegram");
    assert.equal(readAuditEntry(app.db, 987654), undefined);
    // Nothing to record is not a write.
    recordChanges(app.db, [], context());
    assert.equal(listAudit(app.db, { limit: 10 }).length, 2);
  } finally {
    await app.close();
  }
});

test("restoring: what cannot be written back, and what points at something that is gone", async () => {
  const app = await runtime();
  try {
    const revert = (change: AuditChange) => () => revertEntry(app.db, recorded(app.db, change));
    assert.throws(revert({ kind: "credential", target: "t", field: "*", before: null, after: "set" }), /cannot be restored/);
    assert.throws(revert({ kind: "service", target: "never-existed", field: "*", before: null, after: { name: "x" } }), /already gone/);
    assert.throws(revert({ kind: "service", target: "never-existed", field: "*", before: { name: "x" }, after: null }), /removed for good/);
    assert.throws(revert({ kind: "service", target: "never-existed", field: "name", before: "Old", after: "New" }), /no longer exists/);
    assert.throws(revert({ kind: "channel", target: "nowhere", field: "enabled", before: true, after: false }), /channel nowhere no longer exists/);
    assert.throws(revert({ kind: "channel", target: "telegram", field: "chatId", before: "plain text", after: null }), /not an environment reference/);
    assert.throws(revert({ kind: "channel", target: "nowhere", field: "chatId", before: "${CHAT}", after: null }), /channel nowhere no longer exists/);
    assert.throws(revert({ kind: "channel", target: "nowhere", field: "chatId", before: null, after: "${CHAT}" }), /channel nowhere no longer exists/);
  } finally {
    await app.close();
  }
});

test("restoring routing rules and recipients writes the old list back, and a refused list leaves the current one", async () => {
  const app = await runtime();
  try {
    revertEntry(app.db, recorded(app.db, { kind: "routing", target: "routing", field: "rules", before: [], after: [] }));
    revertEntry(app.db, recorded(app.db, { kind: "recipients", target: "recipients", field: "list", before: [], after: [] }));
    assert.throws(() => revertEntry(app.db, recorded(app.db, { kind: "recipients", target: "recipients", field: "list", before: [{ id: "r", channels: ["no-such-channel"] }], after: [] })));
  } finally {
    await app.close();
  }
});

test("the middleware records the actor, skips reads and unaudited routes, and keeps a credential's value out", async () => {
  const app = await runtime();
  try {
    const middleware = auditWrites({ db: app.db, logger: silent });
    const run = (method: string, baseUrl: string, path: string, status = 200, body?: unknown, locals: Record<string, unknown> = {}): { nexted: number } => {
      const res = Object.assign(new EventEmitter(), { statusCode: status, locals }) as unknown as Response;
      const req = { method, baseUrl, path, body } as unknown as Request;
      let nexted = 0;
      middleware(req, res, () => {
        nexted += 1;
      });
      res.emit("finish");
      return { nexted };
    };
    const count = () => listAudit(app.db, { limit: 100 }).length;
    const started = count();
    assert.equal(run("GET", "/config", "/settings").nexted, 1);
    assert.equal(run("HEAD", "/config", "/settings").nexted, 1);
    assert.equal(run("OPTIONS", "/config", "/settings").nexted, 1);
    assert.equal(run("POST", "/config", "/restore").nexted, 1);
    assert.equal(run("PUT", "/config", "/snapshots/3").nexted, 1);
    assert.equal(run("PUT", "/config", "/ai/key", 500).nexted, 1);
    assert.equal(count(), started, "reads, unaudited routes and failed writes leave nothing");

    run("PUT", "/config", "/ai/key", 204, { key: "sk-secret" }, { identity: "alice@example.com" });
    run("DELETE", "/config", "/ai/cli-token", 204);
    run("POST", "/config", "/tokens", 201, { name: "ci" });
    run("POST", "/config", "/tokens", 201, { name: 5 });
    run("DELETE", "/config", "/tokens/7", 204);
    run("PUT", "/config", "/channels/telegram/secrets", 204, { fields: { botToken: "123:ABC" } });
    run("DELETE", "/config", "/channels/telegram/secrets/botToken", 204);
    const trail = listAudit(app.db, { limit: 100, kind: "credential" }).map((e) => [e.target, e.field, e.after, e.actor]);
    assert.deepEqual(trail.reverse(), [
      ["ai", "key", "set", "alice@example.com"],
      ["ai", "cli-token", "cleared", "local"],
      ["api-token", "ci", "set", "local"],
      ["api-token", "", "set", "local"],
      ["api-token", "7", "cleared", "local"],
      ["telegram", "*", "set", "local"],
      ["telegram", "botToken", "cleared", "local"],
    ]);
    assert.ok(!JSON.stringify(listAudit(app.db, { limit: 100 })).includes("sk-secret"));
    assert.equal(actorOf({ locals: {} } as unknown as Response), "local");
    assert.equal(actorOf({ locals: { identity: 4 } } as unknown as Response), "local");
  } finally {
    await app.close();
  }
});
