import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKumaPush, readKumaPush, type KumaPushMap } from "../../src/core/kumaPush.ts";
import { createLogger } from "../../src/core/logger.ts";
import type { ServiceDefinition } from "../../src/core/configSource.interface.ts";
import type { NormalizedStatus, OverallStatus } from "../../src/core/types.ts";
import { buildLightRuntime } from "../../src/light/runtime.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { insertService } from "../../src/ui/dbServices.ts";
import { configureOutbound } from "../../src/core/outboundPolicy.ts";
import { withDeadServer, withServer } from "../helpers/localServer.ts";

/** Roadmap 7.13: the fleet mirrored into Uptime Kuma's push monitors. */

const silent = createLogger("error", () => {});

interface Beat {
  token: string;
  status: string | null;
  msg: string | null;
  ping: string | null;
}

/** An Uptime Kuma stand-in: records every beat, answers as Kuma does. */
async function withKuma(run: (base: string, beats: Beat[]) => Promise<void>, status = 200): Promise<void> {
  const beats: Beat[] = [];
  await withServer(
    (req, res) => {
      const url = new URL(req.url ?? "", "http://kuma");
      beats.push({
        token: url.pathname.replace("/api/push/", ""),
        status: url.searchParams.get("status"),
        msg: url.searchParams.get("msg"),
        ping: url.searchParams.get("ping"),
      });
      res.writeHead(status, { "content-type": "application/json" });
      res.end('{"ok":true}');
    },
    (base) => run(base, beats),
  );
}

const service = (id: string, extra: Partial<ServiceDefinition> = {}): ServiceDefinition => ({
  id,
  name: id.toUpperCase(),
  adapter: "statuspage",
  baseUrl: "https://status.example.com",
  enabled: true,
  components: [],
  scopeToComponents: false,
  ...extra,
});

function storeOf(statuses: Record<string, OverallStatus | null>, incident = "") {
  return {
    getState: async (id: string) =>
      ({
        last:
          statuses[id] == null
            ? null
            : ({
                provider: id,
                overallStatus: statuses[id],
                activeIncidents: incident === "" ? [] : [{ id: "i", name: incident, impact: "", status: "", updatedAt: "" }],
                components: [],
                maintenances: [],
                fetchedAt: "",
              } as unknown as NormalizedStatus),
      }) as never,
  };
}

async function beat(opts: {
  map: KumaPushMap;
  services: ServiceDefinition[];
  statuses: Record<string, OverallStatus | null>;
  incident?: string;
  latencyMs?: number;
  locale?: string;
}): Promise<void> {
  const kuma = createKumaPush(silent);
  kuma.sync(
    opts.map,
    { services: opts.services, locale: opts.locale ?? "en" },
    storeOf(opts.statuses, opts.incident),
    { results: opts.services.map(({ id }) => ({ providerId: id, ok: true, attempts: 1, durationMs: 1, latencyMs: opts.latencyMs })) },
  );
  await kuma.settled();
}

test("readKumaPush: nothing set is no mirror", () => {
  assert.equal(readKumaPush({}), undefined);
  assert.equal(readKumaPush({ KUMA_PUSH: " \n" }), undefined);
});

test("readKumaPush: pairs split on commas and newlines, the URL's own = signs kept", () => {
  assert.deepEqual(
    readKumaPush({ KUMA_PUSH: "github=http://kuma:3001/api/push/aa?status=up&msg=OK&ping=,\n*=https://k.example/base/api/push/bb" }),
    { github: "http://kuma:3001/api/push/aa?status=up&msg=OK&ping=", "*": "https://k.example/base/api/push/bb" },
  );
});

test("readKumaPush: a value that cannot work is refused without repeating the URL", () => {
  for (const [value, expected] of [
    ["http://kuma/api/push/s3cret", /entry 1 is not target=url/],
    ["github=http://kuma/s3cret", /github: must be an Uptime Kuma push URL/],
    ["github=ftp://kuma/api/push/s3cret", /github: must be/],
    ["github#api=http://kuma/api/push/s3cret", /component/],
    ["a=http://k/api/push/s3cret,a=http://k/api/push/s3cret", /a is listed twice/],
  ] as const) {
    assert.throws(
      () => readKumaPush({ KUMA_PUSH: value }),
      (error: Error) => expected.test(error.message) && !error.message.includes("s3cret"),
      value,
    );
  }
});

for (const [status, up] of [
  ["operational", "up"],
  ["degraded", "up"],
  ["partial_outage", "down"],
  ["major_outage", "down"],
] as const) {
  test(`a ${status} provider is told to Kuma as ${up}`, async () => {
    await withKuma(async (base, beats) => {
      await beat({ map: { github: `${base}/api/push/t` }, services: [service("github")], statuses: { github: status } });
      assert.equal(beats.length, 1);
      assert.equal(beats[0]?.status, up);
    });
  });
}

test("the message carries the status and the incident, the ping the page's answer time", async () => {
  await withKuma(async (base, beats) => {
    await beat({
      // The URL as Kuma's own page offers it: its query is replaced, not added to.
      map: { github: `${base}/api/push/t?status=up&msg=OK&ping=` },
      services: [service("github")],
      statuses: { github: "major_outage" },
      incident: "API & webhooks",
      latencyMs: 123.6,
    });
    assert.deepEqual(beats, [{ token: "t", status: "down", msg: "Major outage — API & webhooks", ping: "124" }]);
  });
});

test("no reading, or an unknown one, sends no beat: Kuma's own silence alarm says it", async () => {
  await withKuma(async (base, beats) => {
    await beat({
      map: { a: `${base}/api/push/a`, b: `${base}/api/push/b` },
      services: [service("a"), service("b")],
      statuses: { a: null, b: "unknown" },
    });
    assert.deepEqual(beats, []);
  });
});

test("tag, group and * monitors are down when any provider they cover is, and name it", async () => {
  await withKuma(async (base, beats) => {
    await beat({
      map: { "tag:critical": `${base}/api/push/tag`, "group:infra": `${base}/api/push/group`, "*": `${base}/api/push/all` },
      services: [
        service("github", { tags: ["critical"] }),
        service("aws", { group: "infra" }),
        service("spare", { enabled: false, tags: ["critical"] }),
      ],
      statuses: { github: "operational", aws: "partial_outage", spare: "major_outage" },
    });
    const by = Object.fromEntries(beats.map((entry) => [entry.token, entry]));
    assert.equal(by["tag"]?.status, "up", "the provider that is down is not critical, and a disabled one does not count");
    assert.equal(by["group"]?.status, "down");
    assert.equal(by["all"]?.status, "down");
    assert.equal(by["all"]?.msg, "AWS: Partial outage");
  });
});

test("sync returns before Kuma answers, and an unreachable Kuma warns once without its token", async () => {
  await withDeadServer(async (dead) => {
    const lines: string[] = [];
    const kuma = createKumaPush(createLogger("info", (line) => lines.push(line)));
    const args = [
      { github: `${dead}/api/push/s3cret` },
      { services: [service("github")], locale: "en" },
      storeOf({ github: "operational" }),
      { results: [] },
    ] as const;
    for (let cycle = 0; cycle < 3; cycle++) {
      assert.equal(kuma.sync(...args), undefined);
      await kuma.settled();
    }
    assert.equal(lines.filter((line) => line.includes("uptime kuma push failed")).length, 1);
    assert.ok(lines.every((line) => !line.includes("s3cret")));
  });
});

test("a target no enabled provider answers to is warned about once", async () => {
  const lines: string[] = [];
  const kuma = createKumaPush(createLogger("info", (line) => lines.push(line)));
  for (let cycle = 0; cycle < 2; cycle++) {
    kuma.sync({ gihtub: "http://kuma/api/push/t" }, { services: [service("github")], locale: "en" }, storeOf({}), { results: [] });
  }
  await kuma.settled();
  assert.equal(lines.filter((line) => line.includes("gihtub")).length, 1);
});

/** Kuma and the provider's status page on one server. */
async function withWorld(run: (base: string, pushes: string[]) => Promise<void>): Promise<void> {
  const pushes: string[] = [];
  await withServer((req, res) => {
    if (req.url?.startsWith("/api/push/") === true) pushes.push(req.url);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: { indicator: "none" }, incidents: [] }));
  }, (base) => run(base, pushes));
}

test("Light: every cycle beats, whether or not anything changed, and config.yml wins over KUMA_PUSH", async () => {
  await withWorld(async (base, pushes) => {
    const dir = await mkdtemp(join(tmpdir(), "isitdown-kuma-"));
    const configPath = join(dir, "config.yml");
    await writeFile(
      configPath,
      `services:\n  - { id: fake, name: Fake, adapter: statuspage, baseUrl: "${base}" }\nkumaPush:\n  fake: \${KUMA_FAKE}\n`,
    );
    const runtime = await buildLightRuntime({
      configPath,
      dataPath: join(dir, "state.json"),
      env: { KUMA_FAKE: `${base}/api/push/file`, KUMA_PUSH: `fake=${base}/api/push/env` },
      logger: silent,
      watchConfig: false,
    });
    await runtime.scheduler.triggerNow();
    await runtime.scheduler.triggerNow();
    await runtime.close();
    assert.equal(pushes.length, 2);
    assert.ok(pushes.every((url) => url.startsWith("/api/push/file?status=up")));
  });
});

test("UI: KUMA_PUSH beats after a cycle", async () => {
  await withWorld(async (base, pushes) => {
    configureOutbound({ allow: ["127.0.0.1"] });
    const runtime = await buildUiRuntime({
      dbPath: ":memory:",
      env: { KUMA_PUSH: `fake=${base}/api/push/env` },
      logger: silent,
      seedProviders: false,
    });
    insertService(runtime.db, service("fake", { baseUrl: base }));
    await runtime.scheduler.triggerNow();
    await runtime.close();
    assert.equal(pushes.length, 1);
    assert.match(pushes[0] ?? "", /^\/api\/push\/env\?status=up/);
  });
});
