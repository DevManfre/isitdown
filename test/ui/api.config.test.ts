import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import { doctorResponseSchema } from "../../src/cli/doctor/schema.ts";
import { noteInstallEvent } from "../../src/ui/installHealth.ts";

const silent = createLogger("error", () => {});

interface Api {
  runtime: UiRuntime;
  request: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; body: unknown }>;
  close: () => Promise<void>;
}

async function api(env: NodeJS.ProcessEnv = {}): Promise<Api> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-cfg-api-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;

  return {
    runtime,
    request: async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text === "" ? undefined : (JSON.parse(text) as unknown) };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

async function fakeProvider(indicator = "none"): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.url === "/api/v2/summary.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: { indicator }, incidents: [] }));
    } else if (req.url === "/api/v2/incidents.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ incidents: [] }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function fakeComponentsProvider(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const fixture = readFileSync(new URL("../fixtures/statuspage/components-mixed.json", import.meta.url), "utf8");
  const server = createServer((req, res) => {
    if (req.url === "/api/v2/summary.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fixture);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("config returns the services, the polling settings and the channels", async () => {
  const app = await api({ TELEGRAM_BOT_TOKEN: "123:ABC" });
  try {
    const { status, body } = await app.request("GET", "/config");
    assert.equal(status, 200);
    const config = body as {
      services: { id: string }[];
      polling: { intervalMinutes: number };
      channels: { id: string; fields: { name: string; envVar: string; isSet: boolean; optional: boolean }[] }[];
    };
    assert.equal(config.services.length, 3);
    assert.equal(config.polling.intervalMinutes, 3);
    const telegram = config.channels.find((channel) => channel.id === "telegram");
    assert.deepEqual(telegram?.fields[0], {
      name: "botToken",
      envVar: "TELEGRAM_BOT_TOKEN",
      isSet: true,
      optional: false,
    });
  } finally {
    await app.close();
  }
});

test("adding a service returns 201 and it shows up in the config", async () => {
  const provider = await fakeProvider();
  const app = await api();
  try {
    const { status } = await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });
    assert.equal(status, 201);
    const config = (await app.request("GET", "/config")).body as { services: { id: string }[] };
    assert.ok(config.services.some((service) => service.id === "vercel"));
  } finally {
    await app.close();
    await provider.close();
  }
});

test("a new service is polled on the next cycle with no restart", async () => {
  const provider = await fakeProvider("minor");
  const app = await api();
  try {
    await app.request("POST", "/config/services", {
      id: "fake",
      name: "Fake",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });
    await app.request("POST", "/poll");
    assert.equal((await app.runtime.store.getState("fake")).last?.overallStatus, "degraded");
  } finally {
    await app.close();
    await provider.close();
  }
});

test("a duplicate service id is a conflict", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/services", {
      id: "github",
      name: "GitHub again",
      adapter: "statuspage",
      baseUrl: "https://example.com",
    });
    assert.equal(status, 409);
    assert.match((body as { error: { message: string } }).error.message, /github/);
  } finally {
    await app.close();
  }
});

test("an invalid service is a 400 naming the offending field", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/services", {
      id: "bad",
      name: "Bad",
      adapter: "statuspage",
      baseUrl: "not-a-url",
    });
    assert.equal(status, 400);
    assert.match((body as { error: { message: string } }).error.message, /baseUrl/);
  } finally {
    await app.close();
  }
});

test("editing a service applies and an unknown id is a 404", async () => {
  const app = await api();
  try {
    assert.equal((await app.request("PATCH", "/config/services/github", { name: "GH" })).status, 200);
    const config = (await app.request("GET", "/config")).body as { services: { id: string; name: string }[] };
    assert.equal(config.services.find((service) => service.id === "github")?.name, "GH");

    assert.equal((await app.request("PATCH", "/config/services/nope", { name: "x" })).status, 404);
  } finally {
    await app.close();
  }
});

// Roadmap 5.1–5.4: four provider fields, stored, read back and clearable.
test("a runbook, tags, planned mutes and declared windows round-trip and clear with null", async () => {
  const app = await api();
  try {
    const fields = {
      runbook: "## If it is down\nSwitch to the EU mirror.",
      tags: ["critical", "paid"],
      muteSchedules: [{ days: ["tue"], start: "02:00", end: "04:00", timeZone: "Europe/Rome" }],
      maintenanceWindows: [
        { title: "Deploy", startsAt: "2026-12-01T10:00:00.000Z", endsAt: "2026-12-01T11:00:00.000Z" },
      ],
    };
    assert.equal((await app.request("PATCH", "/config/services/github", fields)).status, 200);
    const read = async () =>
      ((await app.request("GET", "/config")).body as { services: Record<string, unknown>[] }).services.find(
        (service) => service["id"] === "github",
      );
    const stored = await read();
    for (const [key, value] of Object.entries(fields)) assert.deepEqual(stored?.[key], value, key);

    const cleared = { runbook: null, tags: null, muteSchedules: null, maintenanceWindows: null };
    assert.equal((await app.request("PATCH", "/config/services/github", cleared)).status, 200);
    const after = await read();
    for (const key of Object.keys(cleared)) assert.equal(after?.[key], undefined, key);

    // A declared window with no end, or a weekly mute with no days, is refused.
    assert.equal(
      (
        await app.request("PATCH", "/config/services/github", {
          maintenanceWindows: [{ title: "x", startsAt: "2026-12-01T10:00:00.000Z" }],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await app.request("PATCH", "/config/services/github", {
          muteSchedules: [{ days: [], start: "02:00", end: "04:00" }],
        })
      ).status,
      400,
    );
  } finally {
    await app.close();
  }
});

// Roadmap 5.5.
test("a bulk edit changes every selected provider, and adds tags rather than replacing them", async () => {
  const app = await api();
  try {
    await app.request("PATCH", "/config/services/github", { tags: ["paid"] });
    const response = await app.request("PATCH", "/config/services", {
      ids: ["github", "cloudflare"],
      patch: { intervalMinutes: 10, group: "edge" },
      addTags: ["critical"],
    });
    assert.equal(response.status, 200);
    const services = (await app.request("GET", "/config")).body as {
      services: { id: string; intervalMinutes?: number; group?: string; tags?: string[] }[];
    };
    const byId = new Map(services.services.map((service) => [service.id, service]));
    assert.deepEqual(byId.get("github")?.tags, ["paid", "critical"]);
    assert.deepEqual(byId.get("cloudflare")?.tags, ["critical"]);
    for (const id of ["github", "cloudflare"]) {
      assert.equal(byId.get(id)?.intervalMinutes, 10);
      assert.equal(byId.get(id)?.group, "edge");
    }
    assert.equal(byId.get("anthropic")?.group, undefined, "an unselected provider is untouched");

    const removed = await app.request("PATCH", "/config/services", { ids: ["github"], removeTags: ["paid"] });
    assert.equal(removed.status, 200);
  } finally {
    await app.close();
  }
});

test("a bulk edit with an unknown id, or a field that is not fleet-wide, writes nothing", async () => {
  const app = await api();
  try {
    const unknown = await app.request("PATCH", "/config/services", {
      ids: ["github", "nope"],
      patch: { group: "edge" },
    });
    assert.equal(unknown.status, 404);
    const config = (await app.request("GET", "/config")).body as { services: { id: string; group?: string }[] };
    assert.equal(config.services.find((service) => service.id === "github")?.group, undefined);

    assert.equal(
      (await app.request("PATCH", "/config/services", { ids: ["github"], patch: { name: "x" } })).status,
      400,
    );
    assert.equal((await app.request("PATCH", "/config/services", { ids: ["github"] })).status, 400);
  } finally {
    await app.close();
  }
});

test("GET /config/services/:id/impact reports what a removal would take", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });

    const { status, body } = await app.request("GET", "/config/services/github/impact");

    assert.equal(status, 200);
    assert.equal((body as { samples: number }).samples, 1);
    assert.equal((body as { incidents: number }).incidents, 0);
  } finally {
    await app.close();
  }
});

test("GET /config/services/:id/impact 404s for a service that is not there", async () => {
  const app = await api();
  try {
    const { status } = await app.request("GET", "/config/services/nope/impact");

    assert.equal(status, 404);
  } finally {
    await app.close();
  }
});

test("removing a service hides it but keeps its history for the restore window", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });
    assert.equal((await app.runtime.store.getRecentSamples("github", 5)).length, 1);

    const removal = await app.request("DELETE", "/config/services/github");
    assert.equal(removal.status, 200);
    const { restoreUntil } = removal.body as { restoreUntil: string };
    // The response has to say when the undo expires, or the dashboard's offer
    // of one is a guess.
    assert.ok(Date.parse(restoreUntil) > Date.now());

    // Gone from the config and from the poll cycle, but nothing was taken yet.
    const config = (await app.request("GET", "/config")).body as {
      services: { id: string }[];
      removed: { id: string; restoreUntil: string }[];
    };
    assert.ok(!config.services.some((service) => service.id === "github"));
    assert.deepEqual(
      config.removed.map((service) => service.id),
      ["github"],
    );
    assert.equal((await app.runtime.store.getRecentSamples("github", 5)).length, 1);

    // A second removal is a 404: the row is already on its way out.
    assert.equal((await app.request("DELETE", "/config/services/github")).status, 404);
  } finally {
    await app.close();
  }
});

test("restoring a removed service puts it back, and an unknown restore is a 404", async () => {
  const app = await api();
  try {
    await app.request("DELETE", "/config/services/github");

    assert.equal((await app.request("POST", "/config/services/github/restore")).status, 200);
    const config = (await app.request("GET", "/config")).body as {
      services: { id: string }[];
      removed: unknown[];
    };
    assert.ok(config.services.some((service) => service.id === "github"));
    assert.deepEqual(config.removed, []);

    assert.equal((await app.request("POST", "/config/services/github/restore")).status, 404);
  } finally {
    await app.close();
  }
});

test("removing a service permanently is what finally takes its history", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });

    assert.equal((await app.request("DELETE", "/config/services/github/permanently")).status, 200);

    assert.deepEqual(await app.runtime.store.getRecentSamples("github", 5), []);
    const config = (await app.request("GET", "/config")).body as { removed: unknown[] };
    assert.deepEqual(config.removed, []);
    assert.equal((await app.request("DELETE", "/config/services/github/permanently")).status, 404);
  } finally {
    await app.close();
  }
});

test("changing the polling interval is reflected in the next config load", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/settings", { intervalMinutes: 10 });
    assert.equal(status, 200);
    assert.equal((body as { polling: { intervalMinutes: number } }).polling.intervalMinutes, 10);
    assert.equal((await app.runtime.configSource.load()).polling.intervalMinutes, 10);
  } finally {
    await app.close();
  }
});

test("an out-of-range polling setting is refused", async () => {
  const app = await api();
  try {
    for (const patch of [{ intervalMinutes: 0 }, { maxRetries: 99 }, { intervalMinutes: 1.5 }]) {
      const { status } = await app.request("PATCH", "/config/settings", patch);
      assert.equal(status, 400, JSON.stringify(patch));
    }
  } finally {
    await app.close();
  }
});

test("a channel can be enabled and its variable name changed", async () => {
  const app = await api({ MY_HOOK: "https://hooks.example/x" });
  try {
    const { status } = await app.request("PATCH", "/config/channels/webhook", {
      enabled: true,
      fields: { urlEnv: "MY_HOOK" },
    });
    assert.equal(status, 200);
    const config = (await app.request("GET", "/config")).body as {
      channels: { id: string; enabled: boolean; fields: { envVar: string; isSet: boolean }[] }[];
    };
    const webhook = config.channels.find((channel) => channel.id === "webhook");
    assert.equal(webhook?.enabled, true);
    assert.deepEqual(webhook?.fields, [
      { name: "url", envVar: "MY_HOOK", isSet: true, optional: false },
      // The signing secret is offered to every installation and set by few:
      // unset, it must read as optional rather than as a broken channel.
      { name: "secret", envVar: "WEBHOOK_SECRET", isSet: false, optional: true },
    ]);
  } finally {
    await app.close();
  }
});

test("the API refuses to accept a literal secret value", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/channels/telegram", {
      fields: { botToken: "123:ABC" },
    });
    assert.equal(status, 400);
    assert.match((body as { error: { message: string } }).error.message, /Env/);

    // And nothing resembling it was stored.
    const stored = JSON.stringify((await app.request("GET", "/config")).body);
    assert.ok(!stored.includes("123:ABC"));
  } finally {
    await app.close();
  }
});

/**
 * Per-channel locale (roadmap 3.20) and template (roadmap 3.15): the two fields
 * on a channel that are not credentials, and the only two the API hands back.
 */
test("a channel's locale and template are stored, read back and clearable", async () => {
  const app = await api();
  try {
    const patched = await app.request("PATCH", "/config/channels/telegram", {
      locale: "it",
      template: "{{provider}} {{severity}}",
    });
    assert.equal(patched.status, 200);
    assert.equal((patched.body as { locale: string }).locale, "it");
    assert.equal((patched.body as { template: string }).template, "{{provider}} {{severity}}");

    // Unlike a credential, these come back: they are preferences, and a field
    // the dashboard can set but never read shows an empty box over a
    // configured channel.
    const read = (await app.request("GET", "/config")).body as {
      channels: { id: string; locale: string; template: string }[];
    };
    const telegram = read.channels.find((channel) => channel.id === "telegram");
    assert.equal(telegram?.locale, "it");
    assert.equal(telegram?.template, "{{provider}} {{severity}}");

    // An empty string is how the dashboard says "back to the default", and it
    // has to leave nothing behind that could later be read as a real value.
    const cleared = await app.request("PATCH", "/config/channels/telegram", { locale: "", template: "" });
    assert.equal((cleared.body as { locale: string }).locale, "");
    assert.equal((cleared.body as { template: string }).template, "");
  } finally {
    await app.close();
  }
});

test("a template naming an unknown token is refused with the token in the message", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/channels/telegram", {
      template: "{{provder}} is down",
    });
    assert.equal(status, 400);
    assert.match((body as { error: { message: string } }).error.message, /\{\{provder\}\}/);
  } finally {
    await app.close();
  }
});

test("a channel's locale never reaches the notifier as a transport setting", async () => {
  const app = await api({ MY_HOOK: "https://hooks.example/x" });
  try {
    await app.request("PATCH", "/config/channels/webhook", {
      enabled: true,
      fields: { urlEnv: "MY_HOOK" },
      locale: "it",
      template: "{{message}}",
    });
    const channel = (await app.runtime.configSource.load()).channels.find(
      (entry) => entry.id === "webhook",
    );
    assert.equal(channel?.locale, "it");
    assert.equal(channel?.template, "{{message}}");
    assert.deepEqual(Object.keys(channel?.settings ?? {}), ["url"]);
  } finally {
    await app.close();
  }
});

test("an unknown channel is a 404", async () => {
  const app = await api();
  try {
    assert.equal((await app.request("PATCH", "/config/channels/pigeon", { enabled: true })).status, 404);
  } finally {
    await app.close();
  }
});

test("testing a service connection reports the status it saw without recording anything", async () => {
  const provider = await fakeProvider("critical");
  const app = await api();
  try {
    await app.request("POST", "/config/services", {
      id: "fake",
      name: "Fake",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });

    // Wait for backfill to settle: poll until sample count is non-zero and stable.
    // applyBackfill writes in one transaction, so stable non-zero = backfill complete.
    const count = () =>
      (
        app.runtime.db
          .prepare("SELECT COUNT(*) AS n FROM status_samples WHERE provider_id = 'fake'")
          .get() as { n: number }
      ).n;
    const deadline = Date.now() + 5000;
    let sampleCount = 0;
    let previousCount = -1;
    while (Date.now() < deadline) {
      sampleCount = count();
      if (sampleCount > 0 && sampleCount === previousCount) {
        break; // Stable non-zero count: backfill settled.
      }
      previousCount = sampleCount;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(sampleCount > 0, "backfill must create samples");

    // Snapshot samples before the test endpoint call.
    const samplesBefore = count();

    const { status, body } = await app.request("POST", "/config/services/fake/test");
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, overallStatus: "major_outage" });

    // Verify the test endpoint itself recorded no new samples — it is diagnostics only.
    const samplesAfter = count();
    assert.equal(samplesAfter, samplesBefore, "test endpoint must not record samples");
    assert.deepEqual(await app.runtime.store.listNotifications(5), []);
    assert.equal((await app.runtime.store.getState("fake")).last, null);
  } finally {
    await app.close();
    await provider.close();
  }
});

test("testing an unreachable service reports the failure rather than throwing", async () => {
  const app = await api();
  try {
    await app.request("POST", "/config/services", {
      id: "dead",
      name: "Dead",
      adapter: "statuspage",
      baseUrl: "http://127.0.0.1:1",
    });
    const { status, body } = await app.request("POST", "/config/services/dead/test");
    assert.equal(status, 200);
    const result = body as { ok: boolean; error: string };
    assert.equal(result.ok, false);
    assert.ok(result.error.length > 0);
  } finally {
    await app.close();
  }
});

test("testing a channel delivers one message and records it", async () => {
  const received: unknown[] = [];
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const { port } = receiver.address() as AddressInfo;

  const app = await api({ WEBHOOK_URL: `http://127.0.0.1:${port}/hook` });
  try {
    await app.request("PATCH", "/config/channels/webhook", { enabled: true });
    const { status, body } = await app.request("POST", "/config/channels/webhook/test");
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true });
    assert.equal(received.length, 1);

    const recorded = await app.runtime.store.listNotifications(5);
    assert.equal(recorded.length, 1, "a test send belongs in the audit trail too");
    assert.equal(recorded[0]?.channel, "webhook");
  } finally {
    await app.close();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  }
});

test("testing a channel whose variable is unset reports why", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/channels/webhook/test");
    assert.equal(status, 200);
    const result = body as { ok: boolean; error: string };
    assert.equal(result.ok, false);
    assert.match(result.error, /WEBHOOK_URL/);
  } finally {
    await app.close();
  }
});

test("preview-components lists a statuspage provider's components", async () => {
  const provider = await fakeComponentsProvider();
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/services/preview-components", {
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });
    assert.equal(status, 200);
    const result = body as { supported: boolean; components: unknown[] };
    assert.equal(result.supported, true);
    assert.equal(result.components.length, 5);
    assert.deepEqual(result.components[0], {
      id: "cmp1",
      name: "API",
      group: "Core Services",
      showcase: true,
      status: "operational",
    });
  } finally {
    await app.close();
    await provider.close();
  }
});

test("preview-components rejects an unknown adapter", async () => {
  const app = await api();
  try {
    const { status } = await app.request("POST", "/config/services/preview-components", {
      adapter: "nope",
      baseUrl: "https://status.example.com",
    });
    assert.equal(status, 400);
  } finally {
    await app.close();
  }
});

test("preview-components reports an unreachable provider as 502", async () => {
  const app = await api();
  try {
    const { status } = await app.request("POST", "/config/services/preview-components", {
      adapter: "statuspage",
      baseUrl: "http://127.0.0.1:1",
    });
    assert.equal(status, 502);
  } finally {
    await app.close();
  }
});

test("preview-read reads an unsaved provider and reports the parsed reading", async () => {
  const provider = await fakeComponentsProvider();
  const app = await api();
  try {
    const before = app.runtime.listAllServices().length;
    const { status, body } = await app.request("POST", "/config/services/preview-read", {
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });
    assert.equal(status, 200, JSON.stringify(body));
    const result = body as { ok: boolean; durationMs: number; status: { overallStatus: string; components: unknown[] } };
    assert.equal(result.ok, true, JSON.stringify(body));
    assert.equal(typeof result.durationMs, "number");
    assert.equal(typeof result.status.overallStatus, "string", "the whole reading comes back, not just a verdict");
    assert.equal(result.status.components.length, 0, "no components selected, none read");

    const scoped = await app.request("POST", "/config/services/preview-read", {
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
      components: [{ id: "cmp1", name: "API" }],
      scopeToComponents: false,
    });
    assert.ok(
      (scoped.body as { status: { components: unknown[] } }).status.components.length > 0,
      "the form's own selection is what is read",
    );
    assert.equal(app.runtime.listAllServices().length, before, "a preview adds nothing");
  } finally {
    await app.close();
    await provider.close();
  }
});

test("preview-read answers an unreadable provider with ok: false, and refuses a bad form with 400", async () => {
  const app = await api();
  try {
    const down = await app.request("POST", "/config/services/preview-read", {
      adapter: "statuspage",
      baseUrl: "http://127.0.0.1:1",
    });
    assert.equal(down.status, 200);
    const result = down.body as { ok: boolean; error: string };
    assert.equal(result.ok, false);
    assert.ok(result.error.length > 0);

    assert.equal((await app.request("POST", "/config/services/preview-read", { adapter: "nope", baseUrl: "https://x.test" })).status, 400);
    assert.equal((await app.request("POST", "/config/services/preview-read", { adapter: "statuspage" })).status, 400);
  } finally {
    await app.close();
  }
});

test("lowering the interval leaves the armed countdown alone rather than pushing it into the past", async () => {
  const app = await api();
  try {
    await app.request("POST", "/poll");
    const before = (await app.request("GET", "/status")).body as { nextPollAt: string | null };

    // The scheduler re-reads the config on its next cycle, by design — so the
    // cycle already on the clock keeps its own deadline. Recomputing the
    // countdown from the new, shorter interval would date it two minutes into
    // the past and leave the dashboard reading "0s" until the real cycle ran.
    await app.request("PATCH", "/config/settings", { intervalMinutes: 1 });
    const after = (await app.request("GET", "/status")).body as { nextPollAt: string | null };

    assert.equal(after.nextPollAt, before.nextPollAt);
    assert.ok(after.nextPollAt !== null && Date.parse(after.nextPollAt) > Date.now());
  } finally {
    await app.close();
  }
});

test("GET /config reports the routing rules and the invalid count", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("GET", "/config");
    assert.equal(status, 200);
    const config = body as { routing: { rules: unknown[]; invalidRules: number } };
    assert.deepEqual(config.routing.rules, [
      { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
    ]);
    assert.equal(config.routing.invalidRules, 0);
  } finally {
    await app.close();
  }
});

test("PUT /config/routing replaces the list and reports it back in order", async () => {
  const app = await api();
  try {
    const rules = [
      { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
      { provider: "*", classes: ["status", "incident"], minSeverity: "major_outage", channels: ["telegram"] },
    ];

    const { status, body } = await app.request("PUT", "/config/routing", { rules });

    assert.equal(status, 200);
    const result = body as { rules: { provider: string }[] };
    assert.deepEqual(
      result.rules.map((rule) => rule.provider),
      ["github", "*"],
    );
  } finally {
    await app.close();
  }
});

test("PUT /config/routing refuses an invalid list and writes nothing", async () => {
  const app = await api();
  try {
    const before = ((await app.request("GET", "/config")).body as { routing: { rules: unknown[] } }).routing.rules;

    const { status, body } = await app.request("PUT", "/config/routing", {
      rules: [{ provider: "*", minSeverity: "critical" }],
    });

    assert.equal(status, 400);
    assert.match((body as { error: { message: string } }).error.message, /minSeverity/);
    const after = ((await app.request("GET", "/config")).body as { routing: { rules: unknown[] } }).routing.rules;
    assert.deepEqual(after, before);
  } finally {
    await app.close();
  }
});

test("PUT /config/routing refuses a rule naming a channel nothing knows about", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PUT", "/config/routing", {
      rules: [{ provider: "*", channels: ["carrier-pigeon"] }],
    });

    assert.equal(status, 400);
    assert.match((body as { error: { message: string } }).error.message, /carrier-pigeon/);
  } finally {
    await app.close();
  }
});

test("PUT /config/routing accepts an empty list", async () => {
  // An operator who deletes every rule gets the catch-all back at load time,
  // not an error at write time: the two are different questions.
  const app = await api();
  try {
    const { status, body } = await app.request("PUT", "/config/routing", { rules: [] });

    assert.equal(status, 200);
    assert.deepEqual((body as { rules: unknown[] }).rules, []);
  } finally {
    await app.close();
  }
});

test("a provider can be given its own poll interval and put back on the global one", async () => {
  const provider = await fakeProvider();
  const app = await api();
  const intervalOf = async (): Promise<number | undefined> => {
    const config = (await app.request("GET", "/config")).body as {
      services: { id: string; intervalMinutes?: number }[];
    };
    return config.services.find((service) => service.id === "vercel")?.intervalMinutes;
  };
  try {
    await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
      intervalMinutes: 60,
    });
    assert.equal(await intervalOf(), 60);

    // Null is the only way to say "back to the global cadence": omitting the
    // field on a patch means "leave it alone".
    const cleared = await app.request("PATCH", "/config/services/vercel", { intervalMinutes: null });
    assert.equal(cleared.status, 200);
    assert.equal(await intervalOf(), undefined);
  } finally {
    await app.close();
    await provider.close();
  }
});

test("a poll interval outside the allowed range is refused", async () => {
  const provider = await fakeProvider();
  const app = await api();
  try {
    const { status, body } = await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
      intervalMinutes: 0,
    });
    assert.equal(status, 400);
    assert.match(JSON.stringify(body), /intervalMinutes/);
  } finally {
    await app.close();
    await provider.close();
  }
});

test("retention is part of the config payload and can be changed", async () => {
  const app = await api();
  try {
    const initial = (await app.request("GET", "/config")).body as { retention: { days: number } };
    assert.equal(initial.retention.days, 120);

    const { status, body } = await app.request("PATCH", "/config/settings", { retentionDays: 365 });
    assert.equal(status, 200);
    assert.equal((body as { retention: { days: number } }).retention.days, 365);

    const reread = (await app.request("GET", "/config")).body as { retention: { days: number } };
    assert.equal(reread.retention.days, 365);
  } finally {
    await app.close();
  }
});

test("an out-of-range retention is refused", async () => {
  const app = await api();
  try {
    for (const patch of [{ retentionDays: 6 }, { retentionDays: 3651 }, { retentionDays: 30.5 }]) {
      const { status } = await app.request("PATCH", "/config/settings", patch);
      assert.equal(status, 400, JSON.stringify(patch));
    }
  } finally {
    await app.close();
  }
});

test("GET /config says how the instance runs — roadmap 10.14", async () => {
  const app = await api({ KUBERNETES_SERVICE_HOST: "10.0.0.1" });
  try {
    const { body } = await app.request("GET", "/config");
    assert.equal((body as { installMethod: unknown }).installMethod, "kubernetes");
  } finally {
    await app.close();
  }
});

test("update check is off by default and reports its status through GET /config", async () => {
  const app = await api();
  try {
    const { body } = await app.request("GET", "/config");
    assert.deepEqual(
      (body as { updateCheck: unknown }).updateCheck,
      { enabled: false, status: "unknown", currentVersion: app.runtime.updateCheck.state().currentVersion, latestVersion: null, checkedAt: null },
    );
  } finally {
    await app.close();
  }
});

test("switching update check on is a settings patch like any other, and nothing else changes", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/settings", { updateCheckEnabled: true });
    assert.equal(status, 200);
    assert.equal((body as { updateCheck: { enabled: boolean } }).updateCheck.enabled, true);

    const reread = (await app.request("GET", "/config")).body as { updateCheck: { enabled: boolean } };
    assert.equal(reread.updateCheck.enabled, true);
  } finally {
    await app.close();
  }
});

test("the update check flag rejects a non-boolean rather than coercing it", async () => {
  const app = await api();
  try {
    const { status } = await app.request("PATCH", "/config/settings", { updateCheckEnabled: "yes" });
    assert.equal(status, 400);
  } finally {
    await app.close();
  }
});

test("the storage report measures the database so a retention choice can be costed", async () => {
  const app = await api();
  try {
    await app.runtime.store.saveStatus({
      provider: "github",
      overallStatus: "operational",
      activeIncidents: [],
      components: [],
      maintenances: [],
      fetchedAt: new Date().toISOString(),
    });

    const { status, body } = await app.request("GET", "/config/storage");
    assert.equal(status, 200);
    const report = body as {
      dbBytes: number;
      sampleCount: number;
      bytesPerSample: number;
      samplesPerDay: number;
    };
    assert.ok(report.dbBytes > 0, "an existing database has a size");
    assert.equal(report.sampleCount, 1);
    assert.ok(report.bytesPerSample > 0);
    // Three seeded providers polled every three minutes.
    assert.equal(report.samplesPerDay, 3 * (1440 / 3));
  } finally {
    await app.close();
  }
});

test("database maintenance checks the file, vacuums it, and reports what it reclaimed", async () => {
  // Roadmap 6.13. Deleted rows leave their pages behind until a vacuum returns
  // them, which is why the storage report never moved after a large prune.
  const app = await api();
  try {
    const insert = app.runtime.db.prepare(
      "INSERT INTO status_samples (provider_id, observed_at, overall_status, ok) VALUES ('github', ?, 'operational', 1)",
    );
    for (let index = 0; index < 1500; index += 1) {
      insert.run(new Date(Date.now() - index * 60_000).toISOString());
    }
    const { body: compact } = await app.request("POST", "/config/storage/maintenance");
    app.runtime.db.prepare("DELETE FROM status_samples").run();
    assert.equal((compact as { ok: boolean }).ok, true);

    const { status, body } = await app.request("POST", "/config/storage/maintenance");
    assert.equal(status, 200);
    const report = body as { ok: boolean; integrity: string; bytesBefore: number; bytesAfter: number; reclaimed: number };
    assert.equal(report.ok, true);
    assert.equal(report.integrity, "ok");
    assert.ok(report.reclaimed > 0, `expected reclaimed bytes, got ${report.reclaimed}`);
    assert.equal(report.reclaimed, report.bytesBefore - report.bytesAfter);

    // And the size the dashboard reports agrees with what the vacuum left.
    const { body: storage } = await app.request("GET", "/config/storage");
    assert.equal((storage as { dbBytes: number }).dbBytes, report.bytesAfter);
  } finally {
    await app.close();
  }
});

test("adaptive polling can be switched off and given its own cadence from the dashboard", async () => {
  // Roadmap 2.3. Both fields travel on the same settings patch as the rest of
  // the engine, and take effect on the next config load — no restart.
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/settings", {
      adaptivePolling: false,
      adaptiveIntervalMinutes: 5,
    });
    assert.equal(status, 200);
    const polling = (body as { polling: { adaptivePolling: boolean; adaptiveIntervalMinutes: number } }).polling;
    assert.equal(polling.adaptivePolling, false);
    assert.equal(polling.adaptiveIntervalMinutes, 5);

    const loaded = (await app.runtime.configSource.load()).polling;
    assert.equal(loaded.adaptivePolling, false);
    assert.equal(loaded.adaptiveIntervalMinutes, 5);

    const config = (await app.request("GET", "/config")).body as {
      polling: { adaptivePolling: boolean; adaptiveIntervalMinutes: number };
    };
    assert.equal(config.polling.adaptivePolling, false);
    assert.equal(config.polling.adaptiveIntervalMinutes, 5);
  } finally {
    await app.close();
  }
});

test("an out-of-range adaptive cadence is refused", async () => {
  const app = await api();
  try {
    for (const patch of [{ adaptiveIntervalMinutes: 0 }, { adaptiveIntervalMinutes: 1441 }, { adaptivePolling: "yes" }]) {
      const { status } = await app.request("PATCH", "/config/settings", patch);
      assert.equal(status, 400, JSON.stringify(patch));
    }
  } finally {
    await app.close();
  }
});

test("a provider can be muted for a while and unmuted early", async () => {
  const provider = await fakeProvider();
  const app = await api();
  const mutedUntilOf = async (): Promise<string | undefined> => {
    const config = (await app.request("GET", "/config")).body as {
      services: { id: string; mutedUntil?: string }[];
    };
    return config.services.find((service) => service.id === "vercel")?.mutedUntil;
  };
  try {
    await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
    });
    const until = new Date(Date.now() + 7_200_000).toISOString();

    assert.equal((await app.request("PATCH", "/config/services/vercel", { mutedUntil: until })).status, 200);
    assert.equal(await mutedUntilOf(), until);
    // The mute has to reach the engine's input, not just the config payload.
    const loaded = (await app.runtime.configSource.load()).services.find((service) => service.id === "vercel");
    assert.equal(loaded?.mutedUntil, until);

    assert.equal((await app.request("PATCH", "/config/services/vercel", { mutedUntil: null })).status, 200);
    assert.equal(await mutedUntilOf(), undefined);
  } finally {
    await app.close();
    await provider.close();
  }
});

test("a mute that has already run out is not reported as one", async () => {
  const provider = await fakeProvider();
  const app = await api();
  try {
    await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: provider.baseUrl,
      mutedUntil: new Date(Date.now() - 60_000).toISOString(),
    });

    const config = (await app.request("GET", "/config")).body as {
      services: { id: string; mutedUntil?: string }[];
    };
    assert.equal(config.services.find((service) => service.id === "vercel")?.mutedUntil, undefined);
  } finally {
    await app.close();
    await provider.close();
  }
});

test("the flap-damping threshold is stored and reaches the next config load", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/settings", { confirmSamples: 3 });

    assert.equal(status, 200);
    assert.equal((body as { polling: { confirmSamples: number } }).polling.confirmSamples, 3);
    assert.equal((await app.runtime.configSource.load()).polling.confirmSamples, 3);
    assert.equal((await app.request("PATCH", "/config/settings", { confirmSamples: 99 })).status, 400);
  } finally {
    await app.close();
  }
});

test("GET /config reports the delivery policy, and an unconfigured one reads as off", async () => {
  const it = await api();
  try {
    const { body } = await it.request("GET", "/config");
    assert.deepEqual((body as { delivery: unknown }).delivery, {
      quietHours: {
        enabled: false,
        start: "23:00",
        end: "07:00",
        timeZone: "auto",
        minSeverity: "major_outage",
      },
      digest: { enabled: false, windowMinutes: 15, immediateFloor: "major_outage" },
      cap: { enabled: false, maxPerHour: 10 },
      updateInPlace: false,
      maintenanceNotice: { enabled: false, leadMinutes: 120 },
      escalation: { enabled: false, afterMinutes: 15, channel: "", minSeverity: "major_outage" },
      channelHealth: { enabled: false, afterFailures: 3 },
      incidentSummary: { enabled: false },
      coalesce: { enabled: false, windowMinutes: 2 },
      knownOutage: { enabled: false },
      report: { enabled: false, frequency: "weekly", channel: "" },
      onCall: { enabled: false, minSeverity: "major_outage", rotation: [], startsOn: "" },
      deliveryTest: { enabled: false },
      attachChart: false,
    });
  } finally {
    await it.close();
  }
});

test("a delivery patch writes only the fields it names, and reaches the engine", async () => {
  const it = await api();
  try {
    const { status, body } = await it.request("PATCH", "/config/settings", {
      delivery: { quietHours: { enabled: true, start: "22:30", timeZone: "Europe/Rome" } },
    });
    assert.equal(status, 200);
    const patched = (body as { delivery: { quietHours: Record<string, unknown> } }).delivery;
    assert.equal(patched.quietHours.enabled, true);
    assert.equal(patched.quietHours.start, "22:30");
    // Untouched, rather than reset to a default by a partial write.
    assert.equal(patched.quietHours.end, "07:00");
    assert.equal(patched.quietHours.minSeverity, "major_outage");

    // And it is the same policy the dispatcher will read on the next cycle,
    // not a second copy assembled by the route.
    const config = await it.runtime.configSource.load();
    assert.equal(config.delivery.quietHours.enabled, true);
    assert.equal(config.delivery.quietHours.timeZone, "Europe/Rome");
  } finally {
    await it.close();
  }
});

test("a delivery patch the schema refuses changes nothing", async () => {
  const it = await api();
  try {
    const { status } = await it.request("PATCH", "/config/settings", {
      delivery: { quietHours: { start: "25:00" } },
    });
    assert.equal(status, 400);
    const config = await it.runtime.configSource.load();
    assert.equal(config.delivery.quietHours.start, "23:00");
  } finally {
    await it.close();
  }
});

test("a digest and a cap survive the round trip through the setting rows", async () => {
  const it = await api();
  try {
    await it.request("PATCH", "/config/settings", {
      delivery: {
        digest: { enabled: true, windowMinutes: 45, immediateFloor: "partial_outage" },
        cap: { enabled: true, maxPerHour: 6 },
        updateInPlace: true,
        maintenanceNotice: { enabled: true, leadMinutes: 45 },
        escalation: { enabled: true, afterMinutes: 20, channel: "pushover", minSeverity: "partial_outage" },
      },
    });

    const config = await it.runtime.configSource.load();
    assert.deepEqual(config.delivery.digest, {
      enabled: true,
      windowMinutes: 45,
      immediateFloor: "partial_outage",
    });
    assert.deepEqual(config.delivery.cap, { enabled: true, maxPerHour: 6 });
    assert.equal(config.delivery.updateInPlace, true);
    assert.deepEqual(config.delivery.maintenanceNotice, { enabled: true, leadMinutes: 45 });
    assert.deepEqual(config.delivery.escalation, {
      enabled: true,
      afterMinutes: 20,
      channel: "pushover",
      minSeverity: "partial_outage",
    });
  } finally {
    await it.close();
  }
});

test("the detect route names the adapter that reads a pasted page, and the base url it wants", async () => {
  const app = await api();
  const provider = await fakeProvider();
  try {
    const { status, body } = await app.request("POST", "/config/services/detect", { url: provider.baseUrl });
    assert.equal(status, 200);
    // `fakeProvider` serves exactly the Statuspage summary document, which is
    // what the detection is reading.
    assert.deepEqual(
      { adapter: (body as { adapter: string }).adapter, baseUrl: (body as { baseUrl: string }).baseUrl },
      { adapter: "statuspage", baseUrl: provider.baseUrl },
    );
  } finally {
    await provider.close();
    await app.close();
  }
});

test("a page no adapter recognises answers 200 with a null adapter, not an error", async () => {
  const app = await api();
  try {
    // Nothing is listening here, so every probe comes back unreachable — the
    // dashboard still asked a fair question and gets an answer it can show.
    const { status, body } = await app.request("POST", "/config/services/detect", { url: "http://192.0.2.1:9" });
    assert.equal(status, 200);
    assert.equal((body as { adapter: string | null }).adapter, null);
  } finally {
    await app.close();
  }
});

test("the detect route refuses a url it cannot parse", async () => {
  const app = await api();
  try {
    assert.equal((await app.request("POST", "/config/services/detect", { url: "not a url" })).status, 400);
    assert.equal((await app.request("POST", "/config/services/detect", {})).status, 400);
  } finally {
    await app.close();
  }
});

test("the catalog is served from the image, and says which entries are already watched", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("GET", "/config/catalog");
    assert.equal(status, 200);
    const providers = (body as { providers: { id: string; adapter: string; baseUrl: string; configured: boolean }[] })
      .providers;
    assert.ok(providers.length > 20, "a menu worth calling a catalog");

    const github = providers.find((entry) => entry.id === "github");
    assert.deepEqual(
      { adapter: github?.adapter, baseUrl: github?.baseUrl },
      { adapter: "statuspage", baseUrl: "https://www.githubstatus.com" },
    );
    // The seeded fleet already watches GitHub, and the row stays in the menu
    // saying so rather than disappearing from it.
    assert.equal(github?.configured, true);
    assert.equal(providers.find((entry) => entry.id === "twitch")?.configured, false);
  } finally {
    await app.close();
  }
});

test("a catalog pick is a service the add route accepts as it stands", async () => {
  const app = await api();
  try {
    const { providers } = (await app.request("GET", "/config/catalog")).body as {
      providers: { id: string; name: string; adapter: string; baseUrl: string; configured: boolean }[];
    };
    const pick = providers.find((entry) => !entry.configured);
    assert.ok(pick !== undefined, "the seeded fleet cannot have taken every catalog id");

    const { status } = await app.request("POST", "/config/services", {
      id: pick.id,
      name: pick.name,
      adapter: pick.adapter,
      baseUrl: pick.baseUrl,
    });

    assert.equal(status, 201, "the menu row travels to the add route unedited");
    assert.equal((await app.request("GET", "/config/catalog")).body !== undefined, true);
    const after = (await app.request("GET", "/config/catalog")).body as {
      providers: { id: string; configured: boolean }[];
    };
    assert.equal(after.providers.find((entry) => entry.id === pick.id)?.configured, true);
  } finally {
    await app.close();
  }
});

test("a provider's group round-trips through the add and patch routes", async () => {
  const app = await api();
  try {
    const added = await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: "https://www.vercel-status.com",
      group: "deploy-path",
    });
    assert.equal(added.status, 201);
    assert.equal((added.body as { group?: string }).group, "deploy-path");

    // Null takes it back out, the way a cleared interval does.
    const patched = await app.request("PATCH", "/config/services/vercel", { group: null });
    assert.equal(patched.status, 200);
    const services = (await app.request("GET", "/config")).body as { services: { id: string; group?: string }[] };
    assert.equal(services.services.find((service) => service.id === "vercel")?.group, undefined);
  } finally {
    await app.close();
  }
});

test("a group name the schema would reject is a 400, not a stored oddity", async () => {
  const app = await api();
  try {
    const { status } = await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: "https://www.vercel-status.com",
      group: "Deploy Path",
    });

    assert.equal(status, 400, "a group is a slug, so a routing rule can name it");
  } finally {
    await app.close();
  }
});

test("a declared JSON mapping is refused at save time, naming what is wrong", async () => {
  const app = await api();
  try {
    const service = (options: Record<string, string>) => ({
      id: "acme",
      name: "Acme",
      adapter: "json",
      baseUrl: "https://status.acme.example",
      enabled: true,
      options,
    });

    // Roadmap 11.1: the moment the operator can still fix it.
    const bad = await app.request("POST", "/config/services", service({ statusPath: "service.state" }));
    assert.equal(bad.status, 400);
    assert.match(JSON.stringify(bad.body), /statusMap/);

    const good = await app.request(
      "POST",
      "/config/services",
      service({ statusPath: "service.state", statusMap: JSON.stringify({ UP: "operational" }) }),
    );
    assert.equal(good.status, 201);

    // And on the way back out: an edit that breaks the mapping is refused too,
    // rather than leaving a provider that saved fine and polls badly.
    const patched = await app.request("PATCH", "/config/services/acme", {
      options: { statusPath: "not a path!", statusMap: JSON.stringify({ UP: "operational" }) },
    });
    assert.equal(patched.status, 400);
    assert.match(JSON.stringify(patched.body), /path like/);
  } finally {
    await app.close();
  }
});

test("a cadence in seconds is taken for a probe and refused for a status page", async () => {
  const app = await api();
  try {
    const page = await app.request("POST", "/config/services", {
      id: "vercel",
      name: "Vercel",
      adapter: "statuspage",
      baseUrl: "https://www.vercel-status.com",
      intervalSeconds: 15,
    });
    assert.equal(page.status, 400);
    assert.match((page.body as { error: { message: string } }).error.message, /only for a probe/);

    const probe = await app.request("POST", "/config/services", {
      id: "api",
      name: "API",
      adapter: "http",
      baseUrl: "https://api.example.com",
      intervalSeconds: 15,
    });
    assert.equal(probe.status, 201);
    assert.equal((probe.body as { intervalSeconds?: number }).intervalSeconds, 15);

    const both = await app.request("POST", "/config/services", {
      id: "api-two",
      name: "API two",
      adapter: "http",
      baseUrl: "https://api.example.com",
      intervalSeconds: 15,
      intervalMinutes: 2,
    });
    assert.equal(both.status, 400);
  } finally {
    await app.close();
  }
});

test("patching one cadence clears the other, and a page cannot be patched onto seconds", async () => {
  const app = await api();
  try {
    await app.request("POST", "/config/services", {
      id: "api",
      name: "API",
      adapter: "http",
      baseUrl: "https://api.example.com",
      intervalMinutes: 2,
    });

    const toSeconds = await app.request("PATCH", "/config/services/api", { intervalSeconds: 20 });
    assert.equal(toSeconds.status, 200);
    assert.equal((toSeconds.body as { intervalSeconds?: number }).intervalSeconds, 20);
    assert.equal((toSeconds.body as { intervalMinutes?: number }).intervalMinutes, undefined);

    const toMinutes = await app.request("PATCH", "/config/services/api", { intervalMinutes: 5 });
    assert.equal((toMinutes.body as { intervalMinutes?: number }).intervalMinutes, 5);
    assert.equal((toMinutes.body as { intervalSeconds?: number }).intervalSeconds, undefined);

    const page = await app.request("PATCH", "/config/services/github", { intervalSeconds: 20 });
    assert.equal(page.status, 400);
  } finally {
    await app.close();
  }
});

// Roadmap 2.3: the dashboard's half of discovery — pasted files in, proposals out.
test("discovery maps pasted files onto the catalog and marks what is already watched", async () => {
  const { request, close } = await api();
  try {
    const { status, body } = await request("POST", "/config/discover", {
      files: [
        { path: "package.json", content: JSON.stringify({ dependencies: { "@aws-sdk/client-s3": "3", openai: "4" } }) },
        { path: ".env", content: "HOOK=https://hooks.nobody-knows.example\n" },
      ],
    });
    assert.equal(status, 200);
    const result = body as {
      providers: { entry: { id: string }; configured: boolean; evidence: { file: string; found: string }[] }[];
      unmatchedHosts: string[];
    };
    assert.deepEqual(result.providers.map((provider) => provider.entry.id).sort(), ["aws", "openai"]);
    assert.ok(result.providers.every((provider) => typeof provider.configured === "boolean"));
    assert.deepEqual(result.unmatchedHosts, ["hooks.nobody-knows.example"]);
    assert.equal((await request("POST", "/config/discover", { files: [] })).status, 400);
  } finally {
    await close();
  }
});

// Roadmap 2.2: off by default, and with nothing downloaded there is nothing to propose.
test("catalog updates are off by default and propose nothing until a signed list arrives", async () => {
  const { request, close } = await api();
  try {
    const config = (await request("GET", "/config")).body as { catalogFeed: { enabled: boolean; source: string } };
    assert.equal(config.catalogFeed.enabled, false);
    assert.equal(config.catalogFeed.source, "bundled");
    assert.deepEqual((await request("GET", "/config/catalog/proposals")).body, { proposals: [] });
    assert.equal((await request("POST", "/config/catalog/proposals/github/dismiss")).status, 404);
  } finally {
    await close();
  }
});

// Roadmap 3.5: recipients.
test("PUT /config/recipients stores the list, and GET /config reads it back in order", async () => {
  const app = await api();
  try {
    const recipients = [
      { id: "alice", name: "Alice", channels: ["telegram", "discord"] },
      { id: "oncall", name: "On-call", channels: ["pagerduty", "slack"] },
    ];
    const { status, body } = await app.request("PUT", "/config/recipients", { recipients });
    assert.equal(status, 200);
    assert.deepEqual(body, { recipients });
    assert.deepEqual(((await app.request("GET", "/config")).body as { recipients: unknown }).recipients, recipients);
    assert.deepEqual((await app.runtime.configSource.load()).recipients, recipients);
  } finally {
    await app.close();
  }
});

test("PUT /config/recipients refuses an unknown channel, a lone channel and a shared one, and writes nothing", async () => {
  const app = await api();
  try {
    await app.request("PUT", "/config/recipients", {
      recipients: [{ id: "alice", name: "Alice", channels: ["telegram", "discord"] }],
    });
    const attempts = [
      [{ id: "bob", name: "Bob", channels: ["telegram", "carrier-pigeon"] }],
      [{ id: "bob", name: "Bob", channels: ["telegram"] }],
      [
        { id: "alice", name: "Alice", channels: ["telegram", "discord"] },
        { id: "bob", name: "Bob", channels: ["slack", "telegram"] },
      ],
    ];
    for (const recipients of attempts) {
      const { status } = await app.request("PUT", "/config/recipients", { recipients });
      assert.equal(status, 400, JSON.stringify(recipients));
    }
    const kept = ((await app.request("GET", "/config")).body as { recipients: { id: string }[] }).recipients;
    assert.deepEqual(kept.map((recipient) => recipient.id), ["alice"]);
  } finally {
    await app.close();
  }
});

// Roadmap 3.4.
test("a delivery patch switches channel health on and sets its threshold", async () => {
  const app = await api();
  try {
    const { status } = await app.request("PATCH", "/config/settings", {
      delivery: { channelHealth: { enabled: true, afterFailures: 5 } },
    });
    assert.equal(status, 200);
    const delivery = ((await app.request("GET", "/config")).body as { delivery: { channelHealth: unknown } }).delivery;
    assert.deepEqual(delivery.channelHealth, { enabled: true, afterFailures: 5 });
    assert.equal(
      (await app.request("PATCH", "/config/settings", { delivery: { channelHealth: { afterFailures: 1 } } })).status,
      400,
      "one failure is a blip, not a broken channel",
    );
  } finally {
    await app.close();
  }
});

// Roadmap 3.10, 3.11, 3.14.
test("a delivery patch sets the shared-failure summary, coalescing and known-outage controls", async () => {
  const app = await api();
  try {
    const { status } = await app.request("PATCH", "/config/settings", {
      delivery: {
        incidentSummary: { enabled: true },
        coalesce: { enabled: true, windowMinutes: 5 },
        knownOutage: { enabled: true },
      },
    });
    assert.equal(status, 200);
    const delivery = (
      (await app.request("GET", "/config")).body as {
        delivery: { incidentSummary: unknown; coalesce: unknown; knownOutage: unknown };
      }
    ).delivery;
    assert.deepEqual(delivery.incidentSummary, { enabled: true });
    assert.deepEqual(delivery.coalesce, { enabled: true, windowMinutes: 5 });
    assert.deepEqual(delivery.knownOutage, { enabled: true });

    await app.request("PATCH", "/config/settings", { delivery: { coalesce: { enabled: false } } });
    const after = ((await app.request("GET", "/config")).body as { delivery: { coalesce: unknown } }).delivery;
    assert.deepEqual(after.coalesce, { enabled: false, windowMinutes: 5 }, "a partial patch leaves the window alone");

    for (const windowMinutes of [0, 61]) {
      assert.equal(
        (await app.request("PATCH", "/config/settings", { delivery: { coalesce: { windowMinutes } } })).status,
        400,
        `${windowMinutes} minutes is outside what a coalescing window can mean`,
      );
    }
  } finally {
    await app.close();
  }
});

// Roadmap 3.12.
test("a delivery patch switches the attached chart on and off", async () => {
  const app = await api();
  try {
    const read = async () =>
      ((await app.request("GET", "/config")).body as { delivery: { attachChart: unknown } }).delivery.attachChart;
    assert.equal((await app.request("PATCH", "/config/settings", { delivery: { attachChart: true } })).status, 200);
    assert.equal(await read(), true);
    await app.request("PATCH", "/config/settings", { delivery: { attachChart: false } });
    assert.equal(await read(), false);
    assert.equal((await app.request("PATCH", "/config/settings", { delivery: { attachChart: "yes" } })).status, 400);
  } finally {
    await app.close();
  }
});

// Roadmap 3.13.
test("a delivery patch sets the periodic report, one field at a time", async () => {
  const app = await api();
  try {
    assert.equal(
      (
        await app.request("PATCH", "/config/settings", {
          delivery: { report: { enabled: true, frequency: "monthly", channel: "slack" } },
        })
      ).status,
      200,
    );
    const read = async () =>
      ((await app.request("GET", "/config")).body as { delivery: { report: unknown } }).delivery.report;
    assert.deepEqual(await read(), { enabled: true, frequency: "monthly", channel: "slack" });

    await app.request("PATCH", "/config/settings", { delivery: { report: { frequency: "weekly" } } });
    assert.deepEqual(await read(), { enabled: true, frequency: "weekly", channel: "slack" });

    assert.equal(
      (await app.request("PATCH", "/config/settings", { delivery: { report: { frequency: "daily" } } })).status,
      400,
      "a daily report is a digest, which already exists",
    );
  } finally {
    await app.close();
  }
});

// Roadmap 3.7.
test("a provider's impact and owner are stored, served, and cleared with null", async () => {
  const app = await api();
  try {
    const [first] = ((await app.request("GET", "/config")).body as { services: { id: string }[] }).services;
    const id = first?.id as string;
    const patched = await app.request("PATCH", `/config/services/${id}`, {
      impact: "deploys blocked, CI stopped",
      owner: "@alice",
    });
    assert.equal(patched.status, 200);
    const read = async () =>
      ((await app.request("GET", "/config")).body as { services: { id: string; impact?: string; owner?: string }[] }).services.find(
        (service) => service.id === id,
      );
    assert.equal((await read())?.impact, "deploys blocked, CI stopped");
    assert.equal((await read())?.owner, "@alice");
    const status = (await app.request("GET", "/status")).body as { providers: { id: string; owner: string | null }[] };
    assert.equal(status.providers.find((provider) => provider.id === id)?.owner, "@alice");

    await app.request("PATCH", `/config/services/${id}`, { impact: null, owner: null });
    assert.equal((await read())?.impact, undefined);
    assert.equal((await read())?.owner, undefined);
    assert.equal((await app.request("PATCH", `/config/services/${id}`, { impact: "x".repeat(201) })).status, 400);
  } finally {
    await app.close();
  }
});

// Roadmap 5.14.
test("a provider's star is stored, served on /config and /status, and cleared with false", async () => {
  const app = await api();
  try {
    const [first] = ((await app.request("GET", "/config")).body as { services: { id: string }[] }).services;
    const id = first?.id as string;
    const favorite = async () =>
      ((await app.request("GET", "/config")).body as { services: { id: string; favorite?: boolean }[] }).services.find(
        (service) => service.id === id,
      )?.favorite;
    const shown = async () =>
      ((await app.request("GET", "/status")).body as { providers: { id: string; favorite?: boolean }[] }).providers.find(
        (provider) => provider.id === id,
      )?.favorite;

    assert.notEqual(await favorite(), true, "a provider nobody starred is not starred");
    assert.equal(await shown(), false, "the dashboard is always told, so it never has to guess");
    assert.equal((await app.request("PATCH", `/config/services/${id}`, { favorite: true })).status, 200);
    assert.equal(await favorite(), true);
    assert.equal(await shown(), true);

    await app.request("PATCH", `/config/services/${id}`, { favorite: false });
    assert.notEqual(await favorite(), true);
    assert.equal(await shown(), false);
    assert.equal((await app.request("PATCH", `/config/services/${id}`, { favorite: "yes" })).status, 400);
  } finally {
    await app.close();
  }
});

// Roadmap 3.15 and 3.16.
test("PATCH /config/settings stores the on-call rotation and the routine test, and GET reads them back", async () => {
  const app = await api();
  try {
    const recipients = [
      { id: "alice", name: "Alice", channels: ["telegram", "discord"] },
      { id: "bob", name: "Bob", channels: ["pagerduty", "slack"] },
    ];
    await app.request("PUT", "/config/recipients", { recipients });
    const delivery = {
      onCall: { enabled: true, minSeverity: "major_outage", rotation: ["alice", "bob"], startsOn: "2026-10-05" },
      deliveryTest: { enabled: true },
    };
    const { status } = await app.request("PATCH", "/config/settings", { delivery });
    assert.equal(status, 200);
    const loaded = (await app.runtime.configSource.load()).delivery;
    assert.deepEqual(loaded.onCall, delivery.onCall);
    assert.deepEqual(loaded.deliveryTest, { enabled: true });
  } finally {
    await app.close();
  }
});

test("PATCH /config/settings refuses a rotation that names an unknown recipient, and writes nothing", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/config/settings", {
      delivery: { onCall: { enabled: true, rotation: ["ghost"] } },
    });
    assert.equal(status, 400);
    assert.match(JSON.stringify(body), /ghost/);
    assert.equal((await app.runtime.configSource.load()).delivery.onCall.enabled, false);
  } finally {
    await app.close();
  }
});

// Roadmap 5.15 and 5.16.
interface Health {
  abandoned: { id: string }[];
  checks: { id: string; state: string }[];
}

const healthState = (health: Health, id: string): string | undefined =>
  health.checks.find((check) => check.id === id)?.state;

test("a fresh installation's health lists no abandoned provider and warns about the housekeeping it has not done", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("GET", "/config/health");
    assert.equal(status, 200);
    const health = body as Health;
    assert.deepEqual(health.abandoned, []);
    assert.equal(healthState(health, "backup"), "warn");
    assert.equal(healthState(health, "retention"), "ok");
  } finally {
    await app.close();
  }
});

test("a channel test that got through turns the channel-test health check green", async () => {
  const receiver = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const { port } = receiver.address() as AddressInfo;
  const app = await api({ WEBHOOK_URL: `http://127.0.0.1:${port}/hook` });
  try {
    await app.request("PATCH", "/config/channels/webhook", { enabled: true });
    let health = (await app.request("GET", "/config/health")).body as Health;
    assert.equal(healthState(health, "channel-test"), "warn");

    await app.request("POST", "/config/channels/webhook/test");
    health = (await app.request("GET", "/config/health")).body as Health;
    assert.equal(healthState(health, "channels"), "ok");
    assert.equal(healthState(health, "channel-test"), "ok");
  } finally {
    await app.close();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  }
});

// Roadmap 12.5: what `isitdown doctor` reads, checked against the CLI's own schema.
test("the doctor report reads delivery, integrity, disk and heartbeat in the shape the CLI validates", async () => {
  const app = await api({ HEARTBEAT_URL: "https://hc-ping.example/abc", WEBHOOK_URL: "http://127.0.0.1:9/hook" });
  try {
    await app.request("PATCH", "/config/channels/webhook", { enabled: true });
    const insert = app.runtime.db.prepare(
      "INSERT INTO notifications (provider_id, channel, kind, text, sent_at, ok, attempts, drill) VALUES ('p', ?, 'status_changed', '', ?, ?, ?, ?)",
    );
    const recent = new Date(Date.now() - 60_000).toISOString();
    insert.run("webhook", "2026-01-01T00:00:00.000Z", 1, 1, 0);
    insert.run("webhook", recent, 1, 1, 1); // a drill's send proves nothing
    insert.run("webhook", recent, 0, 3, 0); // dead letter
    insert.run("webhook", recent, 0, 1, 0); // failed once, not retried: not a dead letter
    insert.run("webhook", recent, 0, 3, 1); // a drill's dead letter is left out
    insert.run("webhook", "2020-01-01T00:00:00.000Z", 0, 3, 0); // outside the day

    const { status, body } = await app.request("GET", "/config/doctor");
    assert.equal(status, 200);
    const report = doctorResponseSchema.parse(body);
    assert.deepEqual(report.channels, [{ id: "webhook", lastOkAt: "2026-01-01T00:00:00.000Z" }]);
    assert.equal(report.deadLetters, 1);
    assert.equal(report.heartbeat, true);
    assert.equal(report.storage.quickCheck, "ok");
    assert.ok(report.storage.dbBytes > 0);
    assert.equal(typeof report.storage.freeBytes, "number");
    assert.equal(report.lastCycleAt, null);
    assert.deepEqual(report.backup, { lastOkAt: null, lastError: null });
  } finally {
    await app.close();
  }
});

test("the doctor report says no heartbeat when none is set, and counts a downloaded backup", async () => {
  const app = await api();
  try {
    const report = doctorResponseSchema.parse((await app.request("GET", "/config/doctor")).body);
    assert.equal(report.heartbeat, false);
    assert.deepEqual(report.channels, []);
    // A backup downloaded from Settings counts, as it does on the installation checklist.
    noteInstallEvent(app.runtime.db, "backup", new Date("2026-12-01T08:00:00.000Z"));
    const after = doctorResponseSchema.parse((await app.request("GET", "/config/doctor")).body);
    assert.deepEqual(after.backup, { lastOkAt: "2026-12-01T08:00:00.000Z", lastError: null });
  } finally {
    await app.close();
  }
});
