import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ArgsError } from "../../src/cli/watch/args.ts";
import { createReadApi } from "../../src/cli/mcp/api.ts";
import { parseDoctorArgs } from "../../src/cli/doctor/args.ts";
import { EXIT, formatBytes, LOW_DISK_BYTES, runDoctor } from "../../src/cli/doctor/run.ts";

/**
 * Roadmap 12.5: `isitdown doctor` against a fake UI edition answering
 * `/config/doctor` and `/config/health` the way `config.health.routes.ts`
 * does, through the real HTTP client.
 */
const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const HEALTHY = {
  version: "2.59.0",
  update: { status: "current", latestVersion: null },
  lastCycleAt: minutesAgo(2),
  intervalMinutes: 5,
  channels: [{ id: "telegram", lastOkAt: minutesAgo(3 * 1440) }],
  deadLetters: 0,
  storage: { dbBytes: 12 * 1024 * 1024, freeBytes: 20 * 1024 ** 3, quickCheck: "ok" },
  heartbeat: true,
  backup: { lastOkAt: minutesAgo(600), lastError: null },
};
const HEALTH_OK = {
  abandoned: [],
  checks: ["channels", "channel-test", "backup", "retention", "version", "token"].map((id) => ({ id, state: "ok", fix: "/settings" })),
};

function fakeInstance(doctor: unknown, health: unknown, status = 200): Promise<{ url: string; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const server: Server = createServer((req, res) => {
      const body = req.url === "/config/doctor" ? doctor : req.url === "/config/health" ? health : undefined;
      if (body === undefined || req.method !== "GET") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

async function run(doctor: unknown, health: unknown = HEALTH_OK, status = 200): Promise<{ code: number; out: string }> {
  const fake = await fakeInstance(doctor, health, status);
  try {
    let out = "";
    const code = await runDoctor({ url: fake.url, token: "" }, { api: createReadApi(fake.url, ""), out: (text) => (out += text), now: () => NOW });
    return { code, out };
  } finally {
    await fake.close();
  }
}

test("a healthy instance: every line ✓, exit 0", async () => {
  const { code, out } = await run(HEALTHY);
  assert.equal(code, EXIT.HEALTHY);
  assert.doesNotMatch(out, /✗|·/);
  const lines = out.trimEnd().split("\n");
  assert.equal(lines.length, 10);
  assert.match(lines[0] ?? "", /^✓ instance at http:\/\/127\.0\.0\.1:\d+ answers, version 2\.59\.0$/);
  assert.match(out, /✓ last poll cycle finished 2 min ago\n/);
  assert.match(out, /✓ telegram: last message delivered 3 days ago\n/);
  assert.match(out, /✓ 20\.0 GiB free on the data volume, database 12\.0 MiB\n/);
  assert.match(out, /✓ last backup 10 h ago\n/);
  assert.match(out, /✓ installation checklist: 6\/6 ok\n/);
});

test("an instance with every problem: each one ✗ with its advice, exit 1", async () => {
  const { code, out } = await run(
    {
      ...HEALTHY,
      update: { status: "available", latestVersion: "2.60.0" },
      lastCycleAt: minutesAgo(16),
      channels: [],
      deadLetters: 4,
      storage: { dbBytes: 1024, freeBytes: LOW_DISK_BYTES - 1, quickCheck: "row 3 missing from index x" },
      heartbeat: false,
      backup: { lastOkAt: null, lastError: "EACCES: permission denied" },
    },
    {
      abandoned: [{ id: "old", name: "Old Provider", reason: "disabled", since: minutesAgo(60 * 24 * 40) }],
      checks: [
        { id: "backup", state: "warn", fix: "/settings/data" },
        { id: "version", state: "ok", fix: "/settings/data" },
      ],
    },
  );
  assert.equal(code, EXIT.PROBLEMS);
  for (const expected of [
    "✗ version 2.60.0 is available",
    "✗ last poll cycle finished 16 min ago, with an interval of 5 min",
    "✗ no notification channel is enabled",
    "✗ 4 messages lost in the last 24 hours after every retry",
    "✗ only 256.0 MiB free on the data volume",
    "✗ database integrity check failed: row 3 missing from index x",
    "✗ no outbound heartbeat",
    "✗ last backup failed: EACCES: permission denied",
    "✗ installation checklist: 1/2 ok\n    → needs attention: backup, abandoned provider Old Provider",
  ]) {
    assert.ok(out.includes(expected), `missing: ${expected}\n${out}`);
  }
  // Every ✗ says what to do.
  assert.equal(out.match(/^✗/gm)?.length, out.match(/^ {4}→ /gm)?.length);
});

test("a fresh install: unproven channels and update check are ·, never ✗", async () => {
  const { out } = await run({
    ...HEALTHY,
    update: { status: "unknown", latestVersion: null },
    channels: [{ id: "ntfy", lastOkAt: null }],
    storage: { ...HEALTHY.storage, freeBytes: null },
  });
  assert.match(out, /^· update check is off or has not answered$/m);
  assert.match(out, /^· ntfy: has never delivered a message$/m);
  assert.match(out, /^· in-memory database/m);
});

test("no cycle yet and a stale backup are both ✗", async () => {
  const { code, out } = await run({ ...HEALTHY, lastCycleAt: null, backup: { lastOkAt: minutesAgo(31 * 1440), lastError: null } });
  assert.equal(code, EXIT.PROBLEMS);
  assert.match(out, /^✗ no poll cycle has finished yet$/m);
  assert.match(out, /^✗ last backup 31 days ago$/m);
});

test("an instance that cannot be read is the first ✗, exit 1", async () => {
  const unreachable = await (async () => {
    const fake = await fakeInstance(HEALTHY, HEALTH_OK);
    await fake.close();
    let out = "";
    const code = await runDoctor({ url: fake.url, token: "" }, { api: createReadApi(fake.url, ""), out: (text) => (out += text), now: () => NOW });
    return { code, out };
  })();
  assert.equal(unreachable.code, EXIT.PROBLEMS);
  assert.match(unreachable.out, /^✗ instance at http:\/\/127\.0\.0\.1:\d+ cannot be read: cannot reach .*ECONNREFUSED/);

  const rejected = await run({ error: { message: "unauthorized" } }, HEALTH_OK, 401);
  assert.equal(rejected.code, EXIT.PROBLEMS);
  assert.match(rejected.out, /401 Unauthorized/);

  const wrongShape = await run({ ...HEALTHY, deadLetters: "many" });
  assert.equal(wrongShape.code, EXIT.PROBLEMS);
  assert.match(wrongShape.out, /^✗ instance at .* cannot be read: /);
});

test("arguments: the same connection settings and environment as status", () => {
  assert.deepEqual(parseDoctorArgs([], {}), { url: "http://localhost:3000", token: "" });
  assert.deepEqual(parseDoctorArgs([], { ISITDOWN_URL: "http://nas:3000", API_TOKEN: "t" }), { url: "http://nas:3000", token: "t" });
  assert.deepEqual(parseDoctorArgs(["--url", "http://x:1", "--token", " k "], { ISITDOWN_TOKEN: "env" }), { url: "http://x:1", token: "k" });
  assert.throws(() => parseDoctorArgs(["--json"], {}), ArgsError);
  assert.throws(() => parseDoctorArgs(["--url"], {}), ArgsError);
  assert.throws(() => parseDoctorArgs(["--url", "not a url"], {}), ArgsError);
});

test("bytes read in binary units", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KiB");
  assert.equal(formatBytes(3 * 1024 ** 3), "3.0 GiB");
});
