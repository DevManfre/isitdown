import { test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLogger } from "../../src/core/logger.ts";
import { refuseHttp } from "../../src/core/proxy.ts";
import { openDatabase } from "../../src/ui/db/open.ts";
import { migrate } from "../../src/ui/db/migrate.ts";
import { refusedInDemo } from "../../src/ui/demoMode.ts";
import { useDemoSeed } from "../../src/ui/demoSeed.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";

const silent = createLogger("error", () => {});

const cases: [string, string, boolean][] = [
  ["GET", "/status", false],
  ["HEAD", "/", false],
  ["POST", "/config/services", true],
  ["PUT", "/config/channels/slack/secrets", true],
  ["DELETE", "/config/services/github", true],
  ["POST", "/a-route-added-tomorrow", true],
  ["GET", "/heartbeat/job", true],
  ["GET", "/Heartbeat/job", true],
  ["POST", "/push/job", true],
  ["PATCH", "/api/preferences", false],
  ["POST", "/api/preferences", true],
];
for (const [method, path, refused] of cases) {
  test(`the demo ${refused ? "refuses" : "answers"} ${method} ${path}`, () => {
    assert.equal(refusedInDemo(method, path), refused);
  });
}

test("a public demo: seeded, says so, refuses writes and keeps no visitor's preferences", async () => {
  const runtime = await buildUiRuntime({ dbPath: ":memory:", env: { DEMO_MODE: "true" }, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const patch = (body: unknown) =>
    fetch(`${url}/api/preferences`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const status = (await (await fetch(`${url}/status`)).json()) as { demo: boolean; providers: unknown[] };
    assert.equal(status.demo, true);
    assert.equal(status.providers.length, 12);

    const refused = await fetch(`${url}/config/services/github`, { method: "DELETE" });
    assert.equal(refused.status, 403);
    assert.match(((await refused.json()) as { error: { message: string } }).error.message, /read-only demo/);

    const mine = await patch({ uiLocale: "it" });
    assert.equal(mine.status, 200);
    assert.equal(((await mine.json()) as { uiLocale: string }).uiLocale, "it", "the visitor sees their choice");
    const next = (await (await fetch(`${url}/api/preferences`)).json()) as { uiLocale: string };
    assert.notEqual(next.uiLocale, "it", "the next visitor does not");

    assert.equal((await patch({ instanceName: "mine now" })).status, 403, "the instance's own name is not personal");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
  }
});

test("DEMO_MODE refuses to start beside DEMO_SEED_LIVE", () => {
  const db = openDatabase(":memory:");
  migrate(db);
  assert.throws(() => useDemoSeed(db, { DEMO_MODE: "true", DEMO_SEED_LIVE: "true" }, silent), /no outgoing request/);
});

test("refuseHttp fails every fetch without connecting, until it is put back", async () => {
  const { createServer } = await import("node:http");
  let reached = 0;
  const server = createServer((_req, res) => {
    reached += 1;
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const restore = refuseHttp();
  try {
    await assert.rejects(fetch(url));
    assert.equal(reached, 0);
  } finally {
    restore();
  }
  assert.equal(await (await fetch(url)).text(), "ok");
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
