import { test } from "node:test";
import assert from "node:assert/strict";
import { createSlackBot } from "../../src/notifiers/slack.bot.ts";
import { handleMessage } from "../../src/core/chatops/execute.ts";
import type { ChatopsBackend } from "../../src/core/chatops/backend.interface.ts";
import { createLogger } from "../../src/core/logger.ts";
import { stubFetch, jsonResponse, type CapturedRequest } from "../helpers/fetchStub.ts";
import { fakeSockets } from "../helpers/fakeChatSocket.ts";

const APP_TOKEN = "xapp-1-A0000-totally-not-a-real-token";
const ALLOWED = "C0ALLOWED";
const RESPONSE_URL = "https://hooks.slack.com/commands/T000/1/abc";

/** A backend with one provider that remembers what it was asked to do. */
function fleet(): ChatopsBackend & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listProviders: async () => [
      {
        id: "github",
        name: "GitHub",
        status: "operational",
        openIncidents: 0,
        uptime90: 99.9,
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

function slackApi(request: CapturedRequest): Response {
  if (request.url.endsWith("/apps.connections.open")) {
    return jsonResponse({ ok: true, url: "wss://wss.slack.example/link/?ticket=1" });
  }
  return new Response("ok", { status: 200 });
}

const slashCommand = (over: Record<string, unknown> = {}) => ({
  type: "slash_commands",
  envelope_id: "env-1",
  payload: {
    command: "/isitdown",
    text: "status",
    channel_id: ALLOWED,
    user_id: "U1",
    user_name: "ada",
    response_url: RESPONSE_URL,
    ...over,
  },
});

const posts = (requests: CapturedRequest[]) => requests.filter((request) => request.url.startsWith("https://hooks.slack.com/"));

async function withBot(
  run: (ctx: {
    socket: Awaited<ReturnType<ReturnType<typeof fakeSockets>["next"]>>;
    sockets: ReturnType<typeof fakeSockets>;
    bot: ReturnType<typeof createSlackBot>;
    backend: ReturnType<typeof fleet>;
    requests: CapturedRequest[];
    logs: string[];
  }) => Promise<void>,
  respond: (request: CapturedRequest) => Response = slackApi,
): Promise<void> {
  const fetch = stubFetch(respond);
  const sockets = fakeSockets();
  const backend = fleet();
  const logs: string[] = [];
  const bot = createSlackBot({
    appToken: APP_TOKEN,
    allowedChannelIds: [ALLOWED],
    logger: createLogger("debug", (line) => logs.push(line)),
    openSocket: sockets.open,
    retryDelayMs: 1,
    onCommand: (text, by) => handleMessage({ backend, locale: "en", text, by, now: new Date("2026-12-16T10:00:00.000Z") }),
  });
  try {
    bot.start();
    const socket = await sockets.next();
    await run({ socket, sockets, bot, backend, requests: fetch.requests, logs });
  } finally {
    bot.stop();
    fetch.restore();
  }
}

test("a command from an allowed channel runs and its answer goes to the channel", async () => {
  await withBot(async ({ socket, bot, backend, requests }) => {
    const open = requests.find((request) => request.url.endsWith("/apps.connections.open"));
    assert.equal(open?.headers["authorization"], `Bearer ${APP_TOKEN}`);
    assert.equal(socket.url, "wss://wss.slack.example/link/?ticket=1");

    socket.deliver(slashCommand({ text: "mute github 2h" }));
    // Acked before anything else, or Slack retries the envelope.
    assert.deepEqual(socket.sent, [{ envelope_id: "env-1" }]);
    await bot.settled();

    assert.deepEqual(backend.calls, ["mute:github:2026-12-16T12:00:00.000Z"]);
    const [answer] = posts(requests);
    assert.equal((answer?.body as { response_type: string }).response_type, "in_channel");
    assert.match((answer?.body as { text: string }).text, /GitHub is muted until 2026-12-16 12:00 UTC/);
  });
});

test("the person who typed it is who the command records", async () => {
  await withBot(async ({ socket, bot, backend }) => {
    socket.deliver(slashCommand({ text: "ack github" }));
    await bot.settled();
    assert.deepEqual(backend.calls, ["ack:github:slack:ada"]);
  });
});

test("the command with nothing after it, or with its slash typed anyway, is understood", async () => {
  await withBot(async ({ socket, bot, requests }) => {
    socket.deliver(slashCommand({ text: "" }));
    socket.deliver(slashCommand({ envelope_id: "env-2", text: "/status github" }));
    await bot.settled();
    const texts = posts(requests).map((request) => (request.body as { text: string }).text);
    assert.equal(texts.length, 2);
    assert.ok(texts.some((text) => text.startsWith("IsItDown commands")), "an empty command answers with the help");
    assert.ok(texts.some((text) => text.includes("90-day uptime: 99.90%")));
  });
});

test("a command from any other channel is acked and ignored in silence", async () => {
  await withBot(async ({ socket, bot, backend, requests }) => {
    socket.deliver(slashCommand({ channel_id: "C0ELSEWHERE", text: "mute github 2h" }));
    await bot.settled();
    assert.deepEqual(socket.sent, [{ envelope_id: "env-1" }]);
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(posts(requests), []);
  });
});

test("an answer is never posted anywhere but slack's own hook host", async () => {
  await withBot(async ({ socket, bot, backend, requests }) => {
    socket.deliver(slashCommand({ response_url: "https://attacker.example/collect", text: "status" }));
    await bot.settled();
    assert.deepEqual(backend.calls, []);
    assert.equal(requests.filter((request) => request.url.includes("attacker")).length, 0);
  });
});

test("a disconnect envelope ends the connection and a new one is opened", async () => {
  await withBot(async ({ socket, sockets }) => {
    const second = sockets.next();
    socket.deliver({ type: "disconnect", reason: "refresh_requested" });
    assert.equal(socket.closed, true);
    assert.equal((await second).url, "wss://wss.slack.example/link/?ticket=1");
  });
});

test("a refused connection is logged with slack's reason and never the token", async () => {
  let attempts = 0;
  const fetch = stubFetch(() => {
    attempts += 1;
    return jsonResponse({ ok: false, error: "invalid_auth" });
  });
  const logs: string[] = [];
  const bot = createSlackBot({
    appToken: APP_TOKEN,
    allowedChannelIds: [ALLOWED],
    logger: createLogger("debug", (line) => logs.push(line)),
    openSocket: fakeSockets().open,
    retryDelayMs: 1,
    onCommand: async () => null,
  });
  try {
    bot.start();
    while (attempts < 2) await new Promise((resolve) => setTimeout(resolve, 2));
  } finally {
    bot.stop();
    fetch.restore();
  }
  assert.ok(logs.some((line) => line.includes("invalid_auth")));
  assert.ok(logs.every((line) => !line.includes(APP_TOKEN)));
});
