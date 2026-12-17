import { z } from "zod";
import type { Logger } from "../core/logger.ts";
import { openWebSocket, pause, toCommandText, type ChatSocket, type OpenChatSocket } from "./chatSocket.ts";

/**
 * The inbound half of a Discord app — roadmap 7.10.
 *
 * Over the gateway rather than an interactions endpoint, and that was the
 * choice the roadmap row left open. An endpoint needs a public HTTPS URL
 * Discord can reach and an Ed25519 check in front of it; the gateway is a
 * WebSocket this process opens, so slash commands arrive at an instance behind
 * NAT with nothing exposed — what the Telegram long poll and Slack's Socket
 * Mode already do. The price is a heartbeat to keep, which is the bulk of
 * this file. Transport only: the words are `src/core/chatops`'s job.
 */

const API = "https://discord.com/api/v10";
const API_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 5_000;
/** Discord refuses a message longer than this. */
const MESSAGE_MAX_CHARS = 2000;
/** Interaction type 2: a slash command (as opposed to a button or an autocomplete). */
const APPLICATION_COMMAND = 2;
/** The callback type that says "answer coming" — the three-second clock stops there. */
const DEFERRED_CHANNEL_MESSAGE = 5;

/** The one slash command the app registers: `/isitdown <command>`. */
export const DISCORD_COMMAND_NAME = "isitdown";
const OPTION_NAME = "command";

const gatewaySchema = z.object({ url: z.string() });

const frameSchema = z.object({
  op: z.number(),
  d: z.unknown().optional(),
  s: z.number().nullable().optional(),
  t: z.string().nullable().optional(),
});

const helloSchema = z.object({ heartbeat_interval: z.number().positive() });
const readySchema = z.object({ application: z.object({ id: z.string() }) });

const userSchema = z.object({ id: z.string(), username: z.string().optional() });

const interactionSchema = z.object({
  id: z.string(),
  application_id: z.string(),
  type: z.number(),
  token: z.string(),
  channel_id: z.string().optional(),
  // A guild command carries the person as a member, a direct message as a user.
  member: z.object({ user: userSchema }).optional(),
  user: userSchema.optional(),
  data: z
    .object({
      name: z.string(),
      options: z.array(z.object({ name: z.string(), value: z.unknown() })).optional(),
    })
    .optional(),
});

/** The command's wording, in every language the catalogs carry. */
export interface DiscordCommandText {
  description: string;
  option: string;
  /** Discord locale code → translation, for whatever the catalogs have. */
  descriptionLocalizations: Record<string, string>;
  optionLocalizations: Record<string, string>;
}

export interface DiscordBotOptions {
  botToken: string;
  /** Channel ids whose commands are answered; everywhere else is ignored in silence. */
  allowedChannelIds: string[];
  onCommand: (text: string, by: string) => Promise<string | null>;
  commandText: DiscordCommandText;
  logger: Logger;
  openSocket?: OpenChatSocket | undefined;
  /** Pause between connections; tests shorten it. */
  retryDelayMs?: number | undefined;
}

export interface DiscordBot {
  start(): void;
  stop(): void;
  /** Resolves once every command received so far has been answered — for tests. */
  settled(): Promise<void>;
}

export function createDiscordBot(options: DiscordBotOptions): DiscordBot {
  const allowed = new Set(options.allowedChannelIds.map((id) => id.trim()).filter((id) => id !== ""));
  const openSocket = options.openSocket ?? openWebSocket;
  const pending = new Set<Promise<void>>();
  let running = false;
  let current: ChatSocket | null = null;

  /** Errors carry the status and Discord's message, never the token or the URL. */
  async function api(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bot ${options.botToken}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      const message = /"message"\s*:\s*"([^"]*)"/.exec(text)?.[1];
      throw new Error(`discord ${method} ${path.split("/")[1] ?? ""} answered HTTP ${response.status}${message === undefined ? "" : ` (${message})`}`);
    }
    return text === "" ? null : (JSON.parse(text) as unknown);
  }

  /**
   * Registers `/isitdown` as the app's only global command. A bulk overwrite,
   * so it is idempotent across restarts and an app made for IsItDown carries
   * nothing stale; it is why the docs ask for an app of its own.
   */
  async function registerCommand(applicationId: string): Promise<void> {
    const text = options.commandText;
    await api("PUT", `/applications/${applicationId}/commands`, [
      {
        name: DISCORD_COMMAND_NAME,
        type: 1,
        description: text.description,
        description_localizations: text.descriptionLocalizations,
        options: [
          {
            type: 3,
            name: OPTION_NAME,
            description: text.option,
            description_localizations: text.optionLocalizations,
            required: false,
          },
        ],
      },
    ]);
  }

  async function answer(interaction: z.infer<typeof interactionSchema>): Promise<void> {
    if (interaction.type !== APPLICATION_COMMAND || interaction.data?.name !== DISCORD_COMMAND_NAME) return;
    const channelId = interaction.channel_id ?? "";
    const person = interaction.member?.user ?? interaction.user;
    if (!allowed.has(channelId)) {
      // No answer at all, as on Telegram: Discord tells the one who typed it
      // that the app did not respond, and nobody else learns anything.
      options.logger.warn("ignored a discord command from a channel that is not allowed to send one", {
        channelId,
        user: person?.username,
      });
      return;
    }
    // The three-second clock stops here; the answer may take as long as a
    // history read does.
    await api("POST", `/interactions/${interaction.id}/${interaction.token}/callback`, {
      type: DEFERRED_CHANNEL_MESSAGE,
    });
    const typed = interaction.data.options?.find((option) => option.name === OPTION_NAME)?.value;
    const by = `discord:${person?.username ?? person?.id ?? "unknown"}`;
    const reply = await options.onCommand(toCommandText(typeof typed === "string" ? typed : undefined), by);
    const original = `/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
    // Nothing to say takes the "thinking…" placeholder away rather than leaving it.
    if (reply === null) await api("DELETE", original);
    else await api("PATCH", original, { content: reply.slice(0, MESSAGE_MAX_CHARS) });
  }

  function track(job: Promise<void>, what: string): void {
    const tracked = job
      .catch((error: unknown) => {
        options.logger.error(what, { error: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => pending.delete(tracked));
    pending.add(tracked);
  }

  /** One gateway connection, from Hello to whichever side ends it. */
  async function session(): Promise<void> {
    const gateway = gatewaySchema.parse(await api("GET", "/gateway/bot"));
    if (!running) return;
    let sequence: number | null = null;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let acknowledged = true;

    await new Promise<void>((resolve) => {
      const socket: ChatSocket = openSocket(`${gateway.url}/?v=10&encoding=json`, {
        onClose: resolve,
        onMessage: (raw) => {
          let frame: z.infer<typeof frameSchema>;
          try {
            frame = frameSchema.parse(JSON.parse(raw));
          } catch {
            options.logger.warn("ignored a discord gateway frame that does not parse");
            return;
          }
          if (typeof frame.s === "number") sequence = frame.s;
          const beat = (): void => socket.send(JSON.stringify({ op: 1, d: sequence }));

          switch (frame.op) {
            case 10: {
              const hello = helloSchema.safeParse(frame.d);
              if (!hello.success) {
                socket.close();
                return;
              }
              heartbeat = setInterval(() => {
                // No ack since the last beat: the connection is a zombie that
                // would swallow commands. Closing it makes the loop reconnect.
                if (!acknowledged) {
                  socket.close();
                  return;
                }
                acknowledged = false;
                beat();
              }, hello.data.heartbeat_interval);
              heartbeat.unref();
              // Intents 0: interactions arrive whatever the intents, and
              // asking for nothing else means receiving nothing else.
              socket.send(
                JSON.stringify({
                  op: 2,
                  d: { token: options.botToken, intents: 0, properties: { os: process.platform, browser: "isitdown", device: "isitdown" } },
                }),
              );
              return;
            }
            case 1:
              beat();
              return;
            case 11:
              acknowledged = true;
              return;
            case 7: // reconnect
            case 9: // invalid session — a fresh identify on a fresh connection
              socket.close();
              return;
            case 0:
              if (frame.t === "READY") {
                const ready = readySchema.safeParse(frame.d);
                if (ready.success) track(registerCommand(ready.data.application.id), "registering the discord command failed");
                return;
              }
              if (frame.t === "INTERACTION_CREATE") {
                const interaction = interactionSchema.safeParse(frame.d);
                if (!interaction.success) {
                  options.logger.warn("ignored a discord interaction with an unexpected shape");
                  return;
                }
                track(answer(interaction.data), "a discord chatops command failed");
              }
              return;
          }
        },
      });
      current = socket;
    });
    clearInterval(heartbeat);
    current = null;
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      void (async () => {
        options.logger.info("discord chatops listening", { channels: allowed.size });
        while (running) {
          try {
            await session();
          } catch (error) {
            options.logger.error("a discord chatops connection failed", {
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
