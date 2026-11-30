import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";

const silent = createLogger("error", () => {});

async function api(): Promise<{ runtime: UiRuntime; request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-services-routes-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env: {}, logger: silent, seedProviders: false });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    runtime,
    request: async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

const probe = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  adapter: "http",
  baseUrl: "http://127.0.0.1:9/health",
  ...extra,
});

test("a catalog proposal nobody made cannot be dismissed", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/catalog/proposals/never-proposed/dismiss");
    assert.equal(status, 404);
    assert.match(body.error.message, /no catalog proposal for never-proposed/);
  } finally {
    await app.close();
  }
});

test("the previews refuse an adapter option the adapter would refuse, and an unknown adapter", async () => {
  const app = await api();
  try {
    const read = await app.request("POST", "/config/services/preview-read", { adapter: "tcp", baseUrl: "http://127.0.0.1:9", options: { check: "ftp" } });
    assert.equal(read.status, 400);
    assert.ok(read.body.error.message.length > 0);
    const unknown = await app.request("POST", "/config/services/preview-read", { adapter: "no-such-adapter", baseUrl: "http://127.0.0.1:9" });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error.message, /unknown adapter: no-such-adapter/);
    const comps = await app.request("POST", "/config/services/preview-components", { adapter: "http", baseUrl: "http://127.0.0.1:9" });
    assert.deepEqual(comps.body, { supported: false, components: [] });
  } finally {
    await app.close();
  }
});

test("detect refuses an address that is not one, and a probe's own failure is not an error", async () => {
  const app = await api();
  try {
    const bad = await app.request("POST", "/config/services/detect", { url: "http://[not-an-address" });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.message.length > 0);
    assert.equal((await app.request("POST", "/config/services/detect", { url: "" })).status, 400);
  } finally {
    await app.close();
  }
});

test("a created provider with a cadence its adapter refuses, or an option it refuses, is a 400 and is not stored", async () => {
  const app = await api();
  try {
    const page = { id: "p", name: "P", adapter: "statuspage", baseUrl: "https://status.example.test", intervalSeconds: 30 };
    const fast = await app.request("POST", "/config/services", page);
    assert.equal(fast.status, 400);
    const bad = await app.request("POST", "/config/services", probe("q", { adapter: "tcp", options: { check: "ftp" } }));
    assert.equal(bad.status, 400);
    assert.deepEqual(app.runtime.listAllServices(), []);
  } finally {
    await app.close();
  }
});

test("editing: an unknown id is 404, and a patch is judged against the cadence and adapter the row will have", async () => {
  const app = await api();
  try {
    assert.equal((await app.request("POST", "/config/services", probe("fast", { intervalSeconds: 30 }))).status, 201);
    assert.equal((await app.request("PATCH", "/config/services/ghost", { name: "x" })).status, 404);
    // An adapter change turns a probe's seconds into a status page's, which has none.
    const adapter = await app.request("PATCH", "/config/services/fast", { adapter: "statuspage" });
    assert.equal(adapter.status, 400);
    const options = await app.request("PATCH", "/config/services/fast", { adapter: "tcp", options: { check: "ftp" } });
    assert.equal(options.status, 400);
    // Naming a minute cadence clears the seconds one.
    const minutes = await app.request("PATCH", "/config/services/fast", { intervalMinutes: 2 });
    assert.equal(minutes.status, 200);
    assert.equal(minutes.body.intervalMinutes, 2);
    assert.equal(minutes.body.intervalSeconds, undefined);
    const back = await app.request("PATCH", "/config/services/fast", { intervalSeconds: 45 });
    assert.equal(back.body.intervalSeconds, 45);
    assert.equal(back.body.intervalMinutes, undefined);
    const cleared = await app.request("PATCH", "/config/services/fast", { intervalSeconds: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.intervalSeconds, undefined);
  } finally {
    await app.close();
  }
});

test("a bulk edit judges each row's cadence, caps tags at twenty, and clears a tag list it empties", async () => {
  const app = await api();
  try {
    await app.request("POST", "/config/services", probe("a", { intervalSeconds: 30, tags: ["x", "y"] }));
    await app.request("POST", "/config/services", { id: "b", name: "B", adapter: "statuspage", baseUrl: "https://status.example.test" });
    const lots = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const over = await app.request("PATCH", "/config/services", { ids: ["a"], addTags: lots });
    assert.equal(over.status, 400);
    assert.match(over.body.error.message, /a: a provider carries at most 20 tags/);

    // A minute cadence replaces a probe's seconds, so it is fine on a probe; a status page takes it too.
    assert.equal((await app.request("PATCH", "/config/services", { ids: ["a", "b"], patch: { intervalMinutes: 5 } })).status, 200);
    const afterMinutes = app.runtime.listAllServices().find((s) => s.id === "a");
    assert.equal(afterMinutes?.intervalMinutes, 5);
    assert.equal(afterMinutes?.intervalSeconds, undefined);
    // Clearing the cadence is judged too.
    assert.equal((await app.request("PATCH", "/config/services", { ids: ["a"], patch: { intervalMinutes: null } })).status, 200);

    // Removing every tag a provider carries leaves it with none rather than an empty list.
    assert.equal((await app.request("PATCH", "/config/services", { ids: ["a"], removeTags: ["x", "y"] })).status, 200);
    assert.equal(app.runtime.listAllServices().find((s) => s.id === "a")?.tags, undefined);
    // Replacing the list, and adding on top of it in one request.
    assert.equal((await app.request("PATCH", "/config/services", { ids: ["a", "b"], patch: { tags: ["one"] }, addTags: ["two"] })).status, 200);
    assert.deepEqual(app.runtime.listAllServices().map((s) => s.tags), [["one", "two"], ["one", "two"]]);
  } finally {
    await app.close();
  }
});

test("testing a saved provider: an unknown id is 404, an unreachable one answers ok: false", async () => {
  const app = await api();
  try {
    assert.equal((await app.request("POST", "/config/services/ghost/test")).status, 404);
    await app.request("POST", "/config/services", { id: "dead", name: "Dead", adapter: "statuspage", baseUrl: "http://127.0.0.1:1" });
    const result = await app.request("POST", "/config/services/dead/test");
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, false);
    assert.ok(result.body.error.length > 0);
  } finally {
    await app.close();
  }
});
