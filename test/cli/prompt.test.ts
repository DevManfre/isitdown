import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cacheDir, MAX_AGE_MS, printPrompt, renderPrompt, type PromptCache } from "../../src/cli/prompt/run.ts";
import { refreshCache } from "../../src/cli/prompt/refresh.ts";
import { createReadApi } from "../../src/cli/mcp/api.ts";

/** Roadmap 12.3: `isitdown prompt` answers from its cache at once, and refreshes it behind. */

const URL_ = "http://localhost:3000";
// Real time: the lock file's age is read from its mtime, which the real clock sets.
const NOW = Date.now();

function env(): NodeJS.ProcessEnv {
  return { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "isitdown-prompt-")), ISITDOWN_URL: URL_ };
}

function writeCache(e: NodeJS.ProcessEnv, cache: Partial<PromptCache>): void {
  const dir = cacheDir(e);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "prompt.json"), JSON.stringify({ url: URL_, fetchedAt: NOW, unreachable: false, troubled: [], ...cache }));
}

function prompt(e: NodeJS.ProcessEnv, argv: string[] = [], now = NOW) {
  let out = "";
  let refreshes = 0;
  const code = printPrompt(argv, e, { now, out: (text) => (out += text), refresh: () => void refreshes++ });
  return { code, out, refreshes };
}

const github = { name: "GitHub", status: "major_outage" };
const stripe = { name: "Stripe", status: "degraded" };
const slack = { name: "Slack", status: "partial_outage" };

test("the symbol: nothing when operational, ◐ and a count when degraded, ● and a name when down", () => {
  const base = { url: URL_, fetchedAt: NOW, unreachable: false };
  assert.equal(renderPrompt({ ...base, troubled: [] }, undefined), "");
  assert.equal(renderPrompt({ ...base, troubled: [stripe, slack] }, undefined), "◐ 2");
  assert.equal(renderPrompt({ ...base, troubled: [stripe, github] }, undefined), "● GitHub");
  assert.equal(renderPrompt({ ...base, troubled: [github, { name: "AWS", status: "major_outage" }] }, undefined), "● GitHub +1");
  assert.equal(renderPrompt({ ...base, troubled: [stripe] }, "[{symbol}{count} {name}]"), "[◐1 Stripe]");
  assert.equal(renderPrompt({ ...base, unreachable: true, troubled: [github] }, undefined), "");
});

test("a fresh cache answers without starting a refresh", () => {
  const e = env();
  writeCache(e, { troubled: [github] });
  assert.deepEqual(prompt(e, [], NOW + MAX_AGE_MS - 1), { code: 0, out: "● GitHub", refreshes: 0 });
});

test("a stale cache answers at once with what it has, and starts one refresh behind", () => {
  const e = env();
  writeCache(e, { fetchedAt: NOW - MAX_AGE_MS, troubled: [stripe] });
  assert.deepEqual(prompt(e), { code: 0, out: "◐ 1", refreshes: 1 });
  // A second prompt while that refresh runs does not start another one.
  assert.equal(prompt(e).refreshes, 0);
  // A refresh that died long ago no longer holds the lock.
  utimesSync(join(cacheDir(e), "prompt.lock"), new Date(NOW - 60_000), new Date(NOW - 60_000));
  assert.equal(prompt(e).refreshes, 1);
});

test("no cache, or one for another instance, prints nothing and refreshes", () => {
  const e = env();
  assert.deepEqual(prompt(e), { code: 0, out: "", refreshes: 1 });
  const other = env();
  writeCache(other, { url: "http://elsewhere:3000", troubled: [github] });
  assert.deepEqual(prompt(other), { code: 0, out: "", refreshes: 1 });
});

test("flags the fast path does not know are handed to the full command", () => {
  assert.equal(prompt(env(), ["--colour", "red"]).code, null);
  assert.equal(prompt(env(), ["--format"]).code, null);
});

async function fakeStatus(body: unknown): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) };
}

test("a refresh keeps the enabled providers in trouble, and releases the lock", async () => {
  const e = env();
  const fake = await fakeStatus({
    serverNow: "x",
    providers: [
      { id: "github", name: "GitHub", enabled: true, overallStatus: "major_outage", fetchedAt: null },
      { id: "stripe", name: "Stripe", enabled: true, overallStatus: "operational", fetchedAt: null },
      { id: "old", name: "Old", enabled: false, overallStatus: "major_outage", fetchedAt: null },
    ],
  });
  try {
    const dir = cacheDir(e);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "prompt.lock"), "1");
    await refreshCache(fake.url, createReadApi(fake.url, ""), dir, () => NOW);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "prompt.json"), "utf8")), {
      url: fake.url,
      fetchedAt: NOW,
      unreachable: false,
      troubled: [{ name: "GitHub", status: "major_outage" }],
    });
    assert.equal(existsSync(join(dir, "prompt.lock")), false);
  } finally {
    await fake.close();
  }
});

test("an unreachable instance is cached as such: the prompt prints nothing, and no error", async () => {
  const e = env();
  const fake = await fakeStatus({});
  await fake.close();
  const cache = await refreshCache(fake.url, createReadApi(fake.url, ""), cacheDir(e), () => NOW);
  assert.equal(cache.unreachable, true);
  assert.deepEqual(prompt({ ...e, ISITDOWN_URL: fake.url }), { code: 0, out: "", refreshes: 0 });
});

test("end to end through the real entrypoint: first prompt empty, the background refresh fills the cache, the next prompt shows it", async () => {
  const fake = await fakeStatus({
    serverNow: "x",
    providers: [{ id: "stripe", name: "Stripe", enabled: true, overallStatus: "degraded", fetchedAt: null }],
  });
  try {
    const e = { ...process.env, ...env(), ISITDOWN_URL: fake.url };
    const entry = join(import.meta.dirname, "../../src/cli/index.ts");
    const first = spawnSync(process.execPath, [entry, "prompt"], { env: e, encoding: "utf8" });
    assert.equal(first.status, 0);
    assert.equal(first.stdout + first.stderr, "");
    const deadline = Date.now() + 5_000;
    while (!existsSync(join(cacheDir(e), "prompt.json"))) {
      assert.ok(Date.now() < deadline, "the background refresh never wrote the cache");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const second = spawnSync(process.execPath, [entry, "prompt"], { env: e, encoding: "utf8" });
    assert.equal(second.stdout, "◐ 1");
  } finally {
    await fake.close();
  }
});
