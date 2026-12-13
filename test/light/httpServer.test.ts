import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../src/core/logger.ts";
import { readLightHttpPort } from "../../src/light/httpServer.ts";
import { buildLightRuntime, type LightRuntime } from "../../src/light/runtime.ts";

const silent = createLogger("error", () => {});

const listeningServers = (): number =>
  process.getActiveResourcesInfo().filter((kind) => kind === "TCPServerWrap").length;

async function runtime(httpPort: number | null | undefined, env: NodeJS.ProcessEnv = {}): Promise<LightRuntime> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-light-http-"));
  const configPath = join(dir, "config.yml");
  await writeFile(
    configPath,
    `pollIntervalMinutes: 2
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: http://127.0.0.1:9
  - name: Off
    id: off
    adapter: statuspage
    baseUrl: http://127.0.0.1:9
    enabled: false
`,
    "utf8",
  );
  return buildLightRuntime({
    configPath,
    dataPath: join(dir, "state.json"),
    env,
    logger: silent,
    watchConfig: false,
    httpPort,
  });
}

const url = (light: LightRuntime, path: string): string => `http://127.0.0.1:${light.http?.port}${path}`;

test("LIGHT_HTTP_PORT: unset or blank is off, a port number is read, anything else refuses", () => {
  assert.equal(readLightHttpPort({}), null);
  assert.equal(readLightHttpPort({ LIGHT_HTTP_PORT: "  " }), null);
  assert.equal(readLightHttpPort({ LIGHT_HTTP_PORT: "9090" }), 9090);
  for (const bad of ["0", "65536", "90a", "-1", "9090.5"]) {
    assert.throws(() => readLightHttpPort({ LIGHT_HTTP_PORT: bad }), /LIGHT_HTTP_PORT/, bad);
  }
});

test("without LIGHT_HTTP_PORT the Light edition opens no port at all", async () => {
  const before = listeningServers();
  const light = await runtime(undefined);
  try {
    assert.equal(light.http, null);
    assert.equal(listeningServers(), before);
  } finally {
    await light.close();
  }
});

test("a mistyped LIGHT_HTTP_PORT refuses the start", async () => {
  await assert.rejects(runtime(undefined, { LIGHT_HTTP_PORT: "nine" }), /LIGHT_HTTP_PORT/);
});

test("the port listens on loopback unless BIND_HOST says otherwise", async () => {
  const light = await runtime(0);
  try {
    assert.equal(light.http?.host, "127.0.0.1");
  } finally {
    await light.close();
  }
});

test("/health answers, and every route but the four is a 404", async () => {
  const light = await runtime(0);
  try {
    const health = await fetch(url(light, "/health"));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    for (const path of ["/", "/status", "/config", "/badge", "/metrics/x"]) {
      assert.equal((await fetch(url(light, path))).status, 404, path);
    }
    const write = await fetch(url(light, "/health"), { method: "POST" });
    assert.equal(write.status, 405);
    assert.equal(write.headers.get("allow"), "GET, HEAD");
  } finally {
    await light.close();
  }
});

test("/ready is ready before the first cycle, and not once every provider failed in one", async () => {
  const light = await runtime(0);
  try {
    const before = await fetch(url(light, "/ready"));
    assert.equal(before.status, 200);
    const body = (await before.json()) as { providers: number; lastCycleAt: string | null; staleAfterSeconds: number };
    // Only the enabled provider counts, and the window is three intervals.
    assert.equal(body.providers, 1);
    assert.equal(body.lastCycleAt, null);
    assert.equal(body.staleAfterSeconds, 2 * 60 * 3);

    // Port 9 refuses the connection, so the one provider fails.
    await light.scheduler.triggerNow();
    const after = await fetch(url(light, "/ready"));
    assert.equal(after.status, 503);
    assert.match(((await after.json()) as { reason: string }).reason, /every provider failed/);
  } finally {
    await light.close();
  }
});

test("/metrics is the Prometheus text the UI edition exports, without the 429 counter", async () => {
  const light = await runtime(0);
  try {
    await light.scheduler.triggerNow();
    const response = await fetch(url(light, "/metrics"));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/plain; version=0\.0\.4/);
    const text = await response.text();
    assert.match(text, /isitdown_provider_up\{provider="github",name="GitHub"\} 0/);
    assert.match(text, /isitdown_polls_total\{provider="github",outcome="failure"\} 1/);
    assert.match(text, /isitdown_last_cycle_timestamp_seconds \d+/);
    assert.doesNotMatch(text, /provider="off"/);
    assert.doesNotMatch(text, /isitdown_rate_limited_total/);
  } finally {
    await light.close();
  }
});

test("the badge reads the fleet or one provider; an unknown one is a grey 404 badge", async () => {
  const light = await runtime(0);
  try {
    const fleet = await fetch(url(light, "/badge.svg"));
    assert.equal(fleet.status, 200);
    assert.equal(fleet.headers.get("content-type"), "image/svg+xml");
    assert.equal(fleet.headers.get("cache-control"), "max-age=60, s-maxage=60");
    assert.match(await fleet.text(), /aria-label="status: unknown"/);

    const one = await fetch(url(light, "/badge/github.svg"));
    assert.equal(one.status, 200);
    assert.match(await one.text(), /aria-label="GitHub: unknown"/);

    const missing = await fetch(url(light, "/badge/nope.svg"));
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /aria-label="nope: unknown"/);

    const head = await fetch(url(light, "/badge.svg"), { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally {
    await light.close();
  }
});

test("close stops listening", async () => {
  const light = await runtime(0);
  const health = url(light, "/health");
  assert.equal((await fetch(health)).status, 200);
  await light.close();
  await assert.rejects(fetch(health), /fetch failed/);
});
