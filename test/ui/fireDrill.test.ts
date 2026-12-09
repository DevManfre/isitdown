import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { insertService, listServices, purgeService } from "../../src/ui/dbServices.ts";
import { createLogger } from "../../src/core/logger.ts";
import { t } from "../../src/core/i18n/index.ts";
import { startFakeProvider } from "../../tools/fake-provider.mjs";

const silent = createLogger("error", () => {});
const MARKER = t("en", "notification.drill");

interface Delivery {
  change: { kind: string; providerId: string; drill?: boolean; currentStatus: string };
  message: string;
}

async function receiver(): Promise<{ url: string; received: Delivery[]; close: () => Promise<void> }> {
  const received: Delivery[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Delivery);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface Harness {
  runtime: UiRuntime;
  dbPath: string;
  hook: Awaited<ReturnType<typeof receiver>>;
  request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
  /** Rows a drill must never touch: the reading, the samples, the incidents. */
  traces: () => unknown;
  closeProvider: () => Promise<void>;
  closeServer: () => Promise<void>;
  close: () => Promise<void>;
}

async function harness(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-drill-"));
  const dbPath = join(dir, "isitdown.db");
  const fake = await startFakeProvider({ port: 0 });
  const hook = await receiver();
  const runtime = await buildUiRuntime({ dbPath, env: {}, logger: silent });
  for (const service of listServices(runtime.db)) purgeService(runtime.db, service.id);
  insertService(runtime.db, {
    id: "fake",
    name: "Fake",
    adapter: "statuspage",
    baseUrl: fake.baseUrls.statuspage,
    enabled: true,
    components: [],
  });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const request: Harness["request"] = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
  };
  await request("PUT", "/config/channels/webhook/secrets", { fields: { url: hook.url } });
  await request("PATCH", "/config/channels/webhook", { enabled: true });
  // A first reading: the baseline a drill starts from, and what it must leave alone.
  await runtime.scheduler.triggerNow();
  const db = runtime.db;
  return {
    runtime,
    dbPath,
    hook,
    request,
    traces: () => ({
      state: db.prepare("SELECT * FROM provider_state").all(),
      samples: db.prepare("SELECT COUNT(*) AS n FROM status_samples").get(),
      incidents: db.prepare("SELECT COUNT(*) AS n FROM incidents").get(),
    }),
    closeProvider: () => fake.close(),
    closeServer: () => new Promise<void>((resolve) => server.close(() => resolve())),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
      await hook.close();
      await fake.close();
    },
  };
}

test("a drill goes down the real path marked, ends with its all-clear, and leaves no trace", async () => {
  const h = await harness();
  try {
    const before = h.traces();
    const started = await h.request("POST", "/drills", { providerId: "fake", minutes: 10 });
    assert.equal(started.status, 201);

    const opened = h.hook.received.filter((delivery) => delivery.change.kind === "incident_opened");
    assert.equal(opened.length, 1);
    assert.equal(opened[0]?.change.drill, true);
    assert.ok(opened[0]?.message.startsWith(MARKER), opened[0]?.message);
    assert.ok(h.hook.received.every((delivery) => delivery.change.drill === true));

    assert.equal((await h.request("POST", "/drills", { providerId: "fake" })).status, 409, "one drill at a time");
    assert.deepEqual(h.traces(), before, "starting it wrote no reading, sample or incident");

    // A real cycle in the middle of it: the provider reads as it really is
    // (operational), so nothing real is announced.
    const sentBefore = h.hook.received.length;
    await h.runtime.scheduler.triggerNow();
    assert.equal(h.hook.received.length, sentBefore);
    assert.equal((await h.runtime.store.getState("fake")).last?.overallStatus, "operational");
    const mid = h.traces();

    const ended = await h.request("POST", `/drills/${started.body.drill.id}/end`);
    assert.equal(ended.status, 200);
    assert.notEqual(ended.body.drill.endedAt, null);
    const resolved = h.hook.received.filter((delivery) => delivery.change.kind === "incident_resolved");
    assert.equal(resolved.length, 1);
    assert.ok(resolved[0]?.message.startsWith(MARKER));
    assert.deepEqual(h.traces(), mid, "ending it wrote nothing either");

    const current = await h.request("GET", "/drills/current");
    assert.equal(current.body.drill.id, started.body.drill.id);
    assert.deepEqual(current.body.reached, [{ channel: "webhook", sent: h.hook.received.length, failed: 0 }]);

    const log = await h.request("GET", "/notifications/log");
    assert.ok(log.body.page.items.every((item: { drill?: boolean }) => item.drill === true), "kept, and marked");
    assert.equal((await h.request("POST", `/drills/${started.body.drill.id}/end`)).status, 404, "ends once");
  } finally {
    await h.close();
  }
});

test("a drill whose time ran out during a restart sends its all-clear on the next boot", async () => {
  const h = await harness();
  const started = await h.request("POST", "/drills", { providerId: "fake", minutes: 1 });
  assert.equal(started.status, 201);
  // Time runs out while nobody is running.
  h.runtime.db.prepare("UPDATE fire_drills SET ends_at = ?").run("2000-01-01T00:00:00.000Z");
  h.runtime.drills.stop();
  await h.closeServer();
  const sentBefore = h.hook.received.length;
  await h.runtime.close();

  const again = await buildUiRuntime({ dbPath: h.dbPath, env: {}, logger: silent });
  try {
    const resolved = h.hook.received.slice(sentBefore).filter((delivery) => delivery.change.kind === "incident_resolved");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]?.change.drill, true);
    assert.notEqual(again.drills.current()?.drill.endedAt, null);
  } finally {
    await again.close();
    await h.hook.close();
    await h.closeProvider();
  }
});

test("escalation sees a running drill as trouble, and nothing else does", async () => {
  const h = await harness();
  try {
    assert.equal(h.runtime.drills.isRunning("fake"), false);
    await h.request("POST", "/drills", { providerId: "fake", minutes: 5 });
    assert.equal(h.runtime.drills.isRunning("fake"), true);
    assert.equal((await h.runtime.store.getState("fake")).last?.overallStatus, "operational");
  } finally {
    await h.close();
  }
});
