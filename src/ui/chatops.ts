import type { ChatHistory, ChatopsBackend, ChatProvider } from "../core/chatops/backend.interface.ts";
import { handleCallback, handleMessage } from "../core/chatops/execute.ts";
import { isActive } from "../core/maintenance.ts";
import { offsetSegments, resolveZone, shiftDay, zonedDayKey } from "./calendarDays.ts";
import type { MaintenanceWindow } from "../core/types.ts";
import { availableLocales, SOURCE_LOCALE, t } from "../core/i18n/index.ts";
import { idList } from "../notifiers/chatSocket.ts";
import { createDiscordBot, type DiscordCommandText } from "../notifiers/discord.bot.ts";
import { createSlackBot } from "../notifiers/slack.bot.ts";
import { createTelegramBot } from "../notifiers/telegram.bot.ts";
import { updateService } from "./dbServices.ts";
import type { UiRuntimeCore } from "./runtime.ts";

/**
 * Chatops for the UI edition — roadmap 3.18.
 *
 * Only this edition, and the reason is the mute. A mute has to be *written*
 * somewhere the diff engine will read it back, and in the Light edition that
 * somewhere is `config.yml` — a file the operator owns, which this process has
 * no business rewriting behind their back. The UI edition already keeps its
 * configuration in SQLite and already lets the dashboard mute a provider, so a
 * chat command is a second door onto a room that exists rather than a new room.
 *
 * Everything here is the wiring: the reading half comes from the same runtime
 * the dashboard reads, so a `/status` in a chat and the grid on screen cannot
 * disagree, and the writing half is the same `updateService` the dashboard's
 * own mute button calls.
 */

/** A provider whose mute has run out is not muted, whatever the column still says. */
const liveMute = (mutedUntil: string | null | undefined, now: Date): string | null => {
  if (mutedUntil === undefined || mutedUntil === null) return null;
  const until = Date.parse(mutedUntil);
  return Number.isNaN(until) || until <= now.getTime() ? null : mutedUntil;
};

export function createChatopsBackend(runtime: UiRuntimeCore): ChatopsBackend {
  return {
    async listProviders(): Promise<ChatProvider[]> {
      const now = new Date();
      const serverNow = now.toISOString();
      const services = runtime.listAllServices().filter((service) => service.enabled);
      // The same 90 days the dashboard's headline covers, cut into the operator's
      // own calendar days (roadmap 10.7) so a reply in chat and the History view
      // cannot disagree about where a day ends. Built once for the whole fleet:
      // the window is the same for every provider.
      const zone = resolveZone(runtime.timeZone());
      const today = zonedDayKey(now, zone);
      const segments = offsetSegments(shiftDay(today, -89), today, zone);
      return Promise.all(
        services.map(async (service): Promise<ChatProvider> => {
          const state = await runtime.store.getState(service.id);
          const last = state.last;
          const history = await runtime.store.getDailyBuckets(service.id, segments).catch(() => []);
          const totals = history.reduce(
            (sum, bucket) => ({
              ok: sum.ok + bucket.okSamples,
              total: sum.total + bucket.totalSamples,
            }),
            { ok: 0, total: 0 },
          );
          return {
            id: service.id,
            name: service.name,
            status: last?.overallStatus ?? "unknown",
            openIncidents: last?.activeIncidents.length ?? 0,
            uptime90:
              totals.total === 0 ? null : Math.round((totals.ok / totals.total) * 10_000) / 100,
            mutedUntil: liveMute(service.mutedUntil, now),
            underMaintenance: (last?.maintenances ?? []).some((window: MaintenanceWindow) => isActive(window, serverNow)),
          };
        }),
      );
    },

    async history(providerId: string, days: number): Promise<ChatHistory | null> {
      const service = runtime.listAllServices().find((entry) => entry.id === providerId);
      if (service === undefined) return null;
      const config = await runtime.configSource.load();
      // The same history service the History view is drawn from, so a figure
      // read in a chat and the same figure read on screen come from one
      // calculation rather than two that may drift.
      const report = await runtime.history.getProviderHistory(
        providerId,
        days,
        config.polling.intervalMinutes,
      );
      const measured = report.dailySeries.filter((day) => day.uptime !== null);
      const worst = measured.reduce<{ day: string; uptime: number } | null>(
        (lowest, day) =>
          day.uptime !== null && (lowest === null || day.uptime < lowest.uptime)
            ? { day: day.day, uptime: day.uptime }
            : lowest,
        null,
      );
      return {
        providerId,
        name: service.name,
        days,
        uptime:
          report.sampleCount === 0
            ? null
            : days <= 7
              ? report.uptime7
              : days <= 30
                ? report.uptime30
                : report.uptime90,
        measuredDays: measured.length,
        incidents: report.incidentCount,
        worstDay: worst,
      };
    },

    async mute(providerId: string, until: string): Promise<void> {
      if (!updateService(runtime.db, providerId, { mutedUntil: until })) {
        throw new Error(`no provider called ${providerId}`);
      }
    },

    async unmute(providerId: string): Promise<void> {
      if (!updateService(runtime.db, providerId, { mutedUntil: null })) {
        throw new Error(`no provider called ${providerId}`);
      }
    },

    async ack(providerId: string, by: string): Promise<{ newly: boolean; by: string; at: string }> {
      const at = new Date().toISOString();
      if (await runtime.store.acknowledge(providerId, by, at)) return { newly: true, by, at };
      // Somebody got there first: report them, not the press that lost the race.
      const first = await runtime.store.getAck(providerId);
      return { newly: false, by: first?.ackedBy ?? by, at: first?.ackedAt ?? at };
    },
  };
}

/**
 * Whether chatops is on, and which chats may command it.
 *
 * Off unless `TELEGRAM_CHATOPS=true`: an inbound command channel is a thing an
 * operator opts into, never something an upgrade switches on for them. The
 * allowlist defaults to the chat the telegram channel already sends to — the
 * one the operator configured and is already reading — and `TELEGRAM_COMMAND_CHAT_IDS`
 * adds others for an installation that alerts one chat and is commanded from
 * another.
 */
export function readChatopsSettings(
  env: NodeJS.ProcessEnv,
  telegramSettings: Record<string, string> | undefined,
): { enabled: boolean; botToken: string; allowedChatIds: string[] } {
  const enabled = (env["TELEGRAM_CHATOPS"] ?? "").trim().toLowerCase() === "true";
  const botToken = (telegramSettings?.["botToken"] ?? env["TELEGRAM_BOT_TOKEN"] ?? "").trim();
  const extra = (env["TELEGRAM_COMMAND_CHAT_IDS"] ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const configured = (telegramSettings?.["chatId"] ?? "").trim();
  const allowedChatIds = [...new Set([configured, ...extra].filter((id) => id !== ""))];
  return { enabled, botToken, allowedChatIds };
}

/** Where a Slack or Discord app may be commanded from — roadmap 7.10. */
export interface AppChatopsSettings {
  token: string;
  allowedChannelIds: string[];
}

/**
 * Slack and Discord chatops, each on when its token is set.
 *
 * No `*_CHATOPS` switch, unlike Telegram: there the bot token already exists
 * for alerts, so commands need a second yes. `SLACK_APP_TOKEN` exists for
 * nothing but commands, and `DISCORD_BOT_TOKEN` for commands and the channel
 * topic (roadmap 7.12), which names its own channel. The channel list has no
 * default for the same reason: both channels alert through a webhook, which
 * names no channel the process could trust.
 */
export function readAppChatopsSettings(env: NodeJS.ProcessEnv): {
  slack: AppChatopsSettings | null;
  discord: AppChatopsSettings | null;
} {
  const read = (token: string | undefined, channels: string | undefined): AppChatopsSettings | null => {
    const trimmed = (token ?? "").trim();
    return trimmed === "" ? null : { token: trimmed, allowedChannelIds: idList(channels) };
  };
  return {
    slack: read(env["SLACK_APP_TOKEN"], env["SLACK_COMMAND_CHANNEL_IDS"]),
    discord: read(env["DISCORD_BOT_TOKEN"], env["DISCORD_COMMAND_CHANNEL_IDS"]),
  };
}

/** Discord's locale codes for the catalogs that have a different name there. */
const DISCORD_LOCALES: Record<string, string> = { es: "es-ES", pt: "pt-BR" };

/** The `/isitdown` command's wording in every catalog, for Discord's command picker. */
export function discordCommandText(locale: string): DiscordCommandText {
  const localized = (key: string): Record<string, string> =>
    Object.fromEntries(
      availableLocales
        .filter((code) => code !== SOURCE_LOCALE)
        .map((code) => [DISCORD_LOCALES[code] ?? code, t(code, key)]),
    );
  return {
    description: t(locale, "chatops.command.description"),
    option: t(locale, "chatops.command.option"),
    descriptionLocalizations: localized("chatops.command.description"),
    optionLocalizations: localized("chatops.command.option"),
  };
}

/** Whatever is listening for chat commands, started and stopped as one. */
export interface Chatops {
  start(): void;
  stop(): void;
  /** Whether the Telegram bot is among them — only it answers buttons (roadmap 3.1). */
  telegram: boolean;
}

/**
 * Builds the bots the installation asked for, and returns `null` when it asked
 * for none. Never throws: a misconfigured chat command must not stop the
 * process that is monitoring things.
 */
export async function createChatops(runtime: UiRuntimeCore): Promise<Chatops | null> {
  const config = await runtime.configSource.load();
  const backend = createChatopsBackend(runtime);
  // A channel's own locale when it has one, so the chat that reads Italian
  // alerts gets Italian answers (roadmap 3.20's rule, applied to replies).
  const localeOf = (id: string): string =>
    config.channels.find((channel) => channel.id === id && channel.enabled)?.locale ?? config.locale;
  const bots: { start(): void; stop(): void }[] = [];
  let telegramOn = false;

  const telegram = config.channels.find((channel) => channel.id === "telegram" && channel.enabled);
  const settings = readChatopsSettings(runtime.env, telegram?.settings);
  if (settings.enabled) {
    if (settings.botToken === "" || settings.allowedChatIds.length === 0) {
      runtime.logger.warn(
        "TELEGRAM_CHATOPS is on but there is no bot token or no chat allowed to command it, so nothing is listening",
      );
    } else {
      const locale = localeOf("telegram");
      telegramOn = true;
      bots.push(
        createTelegramBot({
          botToken: settings.botToken,
          allowedChatIds: settings.allowedChatIds,
          logger: runtime.logger,
          onCommand: (text, by) => handleMessage({ backend, locale, text, by }),
          onCallback: (data, by) => handleCallback({ backend, locale, data, by }),
        }),
      );
    }
  }

  const apps = readAppChatopsSettings(runtime.env);
  if (apps.slack !== null) {
    if (apps.slack.allowedChannelIds.length === 0) {
      runtime.logger.warn("SLACK_APP_TOKEN is set but SLACK_COMMAND_CHANNEL_IDS names no channel, so nothing is listening");
    } else {
      const locale = localeOf("slack");
      bots.push(
        createSlackBot({
          appToken: apps.slack.token,
          allowedChannelIds: apps.slack.allowedChannelIds,
          logger: runtime.logger,
          onCommand: (text, by) => handleMessage({ backend, locale, text, by }),
        }),
      );
    }
  }
  if (apps.discord !== null) {
    if (apps.discord.allowedChannelIds.length === 0) {
      // A token set for the topic alone (roadmap 7.12) is not a mistake.
      if ((runtime.env["DISCORD_TOPIC_CHANNEL_ID"] ?? "").trim() === "") {
        runtime.logger.warn("DISCORD_BOT_TOKEN is set but DISCORD_COMMAND_CHANNEL_IDS names no channel, so nothing is listening");
      }
    } else {
      const locale = localeOf("discord");
      bots.push(
        createDiscordBot({
          botToken: apps.discord.token,
          allowedChannelIds: apps.discord.allowedChannelIds,
          commandText: discordCommandText(locale),
          logger: runtime.logger,
          onCommand: (text, by) => handleMessage({ backend, locale, text, by }),
        }),
      );
    }
  }

  if (bots.length === 0) return null;
  return {
    telegram: telegramOn,
    start: () => bots.forEach((bot) => bot.start()),
    stop: () => bots.forEach((bot) => bot.stop()),
  };
}
