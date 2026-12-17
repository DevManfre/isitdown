import { test } from "node:test";
import assert from "node:assert/strict";
import { createDiscordBot, DISCORD_COMMAND_NAME } from "../../src/notifiers/discord.bot.ts";
import { handleMessage } from "../../src/core/chatops/execute.ts";
import type { ChatopsBackend } from "../../src/core/chatops/backend.interface.ts";
import { createLogger } from "../../src/core/logger.ts";
import { discordCommandText } from "../../src/ui/chatops.ts";
import { stubFetch, jsonResponse, type CapturedRequest } from "../helpers/fetchStub.ts";
import { fakeSockets, type FakeChatSocket } from "../helpers/fakeChatSocket.ts";

const BOT_TOKEN = "MTAx.totally-not-a-real.token";
const ALLOWED = "111111111111111111";
const APP_ID = "999";

function fleet(): ChatopsBackend & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listProviders: async () => [
      {
        id: "github",
        name: "GitHub",
        status: "major_outage",
        openIncidents: 1,
        uptime90: 98.5,
        mutedUntil: null,
        underMaintenance: false,
      },
    ],
    history: async () => null,
    mute: async (id, until) => {
      calls.push(`mute:${id}:${until}`);
    },
    unmute: async (id) => {
      calls.push(`unmute:${id}`);
    },
    ack: async (id, by) => {
      calls.push(`ack:${id}:${by}`);
      return { newly: true, by, at: "2026-12-16T10:00:00.000Z" };
    },
  };
}

function discordApi(request: CapturedRequest): Response {
  if (request.url.endsWith("/gateway/bot")) return jsonResponse({ url: "wss://gateway.discord.example" });
  if (request.method === "POST" && request.url.includes("/interactions/")) return new Response(null, { status: 204 });
  return jsonResponse({});
}

const interaction = (over: Record<string, unknown> = {}, typed: string | null = "status") => ({
  op: 0,
  s: 2,
  t: "INTERACTION_CREATE",
  d: {
    id: "int-1",
    application_id: APP_ID,
    type: 2,
    token: "interaction-token",
    channel_id: ALLOWED,
    member: { user: { id: "42", username: "ada" } },
    data: {
      name: DISCORD_COMMAND_NAME,
      ...(typed === null ? {} : { options: [{ name: "command", type: 3, value: typed }] }),
    },
    ...over,
  },
});

const apiCalls = (requests: CapturedRequest[]) =>
  requests.filter((request) => !request.url.endsWith("/gateway/bot")).map((request) => `${request.method} ${new URL(request.url).pathname}`);

async function withBot(
  run: (ctx: {
    socket: FakeChatSocket;
    sockets: ReturnType<typeof fakeSockets>;
    bot: ReturnType<typeof createDiscordBot>;
    backend: ReturnType<typeof fleet>;
    requests: CapturedRequest[];
  }) => Promise<void>,
): Promise<void> {
  const fetch = stubFetch(discordApi);
  const sockets = fakeSockets();
  const backend = fleet();
  const bot = createDiscordBot({
    botToken: BOT_TOKEN,
    allowedChannelIds: [ALLOWED],
    commandText: discordCommandText("en"),
    logger: createLogger("error", () => {}),
    openSocket: sockets.open,
    retryDelayMs: 1,
    onCommand: (text, by) => handleMessage({ backend, locale: "en", text, by, now: new Date("2026-12-16T10:00:00.000Z") }),
  });
  try {
    bot.start();
    const socket = await sockets.next();
    await run({ socket, sockets, bot, backend, requests: fetch.requests });
  } finally {
    bot.stop();
    fetch.restore();
  }
}

test("hello is answered with an identify that asks for no intents", async () => {
  await withBot(async ({ socket, requests }) => {
    assert.equal(socket.url, "wss://gateway.discord.example/?v=10&encoding=json");
    assert.equal(requests[0]?.headers["authorization"], `Bot ${BOT_TOKEN}`);
    socket.deliver({ op: 10, d: { heartbeat_interval: 60_000 } });
    const identify = socket.sent[0] as { op: number; d: { token: string; intents: number } };
    assert.equal(identify.op, 2);
    assert.equal(identify.d.token, BOT_TOKEN);
    assert.equal(identify.d.intents, 0);
  });
});

test("ready registers the one slash command, worded in every catalog", async () => {
  await withBot(async ({ socket, bot, requests }) => {
    socket.deliver({ op: 0, s: 1, t: "READY", d: { application: { id: APP_ID } } });
    await bot.settled();
    const put = requests.find((request) => request.method === "PUT");
    assert.equal(new URL(put?.url ?? "").pathname, `/api/v10/applications/${APP_ID}/commands`);
    const [command] = put?.body as {
      name: string;
      description: string;
      description_localizations: Record<string, string>;
      options: { name: string; required: boolean }[];
    }[];
    assert.equal(command?.name, "isitdown");
    assert.equal(command?.description, "Ask IsItDown about the providers it watches");
    assert.equal(command?.description_localizations["it"], "Chiedi a IsItDown dei provider che osserva");
    assert.ok("pt-BR" in (command?.description_localizations ?? {}), "Discord names Portuguese pt-BR");
    assert.deepEqual(command?.options.map((option) => [option.name, option.required]), [["command", false]]);
  });
});

test("a command from an allowed channel is deferred, run, then answered in place", async () => {
  await withBot(async ({ socket, bot, backend, requests }) => {
    socket.deliver(interaction({}, "mute github 1d"));
    await bot.settled();
    assert.deepEqual(apiCalls(requests), [
      "POST /api/v10/interactions/int-1/interaction-token/callback",
      `PATCH /api/v10/webhooks/${APP_ID}/interaction-token/messages/@original`,
    ]);
    assert.deepEqual(requests.find((request) => request.method === "POST")?.body, { type: 5 });
    assert.deepEqual(backend.calls, ["mute:github:2026-12-17T10:00:00.000Z"]);
    const patch = requests.find((request) => request.method === "PATCH")?.body as { content: string };
    assert.match(patch.content, /GitHub is muted until 2026-12-17 10:00 UTC/);
  });
});

test("the person is named whether discord sends a member or a user", async () => {
  await withBot(async ({ socket, bot, backend }) => {
    socket.deliver(interaction({}, "ack github"));
    socket.deliver(interaction({ id: "int-2", member: undefined, user: { id: "7", username: "grace" } }, "ack github"));
    await bot.settled();
    assert.deepEqual(backend.calls.sort(), ["ack:github:discord:ada", "ack:github:discord:grace"]);
  });
});

test("no option at all answers with the help", async () => {
  await withBot(async ({ socket, bot, requests }) => {
    socket.deliver(interaction({}, null));
    await bot.settled();
    const patch = requests.find((request) => request.method === "PATCH")?.body as { content: string };
    assert.ok(patch.content.startsWith("IsItDown commands"));
  });
});

test("a command from any other channel gets no answer and runs nothing", async () => {
  await withBot(async ({ socket, bot, backend, requests }) => {
    socket.deliver(interaction({ channel_id: "222" }, "mute github 2h"));
    socket.deliver(interaction({ data: { name: "someone-elses" } }));
    await bot.settled();
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(apiCalls(requests), []);
  });
});

test("heartbeats carry the last sequence, and a missed ack drops the zombie connection", async () => {
  await withBot(async ({ socket, sockets }) => {
    socket.deliver({ op: 0, s: 5, t: "SOMETHING_ELSE", d: {} });
    const next = sockets.next();
    socket.deliver({ op: 10, d: { heartbeat_interval: 5 } });
    // First beat goes out; no op 11 comes back, so the next tick closes.
    await next;
    assert.ok(socket.sent.some((frame) => JSON.stringify(frame) === JSON.stringify({ op: 1, d: 5 })));
    assert.equal(socket.closed, true);
  });
});

test("a reconnect request closes the connection and opens a fresh one", async () => {
  await withBot(async ({ socket, sockets }) => {
    const next = sockets.next();
    socket.deliver({ op: 7, d: null });
    assert.equal(socket.closed, true);
    assert.equal((await next).url, "wss://gateway.discord.example/?v=10&encoding=json");
  });
});
