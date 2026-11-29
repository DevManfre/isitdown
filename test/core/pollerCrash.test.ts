import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPoller, staggerOffsetMs } from "../../src/core/poller.ts";
import { createLogger } from "../../src/core/logger.ts";
import { getAdapter } from "../../src/adapters/index.ts";
import { createFileStateStore } from "../../src/light/fileStateStore.ts";
import { manualClock } from "../helpers/manualClock.ts";
import { CATCH_ALL_RULE } from "../../src/core/routing.ts";
import type { RuntimeConfig, ServiceDefinition } from "../../src/core/configSource.interface.ts";
import type { StateStore } from "../../src/core/stateStore.interface.ts";

const logs: { message: string; fields: unknown }[] = [];
const recording = createLogger("error", (line: string) => {
  logs.push({ message: line, fields: undefined });
});

const service = (id: string): ServiceDefinition => ({ id, name: id, adapter: "statuspage", baseUrl: "http://127.0.0.1:1", enabled: true, components: [] });

const config = (services: ServiceDefinition[]): RuntimeConfig => ({
  polling: {
    intervalMinutes: 3,
    requestTimeoutSeconds: 1,
    maxRetries: 1,
    failureThreshold: 5,
    adaptivePolling: true,
    adaptiveIntervalMinutes: 1,
    confirmSamples: 1,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  },
  locale: "en",
  services,
  channels: [],
  rules: [CATCH_ALL_RULE],
});

test("a cadence of zero has no stagger budget, so the offset is zero", () => {
  assert.equal(staggerOffsetMs("github", 0), 0);
  assert.ok(staggerOffsetMs("github", 3) > 0 || staggerOffsetMs("cloudflare", 3) > 0);
});

test("a store that throws loses one provider's cycle, never the cycle, and the result says why", async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-poller-crash-"));
  const real = await createFileStateStore(join(dir, "state.json"));
  const broken: StateStore = {
    ...real,
    getState: async (id: string) => {
      if (id === "boom-error") throw new Error("disk on fire");
      if (id === "boom-string") throw "plain string";
      return real.getState(id);
    },
  };
  const poller = createPoller({ getAdapter, store: broken, logger: recording, clock: manualClock() });
  try {
    const cycle = await poller.runCycle(config([service("boom-error"), service("boom-string")]));
    const byId = new Map(cycle.results.map((result) => [result.providerId, result]));
    assert.equal(byId.get("boom-error")?.ok, false);
    assert.equal(byId.get("boom-error")?.error, "disk on fire");
    assert.equal(byId.get("boom-error")?.attempts, 0);
    assert.equal(byId.get("boom-string")?.error, "plain string");
    assert.deepEqual(cycle.changes, []);
    assert.ok(logs.some((entry) => entry.message.includes("crashed unexpectedly")));
  } finally {
    await real.close();
  }
});
