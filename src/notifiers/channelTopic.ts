import { z } from "zod";
import type { ChannelConfig, ServiceDefinition } from "../core/configSource.interface.ts";
import { t } from "../core/i18n/index.ts";
import type { Logger } from "../core/logger.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import type { OverallStatus } from "../core/types.ts";
import { emojiFor } from "./formatting.ts";

/**
 * The fleet's state as the topic of a Slack or Discord channel — roadmap 7.12.
 *
 * Not a notifier, like the MQTT mirror (`mqtt.discovery.ts`) and the Uptime
 * Kuma one, and for the same reason: a notifier is handed one change about one
 * provider, after routing, quiet hours and digests had their say, while a topic
 * states where the whole fleet stands. Fed by changes it would stay on last
 * night's outage until quiet hours ended.
 *
 * Read from the stored state at the end of every cycle, which is also the
 * debounce: a cycle that falls inside the gap writes nothing, and the first one
 * after it writes whatever is true by then.
 */

/**
 * The least time between two writes to one channel. Discord was seen to allow
 * two topic edits per channel every ten minutes and does not document it; Slack
 * would take more, but posts a line in the channel for every change.
 */
export const TOPIC_GAP_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

type App = "slack" | "discord";

export interface TopicTarget {
  app: App;
  token: string;
  channelId: string;
}

/** What each app cuts a topic at: Slack refuses a longer one, and so does Discord. */
const MAX_CHARS: Record<App, number> = { slack: 250, discord: 1024 };

/**
 * `SLACK_TOPIC_CHANNEL_ID` with `SLACK_BOT_TOKEN`, `DISCORD_TOPIC_CHANNEL_ID`
 * with `DISCORD_BOT_TOKEN`. The channel is the opt-in; one named with no token
 * to write it is refused rather than silently never updated.
 */
export function readTopicTargets(env: Record<string, string | undefined>): TopicTarget[] {
  const read = (app: App, channel: string | undefined, secret: string | undefined): TopicTarget[] => {
    const channelId = (channel ?? "").trim();
    const token = (secret ?? "").trim();
    if (channelId === "") return [];
    if (token === "") {
      const prefix = app.toUpperCase();
      throw new Error(`${prefix}_TOPIC_CHANNEL_ID is set but ${prefix}_BOT_TOKEN is not`);
    }
    return [{ app, token, channelId }];
  };
  return [
    ...read("slack", env["SLACK_TOPIC_CHANNEL_ID"], env["SLACK_BOT_TOKEN"]),
    ...read("discord", env["DISCORD_TOPIC_CHANNEL_ID"], env["DISCORD_BOT_TOKEN"]),
  ];
}

/** Worst first; one we cannot read comes after everything we know is wrong. */
const ORDER: readonly OverallStatus[] = ["major_outage", "partial_outage", "degraded", "unknown"];

/** The topic's text, or null while no provider has been read yet. */
export function topicText(
  readings: readonly { name: string; status: OverallStatus }[],
  locale: string,
  maxChars: number,
): string | null {
  if (readings.length === 0) return null;
  const troubled = ORDER.flatMap((status) => readings.filter((entry) => entry.status === status));
  if (troubled.length === 0) {
    return `${emojiFor("operational")} ${t(locale, "chatops.status.all-operational", { count: String(readings.length) })}`;
  }
  const parts = troubled.map(
    ({ name, status }) => `${emojiFor(status)} ${name}: ${t(locale, `status.${status.replace("_", "-")}`)}`,
  );
  // Whole providers or none: what does not fit is counted, never cut mid-name.
  for (let shown = parts.length; shown > 0; shown -= 1) {
    const rest = parts.length - shown;
    const text = [...parts.slice(0, shown), ...(rest === 0 ? [] : [`+${rest}`])].join(" · ");
    if (text.length <= maxChars) return text;
  }
  return parts[0]!.slice(0, maxChars);
}

/** Slack answers 200 to a refusal and says so in the body. */
const slackAnswer = z.object({ ok: z.boolean(), error: z.string().optional() });

class TopicError extends Error {
  readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs = 0) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

async function write({ app, token, channelId }: TopicTarget, topic: string): Promise<void> {
  const common = { signal: AbortSignal.timeout(TIMEOUT_MS) };
  const response =
    app === "slack"
      ? await fetch("https://slack.com/api/conversations.setTopic", {
          ...common,
          method: "POST",
          headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
          body: JSON.stringify({ channel: channelId, topic }),
        })
      : await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}`, {
          ...common,
          method: "PATCH",
          headers: { "content-type": "application/json", authorization: `Bot ${token}` },
          body: JSON.stringify({ topic }),
        });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const seconds = Number(response.headers.get("retry-after"));
    throw new TopicError(`HTTP ${response.status}`, Number.isFinite(seconds) ? seconds * 1000 : 0);
  }
  if (app === "discord") {
    await response.body?.cancel().catch(() => undefined);
    return;
  }
  const answer = slackAnswer.safeParse(await response.json().catch(() => null));
  if (!answer.success) throw new TopicError("unreadable answer");
  if (!answer.data.ok) throw new TopicError(answer.data.error ?? "refused");
}

export interface ChannelTopics {
  /** Brings every topic up to date if it moved and the gap allows. Returns at once and never throws. */
  sync(
    config: { services: readonly ServiceDefinition[]; channels: readonly ChannelConfig[]; locale: string },
    store: Pick<StateStore, "getState">,
  ): void;
  /** Resolves once no write is in flight. */
  settled(): Promise<void>;
}

export function createChannelTopics(
  targets: readonly TopicTarget[],
  logger: Logger,
  now: () => number = Date.now,
): ChannelTopics {
  const states = targets.map((target) => ({
    target,
    written: undefined as string | undefined,
    notBefore: 0,
    failing: false,
    busy: false,
  }));
  const inFlight = new Set<Promise<void>>();

  async function update(state: (typeof states)[number], ...[config, store]: Parameters<ChannelTopics["sync"]>): Promise<void> {
    const { target } = state;
    try {
      const readings = await Promise.all(
        config.services
          .filter((service) => service.enabled)
          .map(async (service) => ({
            name: service.name,
            status: (await store.getState(service.id)).last?.overallStatus,
          })),
      );
      const read = readings.filter((entry): entry is { name: string; status: OverallStatus } => entry.status !== undefined);
      // The alert channel's own language, so the topic reads like its messages.
      const locale = config.channels.find((entry) => entry.id === target.app && entry.enabled)?.locale ?? config.locale;
      const text = topicText(read, locale, MAX_CHARS[target.app]);
      if (text === null || text === state.written) return;

      // Claimed before the request: a refused write counts against the limit too.
      state.notBefore = now() + TOPIC_GAP_MS;
      await write(target, text);
      state.written = text;
      if (state.failing) logger.info("channel topic updated again", { app: target.app });
      state.failing = false;
    } catch (error) {
      // A request that timed out may still have landed, so nothing is assumed
      // about what the channel says now.
      state.written = undefined;
      if (error instanceof TopicError) state.notBefore = Math.max(state.notBefore, now() + error.retryAfterMs);
      const fields = { app: target.app, error: error instanceof Error ? error.message : String(error) };
      if (state.failing) logger.debug("channel topic not updated", fields);
      else logger.warn("channel topic not updated; the cycle carries on", fields);
      state.failing = true;
    }
  }

  return {
    sync(config, store) {
      for (const state of states) {
        if (state.busy || now() < state.notBefore) continue;
        state.busy = true;
        const work = update(state, config, store).finally(() => {
          state.busy = false;
          inFlight.delete(work);
        });
        inFlight.add(work);
      }
    },
    async settled() {
      await Promise.all(inFlight);
    },
  };
}
