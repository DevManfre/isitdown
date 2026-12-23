import type { PublicPageSetting } from "./config.schema.ts";
import type { KumaPushMap } from "./kumaPush.ts";
import type { HeartbeatTarget } from "./outboundHeartbeat.ts";
import type { DeliveryConfig } from "./delivery.ts";
import type { RoutingRule } from "./routing.ts";

export interface PollingConfig {
  intervalMinutes: number;
  requestTimeoutSeconds: number;
  maxRetries: number;
  /** Consecutive failures before one "monitoring degraded" warning is sent. */
  failureThreshold: number;
  /**
   * Whether a provider in trouble is polled faster than its own cadence.
   * See `adaptiveIntervalMinutes`.
   */
  adaptivePolling: boolean;
  /**
   * The cadence a provider with an open incident is polled on while
   * `adaptivePolling` is set. The poller takes the shorter of this and the
   * provider's own interval, so it can only ever speed a provider up.
   */
  adaptiveIntervalMinutes: number;
  /**
   * The slowest a provider that keeps saying the same thing may be read, in
   * minutes (roadmap 8.5). Absent or 0 is off; see `calmIntervalMinutes` in the
   * poller.
   */
  calmCeilingMinutes?: number | undefined;
  /**
   * Flap damping: consecutive polls that must agree on a reading before a
   * transition notifies. 1 is off. See `confirmedChanges` in the diff engine.
   */
  confirmSamples: number;
  /**
   * How many providers have to go bad inside `correlationWindowMinutes` before
   * the poller reports one shared failure instead of one alert each (roadmap
   * 2.7). 0 and 1 are off. See `correlatedOutage` in the diff engine.
   */
  correlationThreshold: number;
  /** How wide that window is, in minutes. */
  correlationWindowMinutes: number;
}

export interface ServiceDefinition {
  id: string;
  name: string;
  /** Adapter registry key. */
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  /** The group this provider belongs to, or absent while the fleet is flat (roadmap 2.6). */
  group?: string | undefined;
  /** providers this one runs on, operator-declared (roadmap 2.9). */
  dependsOn?: string[] | undefined;
  /**
   * On a probe: the provider whose status page it is a second opinion on
   * (roadmap 1.10). Absent on everything else, which is every service that is
   * a status page rather than a probe of one.
   */
  crossChecks?: string | undefined;
  /**
   * How often this provider is polled. Absent means the global cadence: a page
   * that publishes every few minutes and one that changes twice a year do not
   * deserve the same one.
   */
  intervalMinutes?: number | undefined;
  /**
   * The same, in seconds, for a probe below the minute floor (roadmap 1.6).
   * Never set together with `intervalMinutes`; read both through
   * `configuredIntervalMinutes` rather than either alone.
   */
  intervalSeconds?: number | undefined;
  options?: Record<string, string> | undefined;
  components: { id: string; name: string }[];
  /** Report only what the selection covers. Meaningless with no selection. */
  scopeToComponents: boolean;
  /** Privacy on the public status page (roadmap 9.12). Absent means shown, real name, full detail. */
  publicPage?: PublicPageSetting | undefined;
  /** Starred by the operator (roadmap 5.14). Absent means not starred. */
  favorite?: boolean | undefined;
  /**
   * ISO 8601, UTC. While a reading is taken before it, nothing about this
   * provider notifies. Absent means the provider is not muted.
   */
  mutedUntil?: string | undefined;
  /**
   * The monthly uptime target this provider is held to, as a percentage
   * (roadmap 4.13). Absent means nobody promised anything, which is the normal
   * case — and it is what keeps "no target" distinguishable from a target of
   * 100%.
   */
  slaTarget?: number | undefined;
  /** What an hour of downtime costs the operator — roadmap 6.3. Absent means no figure was declared. */
  outageCostPerHour?: number | undefined;
  /**
   * Which source is the record for this provider — roadmap 9.1. Absent means
   * "whatever this adapter implies", which `authorityOf` resolves: a probe is
   * `observed`, a status page is `declared`. Absent rather than defaulted so
   * the rule stays a rule and a row does not carry a copy of it taken the day
   * the provider was added.
   */
  authority?: "declared" | "observed" | undefined;
  /**
   * What breaks here when this provider does — "deploys blocked, CI stopped" —
   * and who answers for it (roadmap 3.7). Free text, carried into every message
   * and onto the provider's page. Absent is the normal case.
   */
  impact?: string | undefined;
  owner?: string | undefined;
  /** What to do when it is down, in Markdown (roadmap 5.1). Absent is the normal case. */
  runbook?: string | undefined;
  /** Free labels beside the group, each a slug a rule can name as `tag:<slug>` (roadmap 5.4). */
  tags?: string[] | undefined;
  /** Planned mutes, single spans or weekly windows (roadmap 5.2). See `src/core/mute.ts`. */
  muteSchedules?: MuteSchedule[] | undefined;
  /** Maintenance the operator declared for this provider (roadmap 5.3). */
  maintenanceWindows?: OperatorMaintenanceWindow[] | undefined;
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/**
 * A planned mute (roadmap 5.2): one span between two instants, or a window that
 * repeats on the named weekdays, wall clock in `timeZone`.
 */
export type MuteSchedule =
  | { from: string; until: string }
  | { days: Weekday[]; start: string; end: string; timeZone: string };

/** A maintenance window the operator declared (roadmap 5.3). Always bounded. */
export interface OperatorMaintenanceWindow {
  title: string;
  /** ISO 8601. */
  startsAt: string;
  endsAt: string;
}

/**
 * Channel fields that decide how a message *reads* rather than where it goes —
 * the locale it is written in (roadmap 3.20) and the template it is rendered
 * with (roadmap 3.15).
 *
 * Named once, here, because both editions store them beside the channel's
 * transport settings and both have to keep them out of `settings`: a notifier
 * factory validates what it is handed, and a stray `locale` key in there would
 * be a transport setting nothing knows what to do with.
 */
export const CHANNEL_MESSAGE_KEYS = ["locale", "template"] as const;

export interface ChannelConfig {
  id: string;
  enabled: boolean;
  /**
   * The language this channel's messages are written in, when it asks for one
   * of its own (roadmap 3.20). Absent means the installation's notification
   * locale — which is what every channel did before this existed, and still the
   * normal case. What it buys is a Telegram chat reading Italian while the
   * webhook payload beside it stays English.
   */
  locale?: string | undefined;
  /**
   * This channel's own message template (roadmap 3.15). Absent means the
   * default rendering, byte for byte. See `src/notifiers/template.ts` for what
   * a template may contain and, just as much, what it may not.
   */
  template?: string | undefined;
  /**
   * Channel settings with any secret already resolved from the environment.
   * Never persisted, never logged.
   */
  settings: Record<string, string>;
}

export interface RuntimeConfig {
  polling: PollingConfig;
  /** Locale for notification messages. */
  locale: string;
  services: ServiceDefinition[];
  channels: ChannelConfig[];
  /**
   * Which channels each change reaches, in evaluation order — the first
   * matching rule decides. Never empty: both editions substitute a catch-all
   * when the operator has configured none, so "no rules" can never mean
   * "no notifications".
   */
  rules: RoutingRule[];
  /**
   * How much of what the rules admit actually goes out, and in how many
   * messages: quiet hours, the digest window, the per-provider cap, and
   * whether an incident's updates edit one message instead of adding
   * another. Every field has an "off" default, so an installation that
   * configures none of this behaves exactly as it did before.
   */
  delivery: DeliveryConfig;
  /**
   * People reached through more than one channel, each with a preferred one and
   * the rest as fallbacks (roadmap 3.5). Empty is the normal case and means every
   * channel a rule names is sent to, exactly as before recipients existed.
   */
  recipients: Recipient[];
  /**
   * Where to ping after each cycle (roadmap 10.5) — set only by an edition whose
   * configuration file names one; the scheduler falls back on the environment's.
   */
  heartbeat?: HeartbeatTarget | undefined;
  /** Uptime Kuma push monitors to beat after each cycle (roadmap 7.13); same fallback. */
  kumaPush?: KumaPushMap | undefined;
}

/**
 * One person (or one team) reached through several channels — roadmap 3.5.
 * `channels` is in order of preference: a change is sent to the first one a rule
 * reaches, and to the next only if that one fails. What it replaces is the
 * operator muting their own second channel to stop hearing everything twice,
 * and losing the redundancy that second channel was there for.
 */
export interface Recipient {
  id: string;
  name: string;
  channels: string[];
}

/**
 * Read once per poll cycle, which is what makes the UI edition's configuration
 * changes take effect without a restart.
 */
export interface ConfigSource {
  load(): Promise<RuntimeConfig>;
}

/**
 * How often a provider asked to be polled, in minutes — fractional for a probe
 * on a cadence in seconds (roadmap 1.6). The one place the two fields and the
 * global fallback are read together, so nothing downstream has to know that a
 * cadence can be spelled two ways.
 */
export function configuredIntervalMinutes(
  service: Pick<ServiceDefinition, "intervalMinutes" | "intervalSeconds">,
  polling: Pick<PollingConfig, "intervalMinutes">,
): number {
  if (service.intervalSeconds !== undefined) return service.intervalSeconds / 60;
  return service.intervalMinutes ?? polling.intervalMinutes;
}
