import { manualClock, type ManualClock } from "../helpers/manualClock.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPoller, looksLikeOurOwnNetwork, staggerOffsetMs, type ProviderResult } from "../../src/core/poller.ts";
import { createLogger } from "../../src/core/logger.ts";
import { getAdapter } from "../../src/adapters/index.ts";
import { createFileStateStore } from "../../src/light/fileStateStore.ts";
import type { RuntimeConfig, ServiceDefinition } from "../../src/core/configSource.interface.ts";
import type { StateStore } from "../../src/core/stateStore.interface.ts";
import type { Adapter, ServiceRef } from "../../src/core/adapter.interface.ts";
import { CATCH_ALL_RULE } from "../../src/core/routing.ts";
import { DELIVERY_DEFAULTS } from "../../src/core/delivery.ts";

const silent = createLogger("error", () => {});

async function freshStore(): Promise<StateStore> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-poller-"));
  return createFileStateStore(join(dir, "state.json"));
}

interface Fake {
  baseUrl: string;
  hits: string[];
  close: () => Promise<void>;
}

async function fakeProvider(
  handler: (req: IncomingMessage, res: ServerResponse, hits: string[]) => void,
): Promise<Fake> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? "");
    handler(req, res, hits);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const summary = (indicator: string, incidents: unknown[] = []): string =>
  JSON.stringify({ status: { indicator }, incidents });

const service = (id: string, baseUrl: string, over: Partial<ServiceDefinition> = {}): ServiceDefinition => ({
  id,
  name: id,
  adapter: "statuspage",
  baseUrl,
  enabled: true,
  components: [],
  ...over,
});

const config = (services: ServiceDefinition[], over: Partial<RuntimeConfig["polling"]> = {}): RuntimeConfig => ({
  polling: {
    intervalMinutes: 3,
    requestTimeoutSeconds: 2,
    maxRetries: 3,
    failureThreshold: 5,
    adaptivePolling: true,
    adaptiveIntervalMinutes: 1,
    confirmSamples: 1,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
    ...over,
  },
  locale: "en",
  services,
  channels: [],
  rules: [CATCH_ALL_RULE],
});

/**
 * A clock the test moves itself.
 *
 * The poller holds a provider back until its cadence has elapsed — the global
 * one when the provider named none — so a test that runs two cycles has to
 * advance time the way the scheduler's own tick does between them.
 */
const fakeClock = (start = Date.parse("2026-09-01T10:00:00.000Z")): ManualClock => manualClock(start);

/** One global cadence, the amount a test advances by between two cycles. */
const ONE_INTERVAL_MS = 3 * 60_000;

test("a first cycle stores the status and reports no change", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(config([service("github", provider.baseUrl)]));
    assert.deepEqual(cycle.changes, [], "a baseline must never notify");
    assert.equal(cycle.results.length, 1);
    assert.equal(cycle.results[0]?.ok, true);
    assert.equal(cycle.results[0]?.attempts, 1);
    assert.equal((await store.getState("github")).last?.overallStatus, "operational");
    assert.ok(Date.parse(cycle.startedAt) <= Date.parse(cycle.finishedAt));
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a second cycle over a changed provider reports exactly one status change", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)]);

  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.deepEqual(
      cycle.changes.map((change) => change.kind),
      ["status_change"],
    );
    assert.equal(cycle.changes[0]?.previousStatus, "operational");
    assert.equal(cycle.changes[0]?.currentStatus, "major_outage");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("an unchanged second cycle reports nothing", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("minor", [{ id: "i1", status: "investigating", impact: "minor", name: "x", updated_at: "2026-08-19T14:00:00.000Z" }]));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)]);

  try {
    await poller.runCycle(cfg);
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.deepEqual(cycle.changes, []);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a failing provider is retried exactly maxRetries times with growing backoff", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(500);
    res.end("boom");
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(config([service("github", provider.baseUrl)], { maxRetries: 3 }));
    assert.equal(provider.hits.length, 3, "three attempts, not more and not fewer");
    assert.equal(cycle.results[0]?.ok, false);
    assert.equal(cycle.results[0]?.attempts, 3);
    assert.match(cycle.results[0]?.error ?? "", /500/);
    // One stagger delay for the single provider, then a backoff between attempts.
    const backoffs = timer.delays.slice(1);
    assert.equal(backoffs.length, 2, `expected two backoffs, got ${JSON.stringify(timer.delays)}`);
    assert.ok((backoffs[1] ?? 0) > (backoffs[0] ?? 0), "backoff must grow across attempts");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a failed cycle leaves the last known status untouched", async () => {
  let healthy = true;
  const provider = await fakeProvider((_req, res) => {
    if (!healthy) {
      res.writeHead(503);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("minor"));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)], { maxRetries: 1 });

  try {
    await poller.runCycle(cfg);
    healthy = false;
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.deepEqual(cycle.changes, [], "a fetch failure is never a status transition");
    assert.equal((await store.getState("github")).last?.overallStatus, "degraded");
    assert.equal((await store.getState("github")).failureCount, 1);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("one hanging provider does not stop a healthy one", async () => {
  const hanging = await fakeProvider(() => {
    /* never responds */
  });
  const healthy = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(
      config([service("slow", hanging.baseUrl), service("fast", healthy.baseUrl)], {
        requestTimeoutSeconds: 1,
        maxRetries: 1,
      }),
    );
    const byId = new Map(cycle.results.map((result) => [result.providerId, result]));
    assert.equal(byId.get("fast")?.ok, true);
    assert.equal(byId.get("slow")?.ok, false);
    assert.equal((await store.getState("fast")).last?.overallStatus, "operational");
  } finally {
    await store.close();
    await hanging.close();
    await healthy.close();
  }
});

test("an unknown adapter fails only its own provider", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(
      config([
        service("broken", provider.baseUrl, { adapter: "carrier-pigeon" }),
        service("github", provider.baseUrl),
      ]),
    );
    const byId = new Map(cycle.results.map((result) => [result.providerId, result]));
    assert.equal(byId.get("broken")?.ok, false);
    assert.match(byId.get("broken")?.error ?? "", /carrier-pigeon/);
    assert.equal(byId.get("github")?.ok, true);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("the monitoring warning fires once at the threshold, not before and not again", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(500);
    res.end();
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)], { maxRetries: 1, failureThreshold: 3 });
  /** One cycle a cadence apart, the way the scheduler's tick delivers them. */
  const nextCycle = async () => {
    clock.advance(ONE_INTERVAL_MS);
    return poller.runCycle(cfg);
  };

  try {
    assert.deepEqual((await poller.runCycle(cfg)).changes, [], "no warning on the first failure");
    assert.deepEqual((await nextCycle()).changes, [], "no warning below the threshold");

    const atThreshold = await nextCycle();
    assert.deepEqual(
      atThreshold.changes.map((change) => change.kind),
      ["monitoring_degraded"],
    );
    assert.equal(atThreshold.changes[0]?.failureCount, 3);

    assert.deepEqual((await nextCycle()).changes, [], "the warning must not repeat every cycle");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a recovery clears the warning so a later streak can warn again", async () => {
  let healthy = false;
  const provider = await fakeProvider((_req, res) => {
    if (healthy) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(summary("none"));
      return;
    }
    res.writeHead(500);
    res.end();
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)], { maxRetries: 1, failureThreshold: 2 });
  const nextCycle = async () => {
    clock.advance(ONE_INTERVAL_MS);
    return poller.runCycle(cfg);
  };

  try {
    await poller.runCycle(cfg);
    assert.equal((await nextCycle()).changes.length, 1);

    healthy = true;
    await nextCycle();
    assert.equal((await store.getState("github")).degradedNotified, false);
    assert.equal((await store.getState("github")).failureCount, 0);

    healthy = false;
    await nextCycle();
    const warnsAgain = await nextCycle();
    assert.deepEqual(
      warnsAgain.changes.map((change) => change.kind),
      ["monitoring_degraded"],
    );
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a disabled service is never requested", async () => {
  const enabled = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const disabled = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(
      config([
        service("on", enabled.baseUrl),
        service("off", disabled.baseUrl, { enabled: false }),
      ]),
    );
    assert.equal(disabled.hits.length, 0);
    assert.equal(enabled.hits.length, 1);
    assert.deepEqual(
      cycle.results.map((result) => result.providerId),
      ["on"],
    );
  } finally {
    await store.close();
    await enabled.close();
    await disabled.close();
  }
});

test("providers are staggered rather than fired at the same instant", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    await poller.runCycle(
      config([
        service("a", provider.baseUrl),
        service("b", provider.baseUrl),
        service("c", provider.baseUrl),
      ]),
    );
    // One stagger per provider, each its own offset inside the cadence, and no
    // two of them the same instant.
    assert.deepEqual(
      [...timer.delays].sort((a, b) => a - b),
      ["a", "b", "c"].map((id) => staggerOffsetMs(id, 3)).sort((a, b) => a - b),
    );
    assert.equal(new Set(timer.delays).size, 3);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a provider's offset is anchored on its id, not on its place in the list", () => {
  // The point of the anchor: an operator adding a provider must not move every
  // other provider's request to a different moment of the cadence.
  const before = ["github", "cloudflare", "anthropic"].map((id) => staggerOffsetMs(id, 3));
  const after = ["anthropic", "slack", "github", "cloudflare"]
    .filter((id) => id !== "slack")
    .map((id) => staggerOffsetMs(id, 3));
  assert.deepEqual(after, [before[2], before[0], before[1]]);
});

test("the stagger stays inside a tenth of the cadence, and inside its ceiling", () => {
  for (const id of ["a", "github", "a-very-long-provider-id", "zz"]) {
    assert.ok(staggerOffsetMs(id, 3) < 18_000, `${id} at a 3 minute cadence`);
    // A day-long cadence would otherwise spread requests over two hours, which
    // is a cycle that never seems to finish.
    assert.ok(staggerOffsetMs(id, 1440) < 20_001, `${id} at a daily cadence`);
  }
});

test("a manual poll is not staggered: the operator is watching", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    await poller.runCycle(config([service("a", provider.baseUrl), service("b", provider.baseUrl)]), {
      ignoreSchedule: true,
    });
    assert.deepEqual(timer.delays, []);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a provider answering 429 is left alone for the window it stated", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(429, { "retry-after": "900" });
    res.end("slow down");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });

  try {
    const first = await poller.runCycle(config([service("a", provider.baseUrl)]));
    assert.equal(first.results[0]?.ok, false);
    // One attempt, not three: retrying inside a window the provider just
    // stated is three more requests it already refused.
    assert.equal(provider.hits.length, 1);

    clock.advance(ONE_INTERVAL_MS);
    const second = await poller.runCycle(config([service("a", provider.baseUrl)]));
    assert.deepEqual(second.results, [], "the provider is still inside its stated window");
    assert.equal(provider.hits.length, 1);

    clock.advance(15 * 60_000);
    await poller.runCycle(config([service("a", provider.baseUrl)]));
    assert.equal(provider.hits.length, 2, "the window has passed, so it is asked again");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a 429 that states no window is still held off, for a default one", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(429, {});
    res.end("no");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });

  try {
    // A one-minute cadence, so the default hold is the only thing that can be
    // keeping the provider out of the cycle below.
    const services = [service("a", provider.baseUrl, { intervalMinutes: 1 })];
    await poller.runCycle(config(services));
    clock.advance(55_000);
    assert.deepEqual((await poller.runCycle(config(services))).results, []);
    clock.advance(10_000);
    assert.equal((await poller.runCycle(config(services))).results.length, 1);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("one provider's hold is its own: the rest of the fleet is polled", async () => {
  const limited = await fakeProvider((_req, res) => {
    res.writeHead(429, { "retry-after": "600" });
    res.end("no");
  });
  const healthy = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });

  try {
    const services = [service("limited", limited.baseUrl), service("healthy", healthy.baseUrl)];
    await poller.runCycle(config(services));
    clock.advance(ONE_INTERVAL_MS);
    const second = await poller.runCycle(config(services));
    assert.deepEqual(
      second.results.map((result) => result.providerId),
      ["healthy"],
      "the rate-limited provider sits the cycle out, the other does not",
    );
  } finally {
    await store.close();
    await limited.close();
    await healthy.close();
  }
});

test("a manual poll asks a held provider anyway: the operator overrode the schedule", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(429, { "retry-after": "600" });
    res.end("slow down");
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    await poller.runCycle(config([service("a", provider.baseUrl)]));
    await poller.runCycle(config([service("a", provider.baseUrl)]), { ignoreSchedule: true });
    assert.equal(provider.hits.length, 2);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("an incident opening and the status moving are reported as separate changes", async () => {
  let body = summary("none");
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", provider.baseUrl)]);

  try {
    await poller.runCycle(cfg);
    clock.advance(ONE_INTERVAL_MS);
    body = summary("major", [
      { id: "i1", status: "investigating", impact: "major", name: "API down", updated_at: "2026-08-19T14:00:00.000Z" },
    ]);
    const cycle = await poller.runCycle(cfg);
    assert.deepEqual(
      cycle.changes.map((change) => change.kind),
      ["status_change", "incident_opened"],
    );
  } finally {
    await store.close();
    await provider.close();
  }
});

test("the poller hands the component selection to the adapter", async () => {
  let seen: ServiceRef | undefined;
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({
    getAdapter: () => ({
      id: "stub",
      fetchStatus: async (service) => {
        seen = service;
        return {
          provider: service.id,
          overallStatus: "operational",
          activeIncidents: [],
          components: [],
          fetchedAt: new Date().toISOString(),
        };
      },
    }),
    store,
    logger: silent,
    clock: timer,
  });
  const cfg = config([
    service("github", "http://127.0.0.1:1", {
      adapter: "stub",
      components: [{ id: "c1", name: "Actions" }],
    }),
  ]);

  try {
    await poller.runCycle(cfg);
    assert.deepEqual(seen?.components, [{ id: "c1", name: "Actions" }]);
  } finally {
    await store.close();
  }
});

test("every result carries how long its fetch took, success or failure", async () => {
  const healthy = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const broken = await fakeProvider((_req, res) => {
    res.writeHead(500);
    res.end("nope");
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });

  try {
    const cycle = await poller.runCycle(
      config([service("github", healthy.baseUrl), service("broken", broken.baseUrl)]),
    );

    const ok = cycle.results.find((result) => result.providerId === "github");
    const failed = cycle.results.find((result) => result.providerId === "broken");
    assert.equal(ok?.ok, true);
    assert.equal(failed?.ok, false);
    for (const result of [ok, failed]) {
      assert.equal(typeof result?.durationMs, "number");
      assert.ok((result?.durationMs ?? -1) >= 0, "a duration is never negative");
      assert.ok(Number.isFinite(result?.durationMs), "a duration is always finite");
    }
  } finally {
    await store.close();
    await healthy.close();
    await broken.close();
  }
});

test("a provider with its own interval is left alone until that interval has elapsed", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = manualClock(Date.parse("2026-09-01T10:00:00.000Z"));
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  // The global cadence is what the fast provider follows; the slow one has
  // asked for an hour.
  const services = [
    service("fast", provider.baseUrl),
    service("slow", provider.baseUrl, { intervalMinutes: 60 }),
  ];

  const first = await poller.runCycle(config(services, { intervalMinutes: 3 }));
  assert.deepEqual(
    first.results.map((result) => result.providerId).sort(),
    ["fast", "slow"],
    "a provider never polled before is due",
  );

  clock.advance(3 * 60_000);
  const second = await poller.runCycle(config(services, { intervalMinutes: 3 }));
  assert.deepEqual(
    second.results.map((result) => result.providerId),
    ["fast"],
    "the slow provider is not due three minutes in",
  );

  clock.advance(57 * 60_000);
  const third = await poller.runCycle(config(services, { intervalMinutes: 3 }));
  assert.deepEqual(
    third.results.map((result) => result.providerId).sort(),
    ["fast", "slow"],
    "an hour in, the slow provider is due again",
  );

  await provider.close();
});

test("a probe on a cadence in seconds is polled between the minute ticks", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = manualClock(Date.parse("2026-09-01T10:00:00.000Z"));
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const services = [
    service("page", provider.baseUrl),
    service("probe", provider.baseUrl, { intervalSeconds: 15 }),
  ];

  await poller.runCycle(config(services, { intervalMinutes: 1 }));
  clock.advance(15_000);
  const next = await poller.runCycle(config(services, { intervalMinutes: 1 }));

  assert.deepEqual(
    next.results.map((result) => result.providerId),
    ["probe"],
    "fifteen seconds in, only the probe is due",
  );
  assert.equal(await poller.nextIntervalMinutes(config(services, { intervalMinutes: 1 })), 0.25);
  await provider.close();
});

test("a cycle asked to ignore the schedule polls every provider", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = manualClock("2026-09-01T10:00:00.000Z");
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const services = [service("slow", provider.baseUrl, { intervalMinutes: 60 })];

  await poller.runCycle(config(services));
  // No time has passed at all, so only the manual override can explain a poll.
  const manual = await poller.runCycle(config(services), { ignoreSchedule: true });

  assert.deepEqual(
    manual.results.map((result) => result.providerId),
    ["slow"],
  );
  await provider.close();
});

test("the jitter the scheduler arms with never costs a due provider its cycle", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = manualClock(Date.parse("2026-09-01T10:00:00.000Z"));
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  const services = [service("github", provider.baseUrl, { intervalMinutes: 10 })];

  await poller.runCycle(config(services, { intervalMinutes: 10 }));
  // The scheduler's arming jitter is up to a tenth of an interval either way,
  // so an early tick must still count as due — otherwise the provider silently
  // polls every second cycle.
  clock.advance(Math.round(10 * 60_000 * 0.9));
  const early = await poller.runCycle(config(services, { intervalMinutes: 10 }));

  assert.deepEqual(
    early.results.map((result) => result.providerId),
    ["github"],
  );
  await provider.close();
});

test("the latency of the read behind a status reaches the store", async () => {
  const store = await freshStore();
  const saved: (number | undefined)[] = [];
  const timer = manualClock();
  // A stub adapter reports the read itself, the way every real one forwards
  // `onRead` to the conditional-fetch helper.
  const poller = createPoller({
    getAdapter: () => ({
      id: "stub",
      fetchStatus: async (service, ctx) => {
        ctx.onRead?.({ latencyMs: 42, notModified: false });
        return {
          provider: service.id,
          overallStatus: "operational",
          activeIncidents: [],
          components: [],
          fetchedAt: new Date().toISOString(),
        };
      },
    }),
    store: {
      ...store,
      saveStatus: async (status, meta) => {
        saved.push(meta?.latencyMs);
        await store.saveStatus(status, meta);
      },
    },
    logger: silent,
    clock: timer,
  });

  try {
    await poller.runCycle(config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]));
    assert.deepEqual(saved, [42]);
  } finally {
    await store.close();
  }
});

test("a read that measured nothing saves no latency rather than a zero", async () => {
  const store = await freshStore();
  const saved: (number | undefined)[] = [];
  const timer = manualClock();
  const poller = createPoller({
    getAdapter: () => ({
      id: "stub",
      fetchStatus: async (service) => ({
        provider: service.id,
        overallStatus: "operational",
        activeIncidents: [],
        components: [],
        fetchedAt: new Date().toISOString(),
      }),
    }),
    store: {
      ...store,
      saveStatus: async (status, meta) => {
        saved.push(meta?.latencyMs);
        await store.saveStatus(status, meta);
      },
    },
    logger: silent,
    clock: timer,
  });

  try {
    await poller.runCycle(config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]));
    assert.deepEqual(saved, [undefined]);
  } finally {
    await store.close();
  }
});

test("a provider with an open incident is polled on the adaptive cadence, not its own", async () => {
  let body = summary("none");
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  // An hourly provider: exactly the case where the configured cadence is far
  // too slow to follow an incident it is in the middle of.
  const services = [service("github", provider.baseUrl, { intervalMinutes: 60 })];
  const cfg = config(services, { intervalMinutes: 60, adaptiveIntervalMinutes: 1 });

  try {
    await poller.runCycle(cfg);
    assert.equal(
      await poller.nextIntervalMinutes(cfg),
      60,
      "a calm provider asks for nothing shorter than its own interval",
    );

    body = summary("major", [
      { id: "i1", status: "investigating", impact: "major", name: "API down", updated_at: "2026-09-01T10:00:00.000Z" },
    ]);
    clock.advance(60 * 60_000);
    await poller.runCycle(cfg);
    assert.equal(await poller.nextIntervalMinutes(cfg), 1, "an open incident asks to be watched closely");

    clock.advance(60_000);
    const oneMinuteIn = await poller.runCycle(cfg);
    assert.deepEqual(
      oneMinuteIn.results.map((result) => result.providerId),
      ["github"],
      "a minute is enough while the incident is open",
    );
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a provider whose incident cleared goes back to its configured cadence", async () => {
  let body = summary("major", [
    { id: "i1", status: "investigating", impact: "major", name: "API down", updated_at: "2026-09-01T10:00:00.000Z" },
  ]);
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  const services = [service("github", provider.baseUrl, { intervalMinutes: 30 })];
  const cfg = config(services, { intervalMinutes: 30, adaptiveIntervalMinutes: 1 });

  try {
    await poller.runCycle(cfg);
    assert.equal(await poller.nextIntervalMinutes(cfg), 1);

    body = summary("none");
    clock.advance(60_000);
    await poller.runCycle(cfg);

    assert.equal(await poller.nextIntervalMinutes(cfg), 30, "back off once the provider is calm again");
    clock.advance(60_000);
    assert.deepEqual(
      (await poller.runCycle(cfg)).results,
      [],
      "a minute after recovering, the provider is not due again",
    );
  } finally {
    await store.close();
    await provider.close();
  }
});

test("adaptive polling switched off leaves a provider in trouble on its own cadence", async () => {
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      summary("major", [
        { id: "i1", status: "investigating", impact: "major", name: "API down", updated_at: "2026-09-01T10:00:00.000Z" },
      ]),
    );
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  const services = [service("github", provider.baseUrl, { intervalMinutes: 30 })];
  const cfg = config(services, { intervalMinutes: 30, adaptivePolling: false, adaptiveIntervalMinutes: 1 });

  try {
    await poller.runCycle(cfg);
    assert.equal(await poller.nextIntervalMinutes(cfg), 30);

    clock.advance(60_000);
    assert.deepEqual((await poller.runCycle(cfg)).results, [], "the operator asked for thirty minutes");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("one provider in trouble does not drag the rest of the fleet onto its cadence", async () => {
  const troubled = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      summary("major", [
        { id: "i1", status: "investigating", impact: "major", name: "API down", updated_at: "2026-09-01T10:00:00.000Z" },
      ]),
    );
  });
  const calm = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  // Neither provider names an interval, so both follow the global cadence —
  // which is the case the tick dropping to a minute would otherwise sweep up.
  const services = [service("down", troubled.baseUrl), service("up", calm.baseUrl)];
  const cfg = config(services, { intervalMinutes: 3, adaptiveIntervalMinutes: 1 });

  try {
    await poller.runCycle(cfg);
    assert.equal(await poller.nextIntervalMinutes(cfg), 1, "the fleet's shortest ask is the troubled one's");

    clock.advance(60_000);
    const minuteLater = await poller.runCycle(cfg);
    assert.deepEqual(
      minuteLater.results.map((result) => result.providerId),
      ["down"],
      "only the provider in trouble is due a minute in",
    );

    clock.advance(2 * 60_000);
    assert.deepEqual(
      (await poller.runCycle(cfg)).results.map((result) => result.providerId).sort(),
      ["down", "up"],
      "the calm provider is due on the global cadence, as configured",
    );
  } finally {
    await store.close();
    await troubled.close();
    await calm.close();
  }
});

test("a provider that has never answered is not polled every minute for it", async () => {
  // `unknown` is what an unreadable page looks like. Retries and the failure
  // threshold already cover that; watching it closely would only hammer it.
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(500);
    res.end("boom");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  const cfg = config([service("github", provider.baseUrl, { intervalMinutes: 30 })], {
    intervalMinutes: 30,
    maxRetries: 1,
  });

  try {
    await poller.runCycle(cfg);
    assert.equal(await poller.nextIntervalMinutes(cfg), 30);
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a disabled provider's incident asks for nothing: it is not being polled", async () => {
  const store = await freshStore();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: manualClock() });
  await store.saveStatus({
    provider: "github",
    overallStatus: "major_outage",
    activeIncidents: [
      { id: "i1", name: "API down", impact: "major", status: "investigating", updatedAt: "2026-09-01T10:00:00.000Z" },
    ],
    components: [],
    maintenances: [],
    fetchedAt: "2026-09-01T10:00:00.000Z",
  });

  try {
    const cfg = config([service("github", "http://127.0.0.1:1", { enabled: false, intervalMinutes: 30 })], {
      intervalMinutes: 5,
    });
    assert.equal(await poller.nextIntervalMinutes(cfg), 5, "only the global cadence is left to honour");
  } finally {
    await store.close();
  }
});

test("with flap damping on, a provider that changes its mind for one cycle notifies nobody", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock,
  });
  const damped = config([service("github", provider.baseUrl)], { confirmSamples: 2 });

  try {
    await poller.runCycle(damped);

    indicator = "major";
    clock.advance(ONE_INTERVAL_MS);
    const flap = await poller.runCycle(damped);
    assert.deepEqual(flap.changes, [], "one disagreeing sample must not notify");
    // The sample itself is still recorded: the dashboard tells the truth about
    // what the page said, damping only holds the notification.
    assert.equal((await store.getState("github")).last?.overallStatus, "partial_outage");

    indicator = "none";
    clock.advance(ONE_INTERVAL_MS);
    const back = await poller.runCycle(damped);
    assert.deepEqual(back.changes, [], "the flap is over; there was never any news");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("with flap damping on, a change that persists is announced one cycle later", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const damped = config([service("github", provider.baseUrl)], { confirmSamples: 2 });

  try {
    await poller.runCycle(damped);
    indicator = "major";
    clock.advance(ONE_INTERVAL_MS);
    assert.deepEqual((await poller.runCycle(damped)).changes, []);

    clock.advance(ONE_INTERVAL_MS);
    const confirmed = await poller.runCycle(damped);
    assert.deepEqual(
      confirmed.changes.map((change) => change.kind),
      ["status_change"],
      "the same reading twice is news, against the baseline it was held against",
    );
    assert.equal(confirmed.changes[0]?.previousStatus, "operational");
    assert.equal(confirmed.changes[0]?.currentStatus, "partial_outage");
  } finally {
    await store.close();
    await provider.close();
  }
});

test("a muted provider is polled and recorded, and reports nothing", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const muted = {
    ...service("github", provider.baseUrl),
    mutedUntil: new Date(Date.now() + 3_600_000).toISOString(),
  };

  try {
    await poller.runCycle(config([muted]));
    indicator = "major";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(config([muted]));

    assert.deepEqual(cycle.changes, [], "a mute is the operator saying they already know");
    assert.equal(cycle.results[0]?.ok, true, "a mute silences alerts, not monitoring");
    assert.equal((await store.getState("github")).last?.overallStatus, "partial_outage");
  } finally {
    await store.close();
    await provider.close();
  }
});

// Roadmap 5.2: a planned mute running now silences exactly as a pressed one does.
test("a planned mute running now reports nothing, like a pressed one", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const planned = service("github", provider.baseUrl, {
    muteSchedules: [
      { from: new Date(Date.now() - 3_600_000).toISOString(), until: new Date(Date.now() + 3_600_000).toISOString() },
    ],
  });

  try {
    await poller.runCycle(config([planned]));
    indicator = "major";
    clock.advance(ONE_INTERVAL_MS);
    assert.deepEqual((await poller.runCycle(config([planned]))).changes, []);
  } finally {
    await store.close();
    await provider.close();
  }
});

// Roadmap 5.3: the operator's window swallows the outage and is announced itself.
test("a maintenance window the operator declares silences the provider and is announced", async () => {
  let indicator = "none";
  const provider = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const plain = service("github", provider.baseUrl);
  const declared = {
    ...plain,
    maintenanceWindows: [
      {
        title: "Our deploy",
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    ],
  };

  try {
    await poller.runCycle(config([plain]));
    indicator = "major";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(config([declared]));

    assert.deepEqual(
      cycle.changes.map((change) => [change.kind, change.maintenance?.name]),
      [["maintenance_started", "Our deploy"]],
    );
    const stored = (await store.getState("github")).last?.maintenances ?? [];
    assert.deepEqual(
      stored.map((window) => window.name),
      ["Our deploy"],
      "stored like a provider's own window, so the timeline draws it",
    );
  } finally {
    await store.close();
    await provider.close();
  }
});

const outcome = (over: Partial<ProviderResult>): ProviderResult => ({
  providerId: "p",
  ok: true,
  attempts: 1,
  durationMs: 5,
  ...over,
});

test("a cycle where nothing answered is read as our own network, not as the fleet", () => {
  assert.equal(
    looksLikeOurOwnNetwork([
      outcome({ providerId: "api", unreachable: true }),
      outcome({ providerId: "db", unreachable: true }),
      outcome({ providerId: "github", ok: false, error: "getaddrinfo ENOTFOUND" }),
    ]),
    true,
  );
});

test("one provider still answering rules our own network out, whatever the probes say", () => {
  // The whole point of looking at the fleet: if a status page came back
  // normally, the container's network is fine and those probes really are down.
  assert.equal(
    looksLikeOurOwnNetwork([
      outcome({ providerId: "api", unreachable: true }),
      outcome({ providerId: "github" }),
    ]),
    false,
  );
});

test("a single failing probe is a single failing probe", () => {
  assert.equal(looksLikeOurOwnNetwork([outcome({ providerId: "api", unreachable: true })]), false);
});

test("providers that answered badly are not evidence of a network failure of ours", () => {
  // Two endpoints answering 503 answered: the sockets worked.
  assert.equal(
    looksLikeOurOwnNetwork([
      outcome({ providerId: "api", note: "answered HTTP 503, outside the accepted 200-299" }),
      outcome({ providerId: "db", note: "answered HTTP 500, outside the accepted 200-299" }),
    ]),
    false,
  );
});

test("three providers going bad in one window are reported once, not three times", async () => {
  let indicator = "none";
  const respond = (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  };
  const a = await fakeProvider(respond);
  const b = await fakeProvider(respond);
  const c = await fakeProvider(respond);
  const store = await freshStore();
  // From the wall clock: the adapter stamps each reading with it, and the
  // correlation window is measured between those stamps and the cycle's end.
  const clock = fakeClock(Date.now());
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config(
    [service("github", a.baseUrl), service("cloudflare", b.baseUrl), service("anthropic", c.baseUrl)],
    { correlationThreshold: 3, correlationWindowMinutes: 10 },
  );

  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);

    assert.deepEqual(
      cycle.changes.map((change) => change.kind),
      ["correlated_outage"],
      "the three status changes are folded into the one event that explains them",
    );
    const [correlated] = cycle.changes;
    assert.deepEqual(correlated?.correlated?.providerIds.slice().sort(), [
      "anthropic",
      "cloudflare",
      "github",
    ]);
    assert.equal(correlated?.correlated?.windowMinutes, 10);
    assert.equal(correlated?.currentStatus, "major_outage");
    // Every reading still stands: the dashboard shows three providers down,
    // it is the alerting that says it once.
    assert.equal((await store.getState("cloudflare")).last?.overallStatus, "major_outage");
  } finally {
    await store.close();
    await Promise.all([a.close(), b.close(), c.close()]);
  }
});

test("a shared failure names the upstream its members declare they run on", async () => {
  let indicator = "none";
  const respond = (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  };
  const a = await fakeProvider(respond);
  const b = await fakeProvider(respond);
  const c = await fakeProvider(respond);
  const store = await freshStore();
  // From the wall clock: the adapter stamps each reading with it, and the
  // correlation window is measured between those stamps and the cycle's end.
  const clock = fakeClock(Date.now());
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config(
    [
      service("vercel", a.baseUrl, { dependsOn: ["cloudflare"] }),
      service("linear", b.baseUrl, { dependsOn: ["cloudflare"] }),
      service("cloudflare", c.baseUrl),
    ],
    { correlationThreshold: 3, correlationWindowMinutes: 10 },
  );
  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.equal(cycle.changes[0]?.correlated?.cause, "cloudflare");
  } finally {
    await store.close();
    await Promise.all([a.close(), b.close(), c.close()]);
  }
});

test("the same shared failure is not re-announced on every cycle", async () => {
  let indicator = "none";
  const respond = (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  };
  const a = await fakeProvider(respond);
  const b = await fakeProvider(respond);
  const c = await fakeProvider(respond);
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config(
    [service("github", a.baseUrl), service("cloudflare", b.baseUrl), service("anthropic", c.baseUrl)],
    { correlationThreshold: 3, correlationWindowMinutes: 60 },
  );

  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    clock.advance(ONE_INTERVAL_MS);
    const third = await poller.runCycle(cfg);
    assert.deepEqual(third.changes, [], "the same three still being down is not news again");
  } finally {
    await store.close();
    await Promise.all([a.close(), b.close(), c.close()]);
  }
});

test("below the threshold every provider still gets its own alert", async () => {
  let indicator = "none";
  const respond = (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  };
  const a = await fakeProvider(respond);
  const b = await fakeProvider(respond);
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", a.baseUrl), service("cloudflare", b.baseUrl)], {
    correlationThreshold: 3,
  });

  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.deepEqual(
      cycle.changes.map((change) => change.kind).sort(),
      ["status_change", "status_change"],
    );
  } finally {
    await store.close();
    await Promise.all([a.close(), b.close()]);
  }
});

/** Three providers, each with its own indicator, so they can recover one at a time. */
async function threeProviders(): Promise<{
  indicators: Record<"github" | "cloudflare" | "anthropic", string>;
  cfg: (summary: boolean) => RuntimeConfig;
  poller: ReturnType<typeof createPoller>;
  clock: ReturnType<typeof fakeClock>;
  close: () => Promise<void>;
}> {
  const indicators = { github: "none", cloudflare: "none", anthropic: "none" };
  const serve = (id: keyof typeof indicators) =>
    fakeProvider((_req: IncomingMessage, res: ServerResponse): void => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(summary(indicators[id]));
    });
  const [a, b, c] = await Promise.all([serve("github"), serve("cloudflare"), serve("anthropic")]);
  const store = await freshStore();
  // From the wall clock: the adapter stamps each reading with it, and the
  // correlation window is measured between those stamps and the cycle's end.
  const clock = fakeClock(Date.now());
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  return {
    indicators,
    poller,
    clock,
    cfg: (summaryOn) => ({
      ...config(
        [service("github", a.baseUrl), service("cloudflare", b.baseUrl), service("anthropic", c.baseUrl)],
        { correlationThreshold: 3, correlationWindowMinutes: 10 },
      ),
      delivery: { ...DELIVERY_DEFAULTS, incidentSummary: { enabled: summaryOn } },
    }),
    close: async () => {
      await store.close();
      await Promise.all([a.close(), b.close(), c.close()]);
    },
  };
}

test("a shared failure that ends is reported once, when its last member is back", async () => {
  const fleet = await threeProviders();
  const cfg = fleet.cfg(true);
  try {
    await fleet.poller.runCycle(cfg);
    for (const id of ["github", "cloudflare", "anthropic"] as const) fleet.indicators[id] = "critical";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const down = await fleet.poller.runCycle(cfg);
    assert.deepEqual(down.changes.map((change) => change.kind), ["correlated_outage"]);

    fleet.indicators.github = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const first = await fleet.poller.runCycle(cfg);
    fleet.indicators.cloudflare = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const second = await fleet.poller.runCycle(cfg);
    assert.deepEqual([...first.changes, ...second.changes], [], "member recoveries wait for the last one");

    fleet.indicators.anthropic = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const last = await fleet.poller.runCycle(cfg);

    assert.deepEqual(last.changes.map((change) => change.kind), ["correlated_resolved"]);
    const [summary] = last.changes;
    assert.deepEqual(summary?.correlated?.providerIds.slice().sort(), ["anthropic", "cloudflare", "github"]);
    assert.equal(summary?.currentStatus, "operational");
    assert.ok((summary?.correlated?.durationMinutes ?? 0) >= 1);
  } finally {
    await fleet.close();
  }
});

test("a member that went bad again is not counted as back", async () => {
  const fleet = await threeProviders();
  const cfg = fleet.cfg(true);
  try {
    await fleet.poller.runCycle(cfg);
    for (const id of ["github", "cloudflare", "anthropic"] as const) fleet.indicators[id] = "critical";
    fleet.clock.advance(ONE_INTERVAL_MS);
    await fleet.poller.runCycle(cfg);

    fleet.indicators.github = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    await fleet.poller.runCycle(cfg);
    fleet.indicators.github = "critical";
    fleet.indicators.cloudflare = "none";
    fleet.indicators.anthropic = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const cycle = await fleet.poller.runCycle(cfg);

    assert.equal(
      cycle.changes.some((change) => change.kind === "correlated_resolved"),
      false,
      "github is down again, so the failure is not over",
    );
  } finally {
    await fleet.close();
  }
});

test("without the summary policy each member's recovery is reported on its own", async () => {
  const fleet = await threeProviders();
  const cfg = fleet.cfg(false);
  try {
    await fleet.poller.runCycle(cfg);
    for (const id of ["github", "cloudflare", "anthropic"] as const) fleet.indicators[id] = "critical";
    fleet.clock.advance(ONE_INTERVAL_MS);
    await fleet.poller.runCycle(cfg);
    for (const id of ["github", "cloudflare", "anthropic"] as const) fleet.indicators[id] = "none";
    fleet.clock.advance(ONE_INTERVAL_MS);
    const cycle = await fleet.poller.runCycle(cfg);

    assert.equal(cycle.changes.length, 3);
    assert.ok(cycle.changes.every((change) => change.kind === "status_change"));
  } finally {
    await fleet.close();
  }
});

test("correlation is off unless the operator asks for it", async () => {
  let indicator = "none";
  const respond = (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary(indicator));
  };
  const a = await fakeProvider(respond);
  const b = await fakeProvider(respond);
  const c = await fakeProvider(respond);
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([
    service("github", a.baseUrl),
    service("cloudflare", b.baseUrl),
    service("anthropic", c.baseUrl),
  ]);

  try {
    await poller.runCycle(cfg);
    indicator = "critical";
    clock.advance(ONE_INTERVAL_MS);
    const cycle = await poller.runCycle(cfg);
    assert.equal(cycle.changes.length, 3);
    assert.ok(cycle.changes.every((change) => change.kind === "status_change"));
  } finally {
    await store.close();
    await Promise.all([a.close(), b.close(), c.close()]);
  }
});

test("a page claiming to be operational while its probe cannot reach the service is reported", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  // A probe of the same service, answering the one status the check rejects.
  const api = await fakeProvider((_req, res) => {
    res.writeHead(503);
    res.end("busy");
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });
  const cfg = config([
    service("github", page.baseUrl),
    service("github-api", api.baseUrl, { adapter: "http", crossChecks: "github" }),
  ]);

  try {
    const cycle = await poller.runCycle(cfg);
    const silentOne = cycle.changes.find((change) => change.kind === "silent_outage");
    assert.ok(silentOne, `expected a silent_outage, got ${cycle.changes.map((c) => c.kind).join(", ")}`);
    // The claim is about the page, not about the probe.
    assert.equal(silentOne?.providerId, "github");
    assert.equal(silentOne?.previousStatus, "operational");
    assert.equal(silentOne?.currentStatus, "major_outage");
    assert.equal(silentOne?.crossCheck?.probeId, "github-api");
    assert.match(silentOne?.crossCheck?.note ?? "", /503/);
  } finally {
    await store.close();
    await Promise.all([page.close(), api.close()]);
  }
});

test("the accusation is made once, not on every cycle the page stays wrong", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const api = await fakeProvider((_req, res) => {
    res.writeHead(503);
    res.end("busy");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([
    service("github", page.baseUrl),
    service("github-api", api.baseUrl, { adapter: "http", crossChecks: "github" }),
  ]);

  try {
    await poller.runCycle(cfg);
    clock.advance(ONE_INTERVAL_MS);
    const second = await poller.runCycle(cfg);
    assert.equal(
      second.changes.filter((change) => change.kind === "silent_outage").length,
      0,
      "a page that stays wrong is one alert, not one per cycle",
    );
  } finally {
    await store.close();
    await Promise.all([page.close(), api.close()]);
  }
});

// Roadmap 1.3: the open disagreement is stored on the page as a suspicion, so
// the dashboard can show it, and so a restart neither forgets nor re-announces it.
test("an accusation is stored as a suspicion on the page, and cleared when the probe recovers", async () => {
  let probeDown = true;
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const api = await fakeProvider((_req, res) => {
    res.writeHead(probeDown ? 503 : 200);
    res.end("x");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([
    service("github", page.baseUrl),
    service("github-api", api.baseUrl, { adapter: "http", crossChecks: "github" }),
  ]);

  try {
    await poller.runCycle(cfg);
    const [suspicion] = (await store.getState("github")).suspicions;
    assert.equal(suspicion?.probeId, "github-api");
    assert.equal(suspicion?.status, "major_outage");
    const since = suspicion?.since;

    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    assert.equal((await store.getState("github")).suspicions[0]?.since, since, "a lasting disagreement keeps its start");
    assert.equal((await store.getState("github")).last?.overallStatus, "operational", "the page's own word is untouched");

    probeDown = false;
    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    assert.deepEqual((await store.getState("github")).suspicions, []);
  } finally {
    await store.close();
    await Promise.all([page.close(), api.close()]);
  }
});

test("a restarted poller does not accuse the same page a second time", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const api = await fakeProvider((_req, res) => {
    res.writeHead(503);
    res.end("busy");
  });
  const store = await freshStore();
  const clock = fakeClock();
  const cfg = config([
    service("github", page.baseUrl),
    service("github-api", api.baseUrl, { adapter: "http", crossChecks: "github" }),
  ]);

  try {
    await createPoller({ getAdapter, store, logger: silent, clock }).runCycle(cfg);
    clock.advance(ONE_INTERVAL_MS);
    // A fresh poller over the same store is what a container restart looks like.
    const again = await createPoller({ getAdapter, store, logger: silent, clock }).runCycle(cfg);
    assert.equal(again.changes.filter((change) => change.kind === "silent_outage").length, 0);
  } finally {
    await store.close();
    await Promise.all([page.close(), api.close()]);
  }
});

test("a provider that admits the outage is never accused of hiding it", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("critical"));
  });
  const api = await fakeProvider((_req, res) => {
    res.writeHead(503);
    res.end("busy");
  });
  const store = await freshStore();
  const timer = manualClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock: timer });
  const cfg = config([
    service("github", page.baseUrl),
    service("github-api", api.baseUrl, { adapter: "http", crossChecks: "github" }),
  ]);

  try {
    const cycle = await poller.runCycle(cfg);
    assert.equal(cycle.changes.filter((change) => change.kind === "silent_outage").length, 0);
  } finally {
    await store.close();
    await Promise.all([page.close(), api.close()]);
  }
});

/** An outpost that answers every probe with the same severity (roadmap 1.7). */
async function fakeOutpost(overallStatus: string): Promise<Fake> {
  return fakeProvider((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const { service } = JSON.parse(body) as { service: { id: string } };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: {
            provider: service.id,
            overallStatus,
            activeIncidents: [],
            components: [],
            maintenances: [],
            fetchedAt: new Date().toISOString(),
          },
        }),
      );
    });
  });
}

test("a probe down from here but up from two outposts is kept up, and the note says why", async () => {
  const api = await fakeProvider((_req, res) => {
    res.writeHead(503);
    res.end("busy");
  });
  const [one, two] = await Promise.all([fakeOutpost("operational"), fakeOutpost("operational")]);
  const store = await freshStore();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock: manualClock(),
    outposts: [
      { id: "one", url: one.baseUrl, token: "t" },
      { id: "two", url: two.baseUrl, token: "t" },
    ],
  });

  try {
    const cycle = await poller.runCycle(config([service("api", api.baseUrl, { adapter: "http" })]));
    const result = cycle.results[0];
    assert.equal(result?.status?.overallStatus, "operational");
    assert.match(result?.note ?? "", /overruled by the outposts: here major_outage, one operational, two operational/);
    assert.equal((await store.getState("api")).last?.overallStatus, "operational");
    assert.deepEqual([one.hits, two.hits], [["/probe"], ["/probe"]]);
  } finally {
    await store.close();
    await Promise.all([api.close(), one.close(), two.close()]);
  }
});

test("a status page is never sent to an outpost", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("major"));
  });
  const outpost = await fakeOutpost("operational");
  const store = await freshStore();
  const poller = createPoller({
    getAdapter,
    store,
    logger: silent,
    clock: manualClock(),
    outposts: [{ id: "one", url: outpost.baseUrl, token: "t" }],
  });

  try {
    const cycle = await poller.runCycle(config([service("github", page.baseUrl)]));
    assert.equal(cycle.results[0]?.status?.overallStatus, "partial_outage");
    assert.deepEqual(outpost.hits, []);
  } finally {
    await store.close();
    await Promise.all([page.close(), outpost.close()]);
  }
});

// Roadmap 1.8: a page reading leaves a freshness record behind, written only
// when it moves; a probe leaves none, because a service that stays up is not a
// parser that went blind.
test("a page reading records its freshness, a probe's does not, and an unchanged page costs no write", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const api = await fakeProvider((_req, res) => {
    res.writeHead(200);
    res.end("ok");
  });
  const inner = await freshStore();
  let writes = 0;
  const store: StateStore = {
    ...inner,
    getState: (id) => inner.getState(id),
    setFreshness: async (id, freshness) => {
      writes += 1;
      await inner.setFreshness(id, freshness);
    },
  };
  const clock = fakeClock();
  const poller = createPoller({ getAdapter, store, logger: silent, clock });
  const cfg = config([service("github", page.baseUrl), service("github-api", api.baseUrl, { adapter: "http" })]);

  try {
    await poller.runCycle(cfg);
    const recorded = (await inner.getState("github")).freshness;
    assert.equal(recorded?.changes, 0);
    assert.equal((await inner.getState("github-api")).freshness, null, "a probe keeps no freshness");
    assert.equal(writes, 1);

    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    assert.equal(writes, 1, "the same page read again is not a write");
    assert.deepEqual((await inner.getState("github")).freshness, recorded);
  } finally {
    await inner.close();
    await Promise.all([page.close(), api.close()]);
  }
});

test("a reading that stops looking alive is said once in the log", async () => {
  const page = await fakeProvider((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(summary("none"));
  });
  const store = await freshStore();
  const lines: string[] = [];
  const logger = createLogger("warn", (line) => lines.push(line));
  const clock = fakeClock();
  // Readings stamped on the test's clock rather than the adapter's wall clock,
  // so a week of stillness is crossed by advancing time, not by waiting for it.
  const onClock = (id: string): Adapter => {
    const adapter = getAdapter(id);
    return {
      ...adapter,
      fetchStatus: async (service, ctx) => ({
        ...(await adapter.fetchStatus(service, ctx)),
        fetchedAt: new Date(clock.now()).toISOString(),
      }),
    };
  };
  const poller = createPoller({ getAdapter: onClock, store, logger, clock });
  const cfg = config([service("github", page.baseUrl)]);
  const stale = (): string[] => lines.filter((line) => line.includes("stopped looking alive"));

  try {
    // Seed a lively page whose stillness reaches a week a millisecond after the
    // read just taken, so the next read is the one that crosses it.
    await poller.runCycle(cfg);
    const state = await store.getState("github");
    const lastRead = Date.parse(state.last!.fetchedAt);
    const since = new Date(lastRead - 7 * 24 * 60 * 60_000 + 1).toISOString();
    await store.setFreshness("github", { ...state.freshness!, since, changes: 5, longestStillMs: 60 * 60_000 });

    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    assert.equal(stale().length, 1);
    assert.match(stale()[0]!, /"reason":"unchanged"/);

    clock.advance(ONE_INTERVAL_MS);
    await poller.runCycle(cfg);
    assert.equal(stale().length, 1, "a page still stale is not news");
  } finally {
    await store.close();
    await page.close();
  }
});

/**
 * A page adapter whose answer time the test sets per provider before each
 * cycle — roadmap 1.10's slow-page detection is about nothing else.
 */
function timedPages(latency: Map<string, number>, over: Partial<{ kind: "probe" }> = {}) {
  return () => ({
    id: "stub",
    ...over,
    fetchStatus: async (ref: ServiceRef, ctx: { onRead?: ((read: { latencyMs: number; notModified: boolean }) => void) | undefined }) => {
      ctx.onRead?.({ latencyMs: latency.get(ref.id) ?? 200, notModified: false });
      return {
        provider: ref.id,
        overallStatus: "operational" as const,
        activeIncidents: [],
        components: [],
        maintenances: [],
        fetchedAt: new Date().toISOString(),
      };
    },
  });
}

/** Runs `count` cycles back to back, collecting every change they emit. */
async function cycles(
  poller: ReturnType<typeof createPoller>,
  runtime: RuntimeConfig,
  count: number,
): Promise<string[]> {
  const kinds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const result = await poller.runCycle(runtime, { ignoreSchedule: true });
    kinds.push(...result.changes.map((change) => `${change.kind}:${change.providerId}`));
  }
  return kinds;
}

test("a status page answering far slower than usual is announced once, on its second slow reading", async () => {
  const store = await freshStore();
  const latency = new Map([["github", 200]]);
  const poller = createPoller({ getAdapter: timedPages(latency), store, logger: silent, clock: manualClock() });
  const runtime = config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]);
  try {
    assert.deepEqual(await cycles(poller, runtime, 25), [], "building the band says nothing");
    latency.set("github", 4200);
    assert.deepEqual(await cycles(poller, runtime, 1), [], "one stalled read is not news");
    assert.deepEqual(await cycles(poller, runtime, 1), ["slow_status_page:github"]);
    assert.deepEqual(await cycles(poller, runtime, 3), [], "still slow is the same slow hour");
    latency.set("github", 200);
    await cycles(poller, runtime, 1);
    latency.set("github", 4200);
    assert.deepEqual(await cycles(poller, runtime, 2), ["slow_status_page:github"], "a new slow spell is news again");
  } finally {
    await store.close();
  }
});

test("every page slow in the same cycle is our network, and nobody is accused", async () => {
  const store = await freshStore();
  const latency = new Map([["github", 200], ["slack", 200]]);
  const poller = createPoller({ getAdapter: timedPages(latency), store, logger: silent, clock: manualClock() });
  const runtime = config([
    service("github", "http://127.0.0.1:1", { adapter: "stub" }),
    service("slack", "http://127.0.0.1:1", { adapter: "stub" }),
  ]);
  try {
    await cycles(poller, runtime, 25);
    latency.set("github", 4200);
    latency.set("slack", 4200);
    assert.deepEqual(await cycles(poller, runtime, 3), []);
    // Only one of the two slow: that one is the page in trouble.
    latency.set("slack", 200);
    assert.deepEqual(await cycles(poller, runtime, 2), ["slow_status_page:github"]);
  } finally {
    await store.close();
  }
});

test("a probe's answer time is never judged as a slow status page", async () => {
  const store = await freshStore();
  const latency = new Map([["api", 200]]);
  const poller = createPoller({
    getAdapter: timedPages(latency, { kind: "probe" }),
    store,
    logger: silent,
    clock: manualClock(),
  });
  const runtime = config([service("api", "http://127.0.0.1:1", { adapter: "stub" })]);
  try {
    await cycles(poller, runtime, 25);
    latency.set("api", 4200);
    assert.deepEqual(await cycles(poller, runtime, 3), []);
  } finally {
    await store.close();
  }
});

test("a muted provider's slow page stays quiet", async () => {
  const store = await freshStore();
  const latency = new Map([["github", 200]]);
  const poller = createPoller({ getAdapter: timedPages(latency), store, logger: silent, clock: manualClock() });
  const runtime = config([
    service("github", "http://127.0.0.1:1", { adapter: "stub", mutedUntil: "2999-01-01T00:00:00.000Z" }),
  ]);
  try {
    await cycles(poller, runtime, 25);
    latency.set("github", 4200);
    assert.deepEqual(await cycles(poller, runtime, 3), []);
  } finally {
    await store.close();
  }
});

/**
 * A page that declares one maintenance window the test can move — roadmap 3.3.
 * The window is stated relative to the moment of each read, so "in 90 minutes"
 * stays 90 minutes however long the suite has been running.
 */
function pagesWithWindow(window: { current: { id: string; startsInMinutes: number } | null }) {
  return () => ({
    id: "stub",
    fetchStatus: async (ref: ServiceRef) => {
      const now = Date.now();
      const declared = window.current;
      return {
        provider: ref.id,
        overallStatus: "operational" as const,
        activeIncidents: [],
        components: [],
        maintenances:
          declared === null
            ? []
            : [
                {
                  id: declared.id,
                  name: "Database upgrade",
                  status: "scheduled",
                  startsAt: new Date(now + declared.startsInMinutes * 60_000).toISOString(),
                  endsAt: new Date(now + (declared.startsInMinutes + 30) * 60_000).toISOString(),
                  componentIds: [],
                },
              ],
        fetchedAt: new Date(now).toISOString(),
      };
    },
  });
}

const withNotice = (runtime: RuntimeConfig, over: { enabled?: boolean; leadMinutes?: number } = {}): RuntimeConfig => ({
  ...runtime,
  delivery: {
    ...DELIVERY_DEFAULTS,
    maintenanceNotice: { enabled: true, leadMinutes: 120, ...over },
  },
});

test("a maintenance window inside the lead is announced once, however many cycles see it", async () => {
  const store = await freshStore();
  const window = { current: { id: "mw1", startsInMinutes: 90 } };
  const poller = createPoller({ getAdapter: pagesWithWindow(window), store, logger: silent, clock: manualClock() });
  const runtime = withNotice(config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]));
  try {
    assert.deepEqual(await cycles(poller, runtime, 1), ["maintenance_upcoming:github"]);
    assert.deepEqual(await cycles(poller, runtime, 3), [], "the same window is not news again");
    window.current = { id: "mw2", startsInMinutes: 60 };
    assert.deepEqual(await cycles(poller, runtime, 1), ["maintenance_upcoming:github"], "another window is");
  } finally {
    await store.close();
  }
});

test("a window further away than the lead waits, and is announced when it comes inside", async () => {
  const store = await freshStore();
  const window = { current: { id: "mw1", startsInMinutes: 600 } };
  const poller = createPoller({ getAdapter: pagesWithWindow(window), store, logger: silent, clock: manualClock() });
  const runtime = withNotice(config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]));
  try {
    assert.deepEqual(await cycles(poller, runtime, 2), []);
    window.current = { id: "mw1", startsInMinutes: 100 };
    assert.deepEqual(await cycles(poller, runtime, 1), ["maintenance_upcoming:github"]);
  } finally {
    await store.close();
  }
});

test("the heads-up is off unless the operator asked for it, and a mute covers it", async () => {
  const store = await freshStore();
  const window = { current: { id: "mw1", startsInMinutes: 30 } };
  const poller = createPoller({ getAdapter: pagesWithWindow(window), store, logger: silent, clock: manualClock() });
  const plain = config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]);
  try {
    assert.deepEqual(await cycles(poller, plain, 2), [], "no delivery block at all means off");
    assert.deepEqual(await cycles(poller, withNotice(plain, { enabled: false }), 1), []);
    const muted = withNotice(
      config([service("github", "http://127.0.0.1:1", { adapter: "stub", mutedUntil: "2999-01-01T00:00:00.000Z" })]),
    );
    assert.deepEqual(await cycles(poller, muted, 2), [], "I know, stop telling me");
    // Not spent by the muted cycles: lifting the mute still gets the heads-up.
    assert.deepEqual(await cycles(poller, withNotice(plain), 1), ["maintenance_upcoming:github"]);
  } finally {
    await store.close();
  }
});

/** A page whose overall status and open incidents the test sets before each cycle — roadmap 3.1's ack lifetime. */
function pagesInState(state: { status: "operational" | "major_outage"; incidents: number }) {
  return () => ({
    id: "stub",
    fetchStatus: async (ref: ServiceRef) => ({
      provider: ref.id,
      overallStatus: state.status,
      activeIncidents: Array.from({ length: state.incidents }, (_, index) => ({
        id: `i${index}`,
        name: "Outage",
        impact: "major",
        status: "investigating",
        updatedAt: new Date().toISOString(),
      })),
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    }),
  });
}

test("an acknowledgement lasts exactly as long as the trouble it was given for", async () => {
  const store = await freshStore();
  const acks = new Map<string, { ackedAt: string; ackedBy: string }>();
  const ackStore = {
    acknowledge: async (id: string, by: string, at: string) => !acks.has(id) && (acks.set(id, { ackedAt: at, ackedBy: by }), true),
    getAck: async (id: string) => acks.get(id) ?? null,
    clearAck: async (id: string) => void acks.delete(id),
  };
  const state = { status: "major_outage" as "operational" | "major_outage", incidents: 1 };
  const poller = createPoller({ getAdapter: pagesInState(state), store, logger: silent, clock: manualClock(), acks: ackStore });
  const runtime = config([service("github", "http://127.0.0.1:1", { adapter: "stub" })]);
  try {
    await cycles(poller, runtime, 1);
    await ackStore.acknowledge("github", "web", new Date().toISOString());

    await cycles(poller, runtime, 2);
    assert.ok(acks.has("github"), "still down: still on it");

    state.status = "operational";
    await cycles(poller, runtime, 1);
    assert.ok(acks.has("github"), "an open incident is still trouble, whatever the headline says");

    state.incidents = 0;
    await cycles(poller, runtime, 1);
    assert.equal(acks.has("github"), false, "calm again: the next outage starts from nobody being on it");
  } finally {
    await store.close();
  }
});

test("an acknowledgement is also let go while the provider is muted, where no alert would say it ended", async () => {
  const store = await freshStore();
  const acks = new Map([["github", { ackedAt: "2026-09-01T10:00:00.000Z", ackedBy: "web" }]]);
  const ackStore = {
    acknowledge: async () => false,
    getAck: async (id: string) => acks.get(id) ?? null,
    clearAck: async (id: string) => void acks.delete(id),
  };
  const state = { status: "operational" as "operational" | "major_outage", incidents: 0 };
  const poller = createPoller({ getAdapter: pagesInState(state), store, logger: silent, clock: manualClock(), acks: ackStore });
  const runtime = config([
    service("github", "http://127.0.0.1:1", { adapter: "stub", mutedUntil: "2999-01-01T00:00:00.000Z" }),
  ]);
  try {
    await cycles(poller, runtime, 1);
    assert.equal(acks.size, 0);
  } finally {
    await store.close();
  }
});

/**
 * Stable providers slow down (roadmap 8.5). One fake adapter per provider whose
 * page the test sets by hand, and a clock the test moves one minute at a time,
 * so each case reads as "which minutes was this provider read on".
 */
async function calmRun(opts: {
  ceiling: number;
  minutes: number;
  kind?: "page" | "probe";
  dependsOn?: string[];
  /** What each provider says at a given minute; calm unless it says otherwise. */
  page?: (providerId: string, minute: number) => { indicator: "operational" | "major_outage" };
}): Promise<{ readAt: Record<string, number[]> }> {
  const store = await freshStore();
  const clock = fakeClock();
  let minute = 0;
  const fake = (kind: "page" | "probe"): Adapter => ({
    id: kind,
    kind,
    fetchStatus: async (svc) => ({
      provider: svc.id,
      overallStatus: opts.page?.(svc.id, minute).indicator ?? "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date(clock.now()).toISOString(),
    }),
  });
  const adapters = { page: fake("page"), probe: fake("probe") };
  const poller = createPoller({
    getAdapter: (id) => adapters[id as "page" | "probe"],
    store,
    logger: silent,
    clock,
  });
  const services = [
    service("upstream", "http://upstream.invalid", { adapter: "page" }),
    service("watched", "http://watched.invalid", {
      adapter: opts.kind ?? "page",
      ...(opts.dependsOn === undefined ? {} : { dependsOn: opts.dependsOn }),
    }),
  ];
  const cfg = config(services, { intervalMinutes: 1, calmCeilingMinutes: opts.ceiling });
  const readAt: Record<string, number[]> = { upstream: [], watched: [] };
  try {
    for (minute = 0; minute < opts.minutes; minute++) {
      const cycle = await poller.runCycle(cfg);
      for (const result of cycle.results) readAt[result.providerId]?.push(minute);
      clock.advance(60_000);
    }
  } finally {
    await store.close();
  }
  return { readAt };
}

for (const { name, run, expected } of [
  {
    name: "off by default: a calm provider is read on every tick",
    run: { ceiling: 0, minutes: 12 },
    expected: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  {
    // Three reads at each step: 1 min, then 1.5, then 2.25, then the 3-minute
    // ceiling. On a one-minute tick 1.5 and 2.25 both land on every second
    // minute — the poller's due slack lets 2.25 go at 2 — and 3 on every third.
    name: "slows ×1.5 every three calm reads and stops at the ceiling",
    run: { ceiling: 3, minutes: 24 },
    expected: [0, 1, 2, 4, 6, 8, 10, 12, 14, 17, 20, 23],
  },
  {
    name: "a probe is never slowed: its delay is the operator's own detection",
    run: { ceiling: 3, minutes: 8, kind: "probe" as const },
    expected: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    // Slowed to 1.5 min by minute 4; the page changes at minute 6 and the
    // read that sees it puts the provider straight back on every minute.
    name: "any change puts the provider straight back on its own cadence",
    run: {
      ceiling: 3,
      minutes: 12,
      page: (id: string, minute: number) => ({
        indicator: id === "watched" && minute >= 6 ? ("major_outage" as const) : ("operational" as const),
      }),
    },
    expected: [0, 1, 2, 4, 6, 7, 8, 9, 10, 11],
  },
  {
    // The upstream goes bad at minute 6: the provider built on it is back on
    // every minute from the next tick, though its own page never moved.
    name: "trouble on a provider it runs on puts it back on its own cadence",
    run: {
      ceiling: 3,
      minutes: 12,
      dependsOn: ["upstream"],
      page: (id: string, minute: number) => ({
        indicator: id === "upstream" && minute >= 6 ? ("major_outage" as const) : ("operational" as const),
      }),
    },
    expected: [0, 1, 2, 4, 6, 7, 8, 9, 10, 11],
  },
]) {
  test(`stable providers (8.5): ${name}`, async () => {
    const { readAt } = await calmRun(run);
    assert.deepEqual(readAt.watched, expected);
  });
}

test("stable providers (8.5): the ceiling is never above fifteen minutes, whatever is configured", async () => {
  const { readAt } = await calmRun({ ceiling: 60, minutes: 60 });
  const gaps = readAt.watched.slice(1).map((at, index) => at - (readAt.watched[index] ?? 0));
  assert.ok(Math.max(...gaps) <= 15, `gaps ${gaps.join(",")}`);
});
