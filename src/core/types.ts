/**
 * Data shapes shared by both editions. Behavioural contracts live in the
 * sibling `*.interface.ts` files; this file holds only inert shapes so that
 * anything may import it without pulling in a dependency.
 */

/** Normalised severity vocabulary. Providers' own words are mapped onto this. */
export type OverallStatus =
  "operational" | "degraded" | "partial_outage" | "major_outage" | "unknown";

export interface Incident {
  id: string;
  /** Provider's own incident title. Empty string when the provider omits it. */
  name: string;
  /** Provider's own impact word, e.g. "minor". Not normalised. */
  impact: string;
  /** Provider's own lifecycle word, e.g. "investigating". Not normalised. */
  status: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
  /**
   * ISO 8601, UTC. When the provider says it declared the incident — roadmap
   * 1.1. Absent when the page publishes no creation time of its own: never
   * filled from `updatedAt` or the poll time, because a made-up value here
   * would read as a zero detection delay.
   */
  createdAt?: string | undefined;
}

export interface HistoricalIncident {
  id: string;
  name: string;
  /** Provider's own impact word, e.g. "minor". Not normalised. */
  impact: string;
  /** Provider's own lifecycle word. Not normalised. */
  status: string;
  /** ISO 8601, UTC. */
  startedAt: string;
  /** ISO 8601, UTC. Null while the incident is still open. */
  resolvedAt: string | null;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** One sub-component of a provider's status page, e.g. "GitHub Actions". */
export interface ComponentStatus {
  id: string;
  /** Provider's current display name for the component. */
  name: string;
  status: OverallStatus;
}

/** A maintenance window a provider declared on its own status page. */
export interface MaintenanceWindow {
  id: string;
  /** Provider's own title. Empty string when the provider omits it. */
  name: string;
  /** Provider's own lifecycle word, e.g. "in_progress". Not normalised. */
  status: string;
  /** ISO 8601, UTC. */
  startsAt: string;
  /** ISO 8601, UTC. Null when the provider declares no end. */
  endsAt: string | null;
  /** Components the provider attributed it to; empty means page-wide. */
  componentIds: string[];
}

export interface NormalizedStatus {
  provider: string;
  overallStatus: OverallStatus;
  activeIncidents: Incident[];
  /** Selected components only; empty when the service selects none. */
  components: ComponentStatus[];
  /** Declared windows that are running or still to come; completed ones are dropped. */
  maintenances: MaintenanceWindow[];
  /** ISO 8601, UTC. When the poll that produced this completed. */
  fetchedAt: string;
}

/**
 * The single source of truth for the diff engine's vocabulary. Read-side
 * validators (the SQLite notification-row schema) build their zod enum from
 * this same tuple, so a kind added here cannot silently drift out of sync
 * with what a stored notification is allowed to read back as — the gap that
 * took down every notification-listing view mid-branch.
 */
export const STATUS_CHANGE_KINDS = [
  "status_change",
  "component_status_change",
  "incident_opened",
  "incident_updated",
  "incident_resolved",
  "maintenance_started",
  "maintenance_ended",
  // A declared window that has not opened yet (roadmap 3.3).
  "maintenance_upcoming",
  "monitoring_degraded",
  "correlated_outage",
  // The shared failure above is over: its members are back (roadmap 3.10).
  "correlated_resolved",
  // The fleet's week or month, sent on a schedule (roadmap 3.13).
  "periodic_report",
  // A routine test of a channel, sent on a schedule (roadmap 3.16).
  "delivery_test",
  "silent_outage",
  "sla_burn",
  "slow_status_page",
  // A channel that keeps failing, said on another one (roadmap 3.4).
  "channel_failing",
] as const;

export type StatusChangeKind = (typeof STATUS_CHANGE_KINDS)[number];

/**
 * A transition worth telling the operator about. Produced only by the diff
 * engine, consumed only by the notification dispatcher.
 */
export interface StatusChange {
  kind: StatusChangeKind;
  providerId: string;
  /** Absent when there is no comparable prior state. */
  previousStatus?: OverallStatus | undefined;
  currentStatus: OverallStatus;
  /** Present for every incident_* kind. */
  incident?: Incident | undefined;
  /** Present for component_status_change only; the statuses are the component's. */
  component?: { id: string; name: string } | undefined;
  /** Present for monitoring_degraded only. */
  failureCount?: number | undefined;
  /** Present on every maintenance_* kind. */
  maintenance?: MaintenanceWindow | undefined;
  /** Present on maintenance_ended only: incidents still open as it closed. */
  openIncidents?: number | undefined;
  /**
   * Present on maintenance_upcoming only: whole minutes until the window opens,
   * rounded up so "starts in 0 minutes" is never said about a window that has
   * not started.
   */
  startsInMinutes?: number | undefined;
  /**
   * Present for correlated_outage only (roadmap 2.7): every provider that
   * went bad inside the window, the change's own provider included, and how
   * wide that window was. The change still names one provider in
   * `providerId` — the worst-hit one — so routing, the delivery log and the
   * dashboard all have a real subject to hang it on, and this is what says
   * the alert is about more than that one.
   */
  correlated?:
    | {
        providerIds: string[];
        windowMinutes: number;
        /** The declared upstream most members run on (roadmap 2.9). */
        cause?: string | undefined;
        /** Present on correlated_resolved only (roadmap 3.10): how long the shared failure lasted. */
        durationMinutes?: number | undefined;
      }
    | undefined;
  /**
   * Present for silent_outage only (roadmap 1.10): the probe whose failing
   * reading disagrees with the provider's own page, and whatever it had to say
   * about why. The change names the *provider* in `providerId`, because the
   * claim is about that page's honesty rather than about the probe.
   */
  crossCheck?:
    | {
        probeId: string;
        note?: string | undefined;
        /**
         * Which source the operator has declared the record for this provider
         * — roadmap 9.1. It does not change whether the disagreement is
         * reported, only what the report says it means: with a `declared` page
         * the news is that the page has not caught up, and with an `observed`
         * one it is that the page disagrees with the reading that counts.
         */
        authority?: "declared" | "observed" | undefined;
      }
    | undefined;
  /**
   * Set on every change a fire drill makes — roadmap 15.10. The change is
   * otherwise the one a real outage would make, and goes the same way; this is
   * what puts the drill marker at the head of every message and keeps the
   * delivery out of the statistics.
   */
  drill?: true | undefined;
  /**
   * Present for sla_burn only (roadmap 4.13): the provider's monthly target,
   * how much of the error budget the month has spent, and where the month ends
   * up if it carries on at this rate.
   *
   * The only change here that is not about a moment. Every other kind reports
   * something that just happened; this one reports an arithmetic fact about a
   * month in progress — which is why it carries the whole calculation rather
   * than a severity, and why the message says the projection instead of saying
   * the provider is down.
   */
  sla?:
    | {
        /** `YYYY-MM`, UTC. */
        month: string;
        /** The configured target, as a percentage: 99.9. */
        target: number;
        /** Measured uptime so far this month, as a percentage. */
        uptime: number;
        /** Minutes of downtime the target allows across the whole month. */
        budgetMinutes: number;
        /** Minutes of it spent so far. May exceed the budget — that is the point. */
        spentMinutes: number;
        /** Where the month lands if the rate so far holds, as a percentage. */
        projectedUptime: number;
      }
    | undefined;
  /**
   * Present for slow_status_page only (roadmap 1.10): how long the page took
   * this time, what it usually takes, and the line it crossed — the whole
   * comparison, so the message can say "4.2 s against a usual 210 ms" rather
   * than only that something was slow.
   */
  latency?: { latencyMs: number; medianMs: number; thresholdMs: number } | undefined;
  /**
   * Present for channel_failing only (roadmap 3.4): the channel that has stopped
   * taking messages, how many in a row it refused, since when, and the last
   * thing it said. The change still names a provider in `providerId` — the one
   * the latest lost message was about — for the same reason correlated_outage
   * does: routing, the delivery log and the dashboard all need a real subject,
   * and this is what says the alert is about a channel rather than about it.
   */
  channel?:
    | {
        id: string;
        failures: number;
        /** ISO 8601, UTC. When the first failure of this run happened. */
        since: string;
        error?: string | undefined;
      }
    | undefined;
  /**
   * Present for periodic_report only (roadmap 3.13): what the period came to.
   * Like sla_burn it is not about a moment, so it carries the whole
   * calculation and the message reads figures rather than a status.
   */
  report?:
    | {
        frequency: "weekly" | "monthly";
        /** First and last calendar day covered, inclusive, `YYYY-MM-DD`. */
        from: string;
        to: string;
        /** Mean uptime of the measured providers; null when nothing was measured. */
        fleetUptime: number | null;
        incidentCount: number;
        /** The worst measured providers below 100%, worst first, at most three. */
        worst: { providerId: string; uptime: number }[];
        /**
         * Every enabled provider the operator starred (roadmap 5.14), whatever it
         * measured — `worst` only ever names the ones below 100%, so a starred
         * provider that had a quiet week would be the one missing. Null uptime
         * means nothing was measured. Absent on a report built before stars.
         */
        favorites?: { providerId: string; uptime: number | null }[] | undefined;
        /** Error budget per provider that has a target; empty when none has. */
        sla: { providerId: string; target: number; spentMinutes: number; budgetMinutes: number }[];
      }
    | undefined;
  /** ISO 8601, UTC. */
  at: string;
}

/**
 * A reading seen but not yet believed, carried between polls by the state
 * store: the signature of the reading and how many consecutive polls agreed on
 * it. Flap damping is the only thing that reads it — see `confirmedChanges`.
 */
/**
 * A status IsItDown suspects but the provider has not declared — roadmap 1.3.
 *
 * Kept beside the provider's own reading, never in place of it: `overallStatus`
 * stays what the page says, so uptime, bars and every count built on the
 * declared word are untouched by a suspicion. Today the only source is a probe
 * cross-checking the page (roadmap 1.10); `probeId` names it, so a second
 * source can be told apart later without reinterpreting rows already stored.
 */
export interface Suspicion {
  /** What the probe measured — the status the provider is suspected of. */
  status: OverallStatus;
  probeId: string;
  /** ISO 8601, UTC. When this disagreement began, kept across later cycles. */
  since: string;
  /** Whatever the probe had to say about its reading, e.g. an HTTP status. */
  note?: string | undefined;
}

/**
 * How long a provider's reading has looked the same, and how it usually
 * behaves — roadmap 1.8. Carried between polls by the state store so that a
 * restart does not reset the evidence that an adapter has stopped reading.
 * Only `staleReading` interprets it.
 */
export interface Freshness {
  /** Hash of the reading's content, the poll time left out. */
  fingerprint: string;
  /** ISO 8601, UTC. When this fingerprint was first read. */
  since: string;
  /** How many times the fingerprint has changed since IsItDown started watching. */
  changes: number;
  /** The longest a fingerprint has held before changing — the provider's own record of stillness. */
  longestStillMs: number;
  /** Selected components the latest reading carried. */
  components: number;
  /** The most selected components a reading has carried. */
  peakComponents: number;
  /** ISO 8601, UTC. When the reading fell under half of the peak; null while it has not. */
  shrunkSince: string | null;
}

/**
 * A reading IsItDown no longer trusts to reflect the page — roadmap 1.8.
 * Shown beside the reading, never in place of it.
 */
export interface StaleReading {
  /** `unchanged`: the page used to move and has not; `shrunk`: fewer components than it used to have. */
  reason: "unchanged" | "shrunk";
  /** ISO 8601, UTC. */
  since: string;
  /** For `unchanged`: the longest the page held still before. */
  longestStillMs?: number | undefined;
  /** For `shrunk`: components read now, and how many there used to be. */
  components?: number | undefined;
  expected?: number | undefined;
}

export interface DampingState {
  signature: string;
  count: number;
}

export interface NotificationPayload {
  change: StatusChange;
  service: {
    id: string;
    name: string;
    /** The provider's public status page, linked from the message. */
    statusUrl: string;
    /**
     * What breaks when this provider does, and who to call — roadmap 3.7. The
     * operator's own words, carried on every message so an alert at 3 a.m.
     * reads as a handover note rather than as a bare status word.
     */
    impact?: string | undefined;
    owner?: string | undefined;
    /**
     * Where to start when it is down — roadmap 5.1: the runbook's first link,
     * or its first line, never the whole Markdown. See `core/runbook.ts`.
     */
    runbook?: string | undefined;
  };
  /**
   * The language this message is written in. The configured notification
   * locale, unless the channel it is going to names one of its own (roadmap
   * 3.20) — which is why it sits on the payload rather than being read from the
   * configuration inside each notifier: two channels can be handed the same
   * change in two languages within one cycle.
   */
  locale: string;
  /**
   * The channel's own message template, when it has one (roadmap 3.15). Absent
   * is the normal case and means the default rendering, byte for byte.
   *
   * On the payload rather than passed beside it because every notifier renders
   * from the payload it is handed — a channel that took the template as a
   * second argument would be a channel that could forget it.
   */
  template?: string | undefined;
  /**
   * How many alerts for this provider the hourly cap swallowed before this one
   * (roadmap 3.13). Rendered as a line under the message: a cap that hid
   * messages without ever saying so is indistinguishable from a channel that
   * has stopped working.
   */
  suppressedCount?: number | undefined;
  /**
   * Whether the channel this message is going to can take a press on a button
   * (roadmap 3.1). Set by the dispatcher from what the edition says it is
   * listening for, never by a notifier: whether a button would *work* is a fact
   * about the edition, and a notifier that guessed would draw buttons that do
   * nothing. Absent is the normal case and means no buttons, byte for byte.
   */
  interactive?: boolean | undefined;
  /**
   * Set when this message is the *second* telling of a change nobody took in
   * charge (roadmap 3.2): how long the first one went unanswered. Rendered as a
   * trailing line like the suppressed count — the change underneath is the one
   * already sent, unedited, so the escalation reads as "this, again" rather than
   * as news of its own.
   */
  escalated?: { afterMinutes: number } | undefined;
  /**
   * Set when this message is a digest (roadmap 3.12): `change` is then its most
   * severe member, kept so a channel that colours or badges a message by
   * severity still has one to read, and `items` is the batch itself.
   */
  digest?: { items: NotificationPayload[]; windowMinutes: number } | undefined;
  /**
   * The provider's last 24 hours as an SVG (roadmap 3.12), when the operator
   * asked for one and this change is about a provider's state. Set by the
   * dispatcher; a channel that cannot show an SVG ignores it, which is the
   * normal case — only the ones that can carry it (email, webhook) read it.
   */
  chart?: { svg: string; filename: string } | undefined;
}
