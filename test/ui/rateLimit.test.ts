import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Request, Response } from "express";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import {
  classify,
  createRateLimiter,
  DEFAULT_RATE_LIMITS,
  rateLimit,
  readRateLimits,
} from "../../src/ui/rateLimit.ts";
import { readProxyTrust } from "../../src/ui/trustedProxy.ts";

const silent = createLogger("error", () => {});

test("reads are never limited; push, outbound and other writes each have their bucket", () => {
  assert.equal(classify("GET", "/status"), undefined);
  assert.equal(classify("HEAD", "/history"), undefined);
  assert.equal(classify("GET", "/heartbeat/nightly"), "push", "a heartbeat GET asks for a provider read");
  assert.equal(classify("POST", "/push/github"), "push");
  assert.equal(classify("POST", "/poll"), "outbound");
  assert.equal(classify("POST", "/config/channels/telegram/test"), "outbound");
  assert.equal(classify("POST", "/debug/adapters/github/probe"), "outbound");
  assert.equal(classify("POST", "/config/services/detect"), "outbound");
  assert.equal(classify("POST", "/incidents/github/abc/summary"), "outbound");
  assert.equal(classify("PATCH", "/config/settings"), "write");
  assert.equal(classify("DELETE", "/config/services/github"), "write");
});

test("RATE_LIMITS overrides a bucket, keeps the others, reports what it cannot read", () => {
  const { limits, unusable } = readRateLimits({ RATE_LIMITS: "write=30, outbound=2 nope=4 push=-1 push" });
  assert.deepEqual(limits, { ...DEFAULT_RATE_LIMITS, write: 30, outbound: 2 });
  assert.deepEqual(unusable, ["nope=4", "push=-1", "push"]);
  assert.deepEqual(readRateLimits({}).limits, DEFAULT_RATE_LIMITS);
  assert.equal(readRateLimits({ RATE_LIMITS: "off" }).limits, null);
});

test("under the limit passes, over it waits, and the bucket refills with time", () => {
  let now = 0;
  const limiter = createRateLimiter({ ...DEFAULT_RATE_LIMITS, outbound: 2 }, () => now);
  assert.equal(limiter.take("outbound", "10.0.0.1"), 0);
  assert.equal(limiter.take("outbound", "10.0.0.1"), 0);
  assert.equal(limiter.take("outbound", "10.0.0.1"), 30, "2 a minute: the next token is 30 s away");
  assert.equal(limiter.take("outbound", "10.0.0.2"), 0, "another client has its own bucket");
  assert.equal(limiter.take("write", "10.0.0.1"), 0, "and another kind too");

  now = 29_000;
  assert.equal(limiter.take("outbound", "10.0.0.1"), 1);
  now = 30_000;
  assert.equal(limiter.take("outbound", "10.0.0.1"), 0);

  now = 10 * 60_000;
  assert.equal(limiter.take("outbound", "10.0.0.1"), 0);
  assert.equal(limiter.take("outbound", "10.0.0.1"), 0);
  assert.notEqual(limiter.take("outbound", "10.0.0.1"), 0, "a long pause refills to the burst, never beyond");
});

test("X-Forwarded-For picks the bucket only behind a trusted proxy", () => {
  const limiter = createRateLimiter({ ...DEFAULT_RATE_LIMITS, write: 1 }, () => 0);
  const refusedBy = (env: Record<string, string>) => {
    const middleware = rateLimit(limiter, readProxyTrust(env).trust, () => {});
    return (peer: string, forwarded: string): number => {
      let status = 200;
      const req = {
        method: "POST",
        path: "/annotations",
        socket: { remoteAddress: peer },
        headers: { "x-forwarded-for": forwarded },
      } as unknown as Request;
      const res = {
        setHeader: () => res,
        status: (code: number) => {
          status = code;
          return res;
        },
        json: () => res,
      } as unknown as Response;
      middleware(req, res, () => {});
      return status;
    };
  };

  const direct = refusedBy({});
  assert.equal(direct("192.0.2.1", "198.51.100.1"), 200);
  assert.equal(direct("192.0.2.1", "198.51.100.2"), 429, "a forged header does not buy a fresh bucket");

  const proxied = refusedBy({ TRUSTED_PROXY: "10.0.0.5" });
  assert.equal(proxied("10.0.0.5", "203.0.113.1"), 200);
  assert.equal(proxied("10.0.0.5", "203.0.113.2"), 200, "behind the proxy, each client is its own");
  assert.equal(proxied("10.0.0.5", "203.0.113.1"), 429);
});

async function serve(env: Record<string, string>): Promise<{
  runtime: UiRuntime;
  url: string;
  close: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-ratelimit-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    runtime,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

test("over the limit the server answers 429 with Retry-After, and /metrics counts it", async () => {
  const api = await serve({ RATE_LIMITS: "push=2" });
  try {
    const push = () => fetch(`${api.url}/push/nope?token=x`, { method: "POST" });
    assert.notEqual((await push()).status, 429);
    assert.notEqual((await push()).status, 429);
    const refused = await push();
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "30");

    assert.notEqual((await fetch(`${api.url}/status`)).status, 429, "reads are not limited");

    const metrics = await (await fetch(`${api.url}/metrics`)).text();
    assert.match(metrics, /isitdown_rate_limited_total\{kind="push"\} 1/);
    assert.match(metrics, /isitdown_rate_limited_total\{kind="write"\} 0/);
  } finally {
    await api.close();
  }
});

test("RATE_LIMITS=off turns the limiter off", async () => {
  const api = await serve({ RATE_LIMITS: "off" });
  try {
    for (let i = 0; i < DEFAULT_RATE_LIMITS.outbound + 2; i += 1) {
      const response = await fetch(`${api.url}/config/channels/none/test`, { method: "POST" });
      assert.notEqual(response.status, 429);
    }
  } finally {
    await api.close();
  }
});
