import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChannelTopics, readTopicTargets, topicText, TOPIC_GAP_MS } from "../../src/notifiers/channelTopic.ts";
import type { ChannelConfig, ServiceDefinition } from "../../src/core/configSource.interface.ts";
import { createLogger } from "../../src/core/logger.ts";
import type { OverallStatus } from "../../src/core/types.ts";
import { buildLightRuntime } from "../../src/light/runtime.ts";
import { withServer } from "../helpers/localServer.ts";

/** Roadmap 7.12: the fleet's state as a Slack or Discord channel topic. */

const DISCORD = { app: "discord", token: "s3cret", channelId: "111" } as const;
const SLACK = { app: "slack", token: "s3cret", channelId: "C1" } as const;

interface Call {
  url: string;
  method: string;
  authorization: string;
  body: Record<string, string>;
}

/** Records every request to the two APIs and answers with `answer`; anything else goes through. */
function stubApis(context: TestContext, answer: () => Response = () => Response.json({ ok: true })): Call[] {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  context.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/^https:\/\/(slack|discord)\.com\//.test(url)) return real(input, init);
    calls.push({
      url,
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization") ?? "",
      body: JSON.parse(String(init?.body)) as Record<string, string>,
    });
    return answer();
  });
  return calls;
}

function fleet(statuses: Record<string, OverallStatus | null>, channels: ChannelConfig[] = []) {
  const services = Object.keys(statuses).map(
    (id): ServiceDefinition => ({
      id,
      name: id,
      adapter: "statuspage",
      baseUrl: "https://status.example.com",
      enabled: true,
      components: [],
      scopeToComponents: false,
    }),
  );
  return {
    statuses,
    config: { services, channels, locale: "en" },
    store: {
      getState: async (id: string) =>
        ({ last: statuses[id] == null ? null : { overallStatus: statuses[id] } }) as never,
    },
  };
}

function rig(target: typeof DISCORD | typeof SLACK) {
  const lines: string[] = [];
  const clock = { now: 1_000_000 };
  const topics = createChannelTopics([target], createLogger("info", (line) => lines.push(line)), () => clock.now);
  const cycle = async (world: ReturnType<typeof fleet>, afterMs = 0): Promise<void> => {
    clock.now += afterMs;
    topics.sync(world.config, world.store);
    await topics.settled();
  };
  return { lines, cycle };
}

test("readTopicTargets: a channel is the opt-in, and one with no token is refused", () => {
  assert.deepEqual(readTopicTargets({ SLACK_BOT_TOKEN: "x", DISCORD_BOT_TOKEN: "y" }), []);
  assert.deepEqual(
    readTopicTargets({
      SLACK_BOT_TOKEN: "x",
      SLACK_TOPIC_CHANNEL_ID: " C1 ",
      DISCORD_BOT_TOKEN: "y",
      DISCORD_TOPIC_CHANNEL_ID: "111",
    }),
    [
      { app: "slack", token: "x", channelId: "C1" },
      { app: "discord", token: "y", channelId: "111" },
    ],
  );
  assert.throws(() => readTopicTargets({ SLACK_TOPIC_CHANNEL_ID: "C1" }), /SLACK_BOT_TOKEN is not/);
  assert.throws(() => readTopicTargets({ DISCORD_TOPIC_CHANNEL_ID: "1" }), /DISCORD_BOT_TOKEN is not/);
});

for (const [name, readings, locale, max, expected] of [
  ["nothing read yet", [], "en", 250, null],
  ["all fine", [["GitHub", "operational"], ["npm", "operational"]], "en", 250, "🟢 All 2 provider(s) are operational."],
  [
    "worst first, unreadable last",
    [["npm", "unknown"], ["Cloudflare", "degraded"], ["Sentry", "operational"], ["GitHub", "major_outage"]],
    "en",
    250,
    "🔴 GitHub: Major outage · 🟡 Cloudflare: Degraded · ⚪ npm: Unknown",
  ],
  ["too long counts the rest", [["GitHub", "degraded"], ["npm", "degraded"], ["AWS", "degraded"]], "en", 32, "🟡 GitHub: Degraded · +2"],
] as const) {
  test(`topicText: ${name}`, () => {
    assert.equal(topicText(readings.map(([id, status]) => ({ name: id, status })), locale, max), expected);
  });
}

test("discord: the topic is patched on the channel, and an unchanged fleet is not written again", async (context) => {
  const calls = stubApis(context);
  const { cycle } = rig(DISCORD);
  const world = fleet({ GitHub: "major_outage" });
  await cycle(world);
  await cycle(world, TOPIC_GAP_MS);
  assert.deepEqual(calls, [
    {
      url: "https://discord.com/api/v10/channels/111",
      method: "PATCH",
      authorization: "Bot s3cret",
      body: { topic: "🔴 GitHub: Major outage" },
    },
  ]);
});

test("changes close together become one write, with the state they ended on", async (context) => {
  const calls = stubApis(context);
  const { cycle } = rig(DISCORD);
  const world = fleet({ GitHub: "operational" });
  await cycle(world);
  for (const status of ["degraded", "major_outage", "partial_outage"] as const) {
    world.statuses["GitHub"] = status;
    await cycle(world, 60_000);
  }
  assert.equal(calls.length, 1, "all three fell inside the gap");
  await cycle(world, TOPIC_GAP_MS);
  assert.deepEqual(calls.map((call) => call.body["topic"]), [
    "🟢 All 1 provider(s) are operational.",
    "🟠 GitHub: Partial outage",
  ]);
});

test("a fleet that never stops moving is written twice in ten minutes at most", async (context) => {
  const calls = stubApis(context);
  const { cycle } = rig(DISCORD);
  const world = fleet({ GitHub: "operational" });
  for (let minute = 0; minute < 10; minute += 1) {
    world.statuses["GitHub"] = minute % 2 === 0 ? "degraded" : "major_outage";
    await cycle(world, minute === 0 ? 0 : 60_000);
  }
  assert.equal(calls.length, 2);
});

test("a 429 is obeyed past the gap, warned about once, and the token stays out of the log", async (context) => {
  const calls = stubApis(context, () => new Response("{}", { status: 429, headers: { "retry-after": "900" } }));
  const { cycle, lines } = rig(DISCORD);
  const world = fleet({ GitHub: "degraded" });
  await cycle(world);
  await cycle(world, TOPIC_GAP_MS);
  assert.equal(calls.length, 1, "still inside Retry-After");
  await cycle(world, 600_000);
  assert.equal(calls.length, 2);
  assert.equal(lines.filter((line) => line.includes("channel topic not updated")).length, 1);
  assert.ok(lines.every((line) => !line.includes("s3cret")));
});

test("slack: the topic is written in the slack channel's own language", async (context) => {
  const calls = stubApis(context);
  const { cycle } = rig(SLACK);
  await cycle(fleet({ GitHub: "major_outage" }, [{ id: "slack", enabled: true, settings: {}, locale: "it" }]));
  assert.equal(calls[0]?.url, "https://slack.com/api/conversations.setTopic");
  assert.equal(calls[0]?.authorization, "Bearer s3cret");
  assert.equal(calls[0]?.body["channel"], "C1");
  assert.match(calls[0]?.body["topic"] ?? "", /^🔴 GitHub: (?!Major outage)/);
});

test("slack: a refusal inside a 200 is a failure that names Slack's reason, and is retried", async (context) => {
  const calls = stubApis(context, () => Response.json({ ok: false, error: "not_in_channel" }));
  const { cycle, lines } = rig(SLACK);
  const world = fleet({ GitHub: "degraded" });
  await cycle(world);
  await cycle(world, TOPIC_GAP_MS);
  assert.equal(calls.length, 2);
  assert.ok(lines.some((line) => line.includes("not_in_channel")));
});

test("Light: a cycle writes the topic", async (context) => {
  const calls = stubApis(context);
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: { indicator: "critical" }, incidents: [] }));
    },
    async (base) => {
      const dir = await mkdtemp(join(tmpdir(), "isitdown-topic-"));
      const configPath = join(dir, "config.yml");
      await writeFile(configPath, `services:\n  - { id: fake, name: Fake, adapter: statuspage, baseUrl: "${base}" }\n`);
      const runtime = await buildLightRuntime({
        configPath,
        dataPath: join(dir, "state.json"),
        env: { DISCORD_BOT_TOKEN: "t", DISCORD_TOPIC_CHANNEL_ID: "111" },
        logger: createLogger("error", () => {}),
        watchConfig: false,
      });
      await runtime.scheduler.triggerNow();
      await runtime.close();
    },
  );
  assert.deepEqual(calls.map((call) => call.body["topic"]), ["🔴 Fake: Major outage"]);
});
