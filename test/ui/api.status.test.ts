import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { updateService } from "../../src/ui/dbServices.ts";
import { createLogger } from "../../src/core/logger.ts";

const silent = createLogger("error", () => {});

interface Api {
  runtime: UiRuntime;
  get: (path: string) => Promise<{ status: number; body: unknown }>;
  post: (path: string) => Promise<{ status: number; body: unknown }>;
  raw: (path: string, headers?: Record<string, string>) => Promise<Response>;
  json: (method: string, path: string, body: unknown) => Promise<{ status: number; body: unknown }>;
  close: () => Promise<void>;
}

async function api(): Promise<Api> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-api-"));
  const runtime = await buildUiRuntime({
    dbPath: join(dir, "isitdown.db"),
    env: {},
    logger: silent,
  });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const request = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
    };
  };

  return {
    runtime,
    get: (path) => request("GET", path),
    post: (path) => request("POST", path),
    json: (method, path, body) => request(method, path, body),
    // `fetch` adds `Cache-Control: no-cache` to a conditional request unless
    // one is given, and Express never 304s that; a browser revalidating its
    // own cache sends none.
    raw: (path, headers = {}) => fetch(`${base}${path}`, { headers: { "cache-control": "max-age=0", ...headers } }),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

test("health reports ok with the number of providers it is watching", async () => {
  const app = await api();
  try {
    const { status, body } = await app.get("/health");
    assert.equal(status, 200);
    const health = body as { status: string; providers: number; lastCycleAt: string | null };
    assert.equal(health.status, "ok");
    assert.equal(health.providers, 3, "the seeded providers");
    assert.equal(health.lastCycleAt, null, "no cycle has run yet");
  } finally {
    await app.close();
  }
});

test("status lists every enabled provider with its current state", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "degraded",
      activeIncidents: [
        {
          id: "i1",
          name: "API requests failing",
          impact: "major",
          status: "investigating",
          updatedAt: "2026-08-19T14:00:00.000Z",
        },
      ],
      components: [],
      maintenances: [],
      fetchedAt: "2026-08-19T14:05:00.000Z",
    });

    const { status, body } = await app.get("/status");
    assert.equal(status, 200);
    const payload = body as {
      pollIntervalMinutes: number;
      providers: {
        id: string;
        name: string;
        baseUrl: string;
        adapter: string;
        overallStatus: string;
        activeIncidents: { id: string }[];
        uptime90: number;
      }[];
    };
    assert.equal(payload.pollIntervalMinutes, 3);
    assert.deepEqual(
      payload.providers.map((provider) => provider.id).sort(),
      ["anthropic", "cloudflare", "github"],
    );
    const github = payload.providers.find((provider) => provider.id === "github");
    assert.equal(github?.overallStatus, "degraded");
    assert.equal(github?.activeIncidents.length, 1);
    assert.equal(github?.baseUrl, "https://www.githubstatus.com");
    assert.equal(typeof github?.uptime90, "number");
  } finally {
    await app.close();
  }
});

test("status carries current component statuses and the selection", async () => {
  const app = await api();
  try {
    updateService(app.runtime.db, "github", { components: [{ id: "c1", name: "Actions" }] });
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [{ id: "c1", name: "Actions", status: "operational" }],
      maintenances: [],
      fetchedAt: "2026-08-19T14:05:00.000Z",
    });

    const { body } = await app.get("/status");
    const payload = body as {
      providers: {
        id: string;
        componentSelection: { id: string; name: string }[];
        components: { id: string; status: string }[];
      }[];
    };
    const provider = payload.providers.find((entry) => entry.id === "github");
    assert.deepEqual(provider?.componentSelection, [{ id: "c1", name: "Actions" }]);
    assert.equal(provider?.components[0]?.id, "c1");
    assert.ok(
      ["operational", "degraded", "partial_outage", "major_outage", "unknown"].includes(
        provider?.components[0]?.status ?? "",
      ),
    );
  } finally {
    await app.close();
  }
});

// Roadmap 1.3: a suspicion travels beside the page's own word, never in place of it.
test("status carries an open suspicion beside the provider's declared status", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: "2026-08-19T14:05:00.000Z",
    });
    await app.runtime.store.setSuspicions("github", [
      { status: "major_outage", probeId: "github-api", since: "2026-08-19T14:00:00.000Z", note: "HTTP 503" },
    ]);

    const { body } = await app.get("/status");
    const providers = (body as { providers: { id: string; overallStatus: string; suspected: unknown }[] }).providers;
    const github = providers.find((provider) => provider.id === "github");
    assert.equal(github?.overallStatus, "operational");
    assert.deepEqual(github?.suspected, {
      status: "major_outage",
      probeId: "github-api",
      since: "2026-08-19T14:00:00.000Z",
      note: "HTTP 503",
    });
    assert.ok(
      providers.filter((provider) => provider.id !== "github").every((provider) => provider.suspected === null),
    );
  } finally {
    await app.close();
  }
});

// Roadmap 1.8: a reading that stopped looking alive is flagged beside the
// page's word, judged as of the last read.
test("status flags a stale reading beside the provider's status", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: "2026-08-19T14:05:00.000Z",
    });
    await app.runtime.store.setFreshness("github", {
      fingerprint: "abc",
      since: "2026-08-01T00:00:00.000Z",
      changes: 5,
      longestStillMs: 86_400_000,
      components: 0,
      peakComponents: 0,
      shrunkSince: null,
    });

    const { body } = await app.get("/status");
    const providers = (body as { providers: { id: string; overallStatus: string; stale: unknown }[] }).providers;
    const github = providers.find((provider) => provider.id === "github");
    assert.equal(github?.overallStatus, "operational");
    assert.deepEqual(github?.stale, { reason: "unchanged", since: "2026-08-01T00:00:00.000Z", longestStillMs: 86_400_000 });
    assert.ok(providers.filter((provider) => provider.id !== "github").every((provider) => provider.stale === null));
  } finally {
    await app.close();
  }
});

test("a provider never polled reports unknown rather than being omitted", async () => {
  const app = await api();
  try {
    const { body } = await app.get("/status");
    const payload = body as { providers: { id: string; overallStatus: string; fetchedAt: string | null }[] };
    const anthropic = payload.providers.find((provider) => provider.id === "anthropic");
    assert.equal(anthropic?.overallStatus, "unknown");
    assert.equal(anthropic?.fetchedAt, null);
  } finally {
    await app.close();
  }
});

test("reading status never triggers an upstream fetch", async () => {
  const app = await api();
  try {
    await app.get("/status");
    await app.get("/status");
    await app.get("/status");
    // A poll would have written samples; the dashboard polls this endpoint every
    // 30 seconds, so it must stay a pure read.
    const samples = await app.runtime.store.getRecentSamples("github", 10);
    assert.deepEqual(samples, []);
  } finally {
    await app.close();
  }
});

test("a manual poll runs one cycle and reports what it found", async () => {
  const app = await api();
  try {
    // No provider is reachable from the test, so the cycle fails per provider —
    // what matters is that the endpoint runs one and answers with its summary.
    const { status, body } = await app.post("/poll");
    assert.equal(status, 200);
    const summary = body as { providers: number; failed: number; changes: number };
    assert.equal(summary.providers, 3);
    assert.equal(summary.changes, 0, "a first cycle is a baseline");
  } finally {
    await app.close();
  }
});

test("roadmap 12.1: a poll naming one provider reads that one alone; an unknown one is a 404", async () => {
  const app = await api();
  try {
    const poll = (body: unknown) => app.json("POST", "/poll", body);
    const one = await poll({ provider: "github" });
    assert.equal(one.status, 200);
    assert.equal((one.body as { providers: number }).providers, 1);
    assert.equal((await poll({ provider: "ghost" })).status, 404);
    assert.equal((await poll({ provider: 3 })).status, 400);
  } finally {
    await app.close();
  }
});

test("an unknown path answers with JSON, not an HTML error page", async () => {
  const app = await api();
  try {
    const { status, body } = await app.get("/nope");
    assert.equal(status, 404);
    assert.match((body as { error: { message: string } }).error.message, /not found/i);
  } finally {
    await app.close();
  }
});

test("a bad method on a known path is refused rather than falling through", async () => {
  const app = await api();
  try {
    const { status } = await app.post("/status");
    assert.equal(status, 404);
  } finally {
    await app.close();
  }
});

test("samples older than the retention window are pruned at boot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-prune-"));
  const dbPath = join(dir, "isitdown.db");

  const first = await buildUiRuntime({ dbPath, env: {}, logger: silent });
  const ancient = new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString();
  await first.store.saveStatus({
    provider: "github",
    overallStatus: "operational",
    activeIncidents: [],
    components: [],
    maintenances: [],
    fetchedAt: ancient,
  });
  await first.close();

  const second = await buildUiRuntime({ dbPath, env: {}, logger: silent });
  assert.deepEqual(await second.store.getRecentSamples("github", 10), []);
  await second.close();
});

test("status hands the dashboard the deadline the scheduler will actually fire on", async () => {
  const app = await api();
  try {
    await app.post("/poll");
    const { body } = await app.get("/status");
    const { nextPollAt } = body as { nextPollAt: string | null };

    assert.equal(
      nextPollAt,
      app.runtime.scheduler.nextRunAt(),
      "a deadline computed from the interval instead of the armed timer parks the countdown at zero",
    );
    assert.ok(nextPollAt !== null && Date.parse(nextPollAt) > Date.now(), "a fresh cycle leaves the countdown running");
  } finally {
    await app.close();
  }
});

// Roadmap 2.6. The composite is the server's, so the dashboard paints one
// number rather than deriving a second one that can disagree with the rows.
test("/status derives a group's status from its members' readings", async () => {
  const app = await api();
  try {
    const ids = app.runtime.listAllServices().map((service) => service.id);
    const [first, second] = ids as [string, string];
    updateService(app.runtime.db, first, { group: "deploy-path" });
    updateService(app.runtime.db, second, { group: "deploy-path" });

    await app.runtime.store.saveStatus({
      provider: first,
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });
    await app.runtime.store.saveStatus({
      provider: second,
      overallStatus: "partial_outage",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });

    const { body } = await app.get("/status");
    const groups = (body as { groups: { id: string; status: string; providers: string[]; affected: string[] }[] })
      .groups;

    assert.deepEqual(
      groups.map((group) => [group.id, group.status]),
      [["deploy-path", "partial_outage"]],
    );
    assert.deepEqual(groups[0]?.providers.sort(), [first, second].sort());
    assert.deepEqual(groups[0]?.affected, [second]);
  } finally {
    await app.close();
  }
});

test("/status reports no groups while the fleet is flat", async () => {
  const app = await api();
  try {
    const { body } = await app.get("/status");
    assert.deepEqual((body as { groups: unknown[] }).groups, []);
  } finally {
    await app.close();
  }
});

test("an unknown cross-checked pair is a 404 in the error shape every other route answers with", async () => {
  const app = await api();
  try {
    const { status, body } = await app.get("/trust/nobody->nothing/episodes");
    assert.equal(status, 404);
    assert.equal(typeof (body as { error?: { message?: unknown } }).error?.message, "string");
  } finally {
    await app.close();
  }
});

// Roadmap 8.3. The body carries `serverNow`, so a hash of the whole body
// changed on every read and no read was ever a 304.
test("/status keeps one ETag through a cycle and answers a repeat with 304", async () => {
  const app = await api();
  try {
    await app.post("/poll");
    const first = await app.raw("/status");
    const etag = first.headers.get("etag");
    assert.ok(etag !== null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await app.raw("/status");
    assert.equal(second.headers.get("etag"), etag, "nothing changed but the clock");

    const repeat = await app.raw("/status", { "if-none-match": etag });
    assert.equal(repeat.status, 304);
    assert.equal(await repeat.text(), "");
    // A 304 hands the browser's cached body back, `serverNow` and all: the
    // fresh clock the countdown measures skew against travels beside it.
    const clock = repeat.headers.get("x-server-now");
    assert.ok(clock !== null && Date.now() - Date.parse(clock) < 5_000);

    await app.post("/poll");
    const after = await app.raw("/status", { "if-none-match": etag });
    assert.equal(after.status, 200, "a new cycle is a new answer");
    assert.notEqual(after.headers.get("etag"), etag);
    const body = (await after.json()) as { serverNow: string };
    assert.equal(after.headers.get("x-server-now"), body.serverNow);
  } finally {
    await app.close();
  }
});
