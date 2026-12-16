import { z } from "zod";
import type { Logger } from "../core/logger.ts";
import { openWebSocket, pause, toCommandText, type ChatSocket, type OpenChatSocket } from "./chatSocket.ts";

/**
 * The inbound half of a Slack app — roadmap 7.10.
 *
 * Socket Mode rather than a request URL: Slack hands each slash command down a
 * WebSocket this process opened, so the instance takes commands from behind a
 * router with nothing forwarded, the same bargain the Telegram bot's long poll
 * makes. Transport only, like `telegram.bot.ts`: what the words mean is
 * `src/core/chatops`, on the far side of `onCommand`.
 */

const API_TIMEOUT_MS = 15_000;
/** After a connection fails or ends, before opening the next one. */
const RETRY_DELAY_MS = 5_000;

const openSchema = z.object({
  ok: z.boolean(),
  url: z.string().optional(),
  error: z.string().optional(),
});

const envelopeSchema = z.object({
  type: z.string(),
  envelope_id: z.string().optional(),
  payload: z.unknown().optional(),
});

const slashCommandSchema = z.object({
  text: z.string().optional(),
  channel_id: z.string(),
  user_id: z.string().optional(),
  user_name: z.string().optional(),
  response_url: z.string(),
});

/**
 * Only Slack's own hook host gets the answer. The URL arrives over a socket
 * only Slack can talk on, so this is belt and braces — but the cost of the
 * belt is one line, and the alternative is a process that POSTs the fleet's
 * status wherever a string tells it to.
 */
function isSlackResponseUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "hooks.slack.com";
  } catch {
    return false;
  }
}

export interface SlackBotOptions {
  /** The app-level token (`xapp-…`) with `connections:write`: the only one Socket Mode needs. */
  appToken: string;
  /**
   * The channels whose commands are answered, by id (`C…`, or `D…` for a
   * direct message). The Telegram bot's model: the channel is trusted because
   * the operator listed it, and anything typed elsewhere is ignored in silence.
   */
  allowedChannelIds: string[];
  onCommand: (text: string, by: string) => Promise<string | null>;
  logger: Logger;
  openSocket?: OpenChatSocket | undefined;
  /** Pause between connections; tests shorten it. */
  retryDelayMs?: number | undefined;
}

export interface SlackBot {
  start(): void;
  stop(): void;
  /** Resolves once every command received so far has been answered — for tests. */
  settled(): Promise<void>;
}

export function createSlackBot(options: SlackBotOptions): SlackBot {
  const allowed = new Set(options.allowedChannelIds.map((id) => id.trim()).filter((id) => id !== ""));
  const openSocket = options.openSocket ?? openWebSocket;
  const pending = new Set<Promise<void>>();
  let running = false;
  let current: ChatSocket | null = null;

  /** A fresh, single-use WebSocket URL. Errors carry Slack's code, never the token. */
  async function connectionUrl(): Promise<string> {
    const response = await fetch("https://slack.com/api/apps.connections.open", {
      method: "POST",
      headers: { authorization: `Bearer ${options.appToken}`, "content-type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const parsed = openSchema.parse(await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` })));
    if (!parsed.ok || parsed.url === undefined) {
      throw new Error(`slack apps.connections.open rejected: ${parsed.error ?? "no url"}`);
    }
    return parsed.url;
  }

  async function answer(command: z.infer<typeof slashCommandSchema>): Promise<void> {
    if (!allowed.has(command.channel_id)) {
      options.logger.warn("ignored a slack command from a channel that is not allowed to send one", {
        channelId: command.channel_id,
        user: command.user_name,
      });
      return;
    }
    if (!isSlackResponseUrl(command.response_url)) {
      options.logger.warn("ignored a slack command whose response url is not slack's");
      return;
    }
    const by = `slack:${command.user_name ?? command.user_id ?? "unknown"}`;
    const reply = await options.onCommand(toCommandText(command.text), by);
    if (reply === null) return;
    // In the channel rather than to the one who typed it: an `/isitdown ack`
    // is for the rest of the team to see, the same as on Telegram.
    const response = await fetch(command.response_url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response_type: "in_channel", text: reply }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`slack response_url answered HTTP ${response.status}`);
  }

  function onMessage(socket: ChatSocket, raw: string): void {
    let envelope: z.infer<typeof envelopeSchema>;
    try {
      envelope = envelopeSchema.parse(JSON.parse(raw));
    } catch {
      options.logger.warn("ignored a slack socket message that is not an envelope");
      return;
    }
    // Slack retries an envelope nobody acknowledged within three seconds, so
    // the ack goes first and the answer, however slow, follows on response_url.
    if (envelope.envelope_id !== undefined) socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
    if (envelope.type === "disconnect") {
      // Slack asks for a new connection now and then; the loop opens one.
      socket.close();
      return;
    }
    if (envelope.type !== "slash_commands") return;
    const command = slashCommandSchema.safeParse(envelope.payload);
    if (!command.success) {
      options.logger.warn("ignored a slack slash command with an unexpected shape");
      return;
    }
    const job = answer(command.data)
      .catch((error: unknown) => {
        options.logger.error("a slack chatops command failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => pending.delete(job));
    pending.add(job);
  }

  /** One connection, from opening to whichever side ends it. */
  async function session(): Promise<void> {
    const url = await connectionUrl();
    if (!running) return;
    await new Promise<void>((resolve) => {
      const socket: ChatSocket = openSocket(url, {
        onMessage: (data) => onMessage(socket, data),
        onClose: resolve,
      });
      current = socket;
    });
    current = null;
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      void (async () => {
        options.logger.info("slack chatops listening", { channels: allowed.size });
        while (running) {
          try {
            await session();
          } catch (error) {
            options.logger.error("a slack chatops connection failed", {
              error: error instanceof Error ? error.message : String(error),
            });
          }
          if (running) await pause(options.retryDelayMs ?? RETRY_DELAY_MS);
        }
      })();
    },

    stop(): void {
      running = false;
      current?.close();
    },

    async settled(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}
