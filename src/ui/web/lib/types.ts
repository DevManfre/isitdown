/**
 * Payload shapes the React dashboard receives from the UI edition's HTTP API.
 * Mirrors the server's own shapes: `ProviderStatus` is exactly what
 * `src/ui/routes/status.routes.ts` assembles; `ProviderHistory`,
 * `ComponentHistory` and `HistorySummary` come from `src/ui/history.ts`;
 * `IncidentRow` and `SampleRow` from `src/ui/historyStore.interface.ts`;
 * `SentRecord` from `src/core/dispatcher.interface.ts`; the config response
 * shapes from `src/ui/dbConfigSource.ts` (the API never returns the internal
 * `RuntimeConfig`/`ChannelConfig` shapes core uses — channel credentials are
 * redacted to "is this env var set", never the resolved secret).
 */

import type { DashboardLayout } from "../../dashboardLayout.ts";

/** Normalised severity vocabulary. Providers' own words are mapped onto this. */
export type OverallStatus =
  "operational" | "degraded" | "partial_outage" | "major_outage" | "unknown";

export interface Incident {
  id: string;
  name: string;
  impact: string;
  status: string;
  updatedAt: string;
}

export interface ComponentStatus {
  id: string;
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

/** A status IsItDown suspects but the provider has not declared — roadmap 1.3. */
export interface Suspicion {
  status: OverallStatus;
  probeId: string;
  /** ISO 8601, UTC. */
  since: string;
  note?: string;
}

/** A reading IsItDown no longer trusts to reflect the page — roadmap 1.8. */
export interface StaleReading {
  reason: "unchanged" | "shrunk";
  /** ISO 8601, UTC. */
  since: string;
  longestStillMs?: number;
  components?: number;
  expected?: number;
}

export interface ProviderStatus {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  overallStatus: OverallStatus;
  activeIncidents: Incident[];
  components: ComponentStatus[];
  componentSelection: { id: string; name: string }[];
  scopeToComponents: boolean;
  /** Starred by the operator (roadmap 5.14); `/status` always says. */
  favorite?: boolean;
  fetchedAt: string | null;
  failureCount: number;
  /** ISO 8601 while the provider is muted; null when it is not. */
  mutedUntil?: string | null;
  /**
   * Which source is the record for this provider — roadmap 9.1. Always present
   * and always resolved: a provider that has never said still has an answer,
   * and the figures beside it mean different things depending on which.
   */
  authority: "declared" | "observed";
  /**
   * Roadmap 3.7: what breaks when this provider does, and who answers for it.
   * Null when unset; optional so an older server's answer still renders.
   */
  impact?: string | null;
  owner?: string | null;
  /** Roadmap 5.1: what to do when it is down, Markdown. Null when unset. */
  runbook?: string | null;
  /** Roadmap 5.4: free labels beside the group. Optional for an older server. */
  tags?: string[];
  /**
   * Roadmap 1.3. A reading a probe measured and the page has not declared;
   * null when there is none. Optional so a dashboard served by an older server
   * still renders — absent reads as none.
   */
  suspected?: Suspicion | null;
  /**
   * Roadmap 1.8. The reading has stopped looking alive — the adapter may no
   * longer be reading the page. Optional for the same reason as `suspected`.
   */
  stale?: StaleReading | null;
  uptime90: number;
  /** Running now, and windows still to come — a window that has already ended appears in neither. */
  maintenance: { active: MaintenanceWindow[]; upcoming: MaintenanceWindow[] };
}

/**
 * A provider group and its derived status (roadmap 2.6). Derived by the server
 * from the members' own readings — the dashboard paints it, never computes it.
 */
export interface ProviderGroupStatus {
  id: string;
  providers: string[];
  status: OverallStatus;
  /** Members worse than operational, worst first. */
  affected: string[];
}

export interface StatusResponse {
  providers: ProviderStatus[];
  /** Optional so a dashboard served by an older server still renders. */
  groups?: ProviderGroupStatus[];
  pollIntervalMinutes: number;
  lastPollAt: string | null;
  nextPollAt: string | null;
  /**
   * What the server's clock read as it answered. Optional because the
   * dashboard has to degrade gracefully without it (a response served from
   * cache, an older server) — it then falls back to the browser's clock.
   */
  serverNow?: string | null;
  /**
   * True while the server rebuilds the 90-day history after start (roadmap
   * 8.10). Optional: an older server never says, and is read as not rebuilding.
   */
  backfilling?: boolean;
  /** True on the public, read-only demo (roadmap 10.12). Optional: an older server never says. */
  demo?: boolean;
}

export interface HistoryBucket {
  day: string;
  status: OverallStatus;
}

export interface DayUptime {
  day: string;
  /** null = nothing sampled that day. Never 0, which would mean a full outage. */
  uptime: number | null;
}

export interface ProviderHistory {
  providerId: string;
  /** Exactly `days` entries, oldest first, gap-filled with `unknown`. */
  buckets: HistoryBucket[];
  uptime7: number;
  uptime30: number;
  uptime90: number;
  /**
   * Samples backing the percentages in the window. Zero means never measured,
   * a different statement from 0% uptime, which must not be averaged in.
   */
  sampleCount: number;
  incidentCount: number;
  downtimeMinutes: number;
  /** Exactly `days` entries, oldest first, gap-filled with `uptime: null`. */
  dailySeries: DayUptime[];
  /** The equal-length window before this one. null = nothing measured then. */
  previousUptime: number | null;
  /** How much of each day the poller was running — roadmap 10.1. */
  dailyCoverage: DayCoverage[];
  /** The window's coverage as one number, 0 to 1. null = no day can say. */
  coverage: number | null;
  /** Roadmap 1.1. null = no incident in the window can be measured. */
  detectionDelay: DetectionDelay | null;
}

/** How long after a provider declared an incident the poller first carried it. */
export interface DetectionDelay {
  medianMinutes: number;
  worstMinutes: number;
  measured: number;
}

/**
 * One day's worth of poller liveness — roadmap 10.1.
 *
 * `observed` is `null` when there is no evidence either way, which is not zero:
 * an install that predates this trace has no cycles recorded for its past, and
 * drawing that as an outage of ours would be a claim made out of missing data.
 */
/** What one channel would say about an invented transition — roadmap 14.1. */
export interface ChannelPreview {
  channel: string;
  enabled: boolean;
  locale: string;
  templated: boolean;
  /** Null for a channel that builds a structure of its own: see `parts`. */
  text: string | null;
  parts: { heading: string; detail: string; url: string };
}

export interface MessagePreview {
  kind: string;
  provider: string;
  channels: ChannelPreview[];
}

/** One provider's reliability over a window — roadmap 12.2. */
export interface ProviderReliability {
  providerId: string;
  incidents: number;
  /** null when nothing in the window has been resolved — not a flawless zero. */
  mttrMinutes: number | null;
  resolved: number;
  /** null with fewer than two incidents: one has nothing to be between. */
  mtbfMinutes: number | null;
  longestOutageMinutes: number | null;
  downtimeMinutes: number;
  previousIncidents: number;
  /** Chance of an incident in the next 7 days from the last 90 days' rate — roadmap 6.7. null before 90 days of watching. */
  forecast: {
    basisDays: number;
    incidents: number;
    perWeek: number;
    probability: number;
  } | null;
}

export interface ReliabilityReport {
  days: number;
  providers: ProviderReliability[];
  /** [weekday][hour] in the operator's zone, Monday first — roadmap 12.3. */
  byWeekdayHour: number[][];
}

/** A word or phrase from incident titles, counted once per incident — roadmap 6.9. */
export interface IncidentTerm {
  term: string;
  incidents: number;
  providers: string[];
}

/** What keeps breaking over a window — roadmap 6.9. */
export interface IncidentWords {
  days: number;
  incidents: number;
  words: IncidentTerm[];
  phrases: IncidentTerm[];
  components: { providerId: string; componentId: string; name: string; badDays: number }[];
}

/** One marker the operator put on the timeline — roadmap 12.1. */
export interface Annotation {
  id: number;
  at: string;
  label: string;
  colour: string;
  /** null means the whole fleet, which a deploy usually is. */
  providerId: string | null;
  createdAt: string;
  /** Who added it, as the trusted reverse proxy named them (roadmap 9.3); null without one. */
  createdBy: string | null;
}

export interface DayCoverage {
  day: string;
  observed: number | null;
}

export interface ComponentHistory {
  componentId: string;
  name: string;
  buckets: HistoryBucket[];
  uptime7: number;
  uptime30: number;
  uptime90: number;
  sampleCount: number;
}

export interface HistorySummary {
  aggregateUptime: number;
  /** Fleet uptime per day: unweighted mean across the providers measured. */
  dailyUptime: DayUptime[];
  /**
   * The fleet's change against the previous window of equal length, in
   * percentage points. Computed server-side over the providers with samples
   * in both windows — see `HistorySummary` in `src/ui/history.ts` for why.
   * null = no comparison exists.
   */
  aggregateDelta: number | null;
  /** `uptime` null for a month with no samples: 0% would read as an outage. */
  months: { month: string; uptime: number | null }[];
  providers: ProviderHistory[];
  /** The fleet's coverage, day by day — roadmap 10.1. */
  dailyCoverage: DayCoverage[];
  coverage: number | null;
}

export interface ComponentHistoryResponse {
  provider: string;
  days: number;
  components: ComponentHistory[];
}

export interface IncidentRow {
  providerId: string;
  incidentId: string;
  name: string;
  impact: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /** Roadmap 1.1. When the provider published it; absent when the page says nothing. */
  declaredAt?: string;
  /** The poll that first carried it; absent when it was open on the first reading. */
  firstSeenAt?: string;
  /**
   * Roadmap 6.3. What the incident cost at the provider's declared hourly rate;
   * `null` when no rate was declared, which is not the same as free. Only the
   * incident endpoints carry it.
   */
  cost?: number | null;
}

/** One provider's row in `GET /config/provider-push` — roadmap 1.2. */
export interface ProviderPush {
  providerId: string;
  /** Whether the dashboard has a subscription guide for this provider's adapter. */
  eligible: boolean;
  /** The address to paste on the provider's page; null when push is off or not eligible. */
  url: string | null;
  lastReceivedAt: string | null;
  received: number;
}

export interface ProviderPushConfig {
  /** Whether PUSH_TOKEN is set. */
  enabled: boolean;
  /** False for a read-only token holder, whose URLs carry a placeholder. */
  tokenRevealed: boolean;
  providers: ProviderPush[];
}

/** Which slice of the incident list the view is asking for. */
export type IncidentState = "all" | "active" | "resolved";

export interface IncidentPage {
  items: IncidentRow[];
  page: number;
  pageSize: number;
  /** Rows matching the requested state, not the page's length. */
  total: number;
}

export interface IncidentsResponse {
  /** The hero card's own rows: on screen under every filter, on every page. */
  active: IncidentRow[];
  page: IncidentPage;
  /** Every state's count, whichever one the page is showing. */
  counts: Record<IncidentState, number>;
}

/** An operator note a text search matched, with the incident it sits on (roadmap 4.15). */
export interface IncidentNoteHit extends IncidentNote {
  providerId: string;
  incidentId: string;
  incidentName: string | null;
}

/** `/search` — what matched, grouped by where it was written (roadmap 4.15). */
export interface SearchResponse {
  query: string;
  incidents: IncidentRow[];
  notes: IncidentNoteHit[];
  annotations: Annotation[];
}

/** `/history/latency` — response-time percentiles for one provider (roadmap 4.14). */
export type LatencyRange = "24h" | "7d" | "30d";

export interface LatencyResponse {
  provider: string;
  range: LatencyRange;
  /** The provider's own threshold; null when it declares none. */
  slowMs: number | null;
  summary: { p50: number; p95: number; samples: number; overSlow: number | null } | null;
  points: { at: string; p50: number; p95: number; samples: number }[];
}

/** `/incidents/timeline` — every incident in a window, for the Gantt (roadmap 4.12). */
export interface TimelineResponse {
  days: number;
  incidents: import("./incidentTimeline.ts").TimelineIncident[];
}

/** A declared maintenance window, plus which provider and when we first/last saw it. */
export type MaintenanceRow = MaintenanceWindow & {
  providerId: string;
  /** ISO 8601, UTC. When we first saw the window, regardless of what the provider's own timestamps say. */
  firstSeenAt: string;
  /** ISO 8601, UTC. */
  lastSeenAt: string;
};

export interface MaintenancesResponse {
  /** Newest first by `startsAt`. */
  maintenances: MaintenanceRow[];
}

export interface TimelineEntry {
  at: string;
  label: "opened" | "observed" | "resolved";
  status?: string;
}

export interface SampleRow {
  observedAt: string;
  overallStatus: OverallStatus;
  ok: boolean;
}

/** The kinds of transition the diff engine can raise a notification for. */
export type StatusChangeKind =
  | "status_change"
  | "component_status_change"
  | "incident_opened"
  | "incident_updated"
  | "incident_resolved"
  | "maintenance_started"
  | "maintenance_ended"
  // A declared window that has not opened yet (roadmap 3.3).
  | "maintenance_upcoming"
  | "monitoring_degraded"
  // Several providers going bad inside one window, reported once (roadmap 2.7).
  | "correlated_outage"
  | "correlated_resolved"
  // A provider's page claiming to be fine while our own probe cannot reach the
  // service it describes (roadmap 1.10).
  | "silent_outage"
  // A status page answering far slower than it usually does (roadmap 1.10).
  | "slow_status_page"
  // A channel that keeps refusing messages, said on another (roadmap 3.4).
  | "channel_failing";

/**
 * One dispatch attempt, delivered or failed. Field list follows
 * `src/core/dispatcher.interface.ts`'s `SentRecord`, not a guess: the
 * channel id is `channel` (not `channelId`), the outcome flag is `ok` (not
 * `delivered`), and the rendered message is `text` (not `title`).
 */
export interface SentRecord {
  /** The row's id, which the replay is asked by (roadmap 5.12). */
  id?: number;
  providerId: string;
  channel: string;
  kind: StatusChangeKind;
  text: string;
  sentAt: string;
  ok: boolean;
  error?: string;
  /**
   * How many times the channel was asked to take the message. Optional because
   * a row written before retries existed (roadmap 3.14) carries no count, and
   * the view has to render that row rather than claim a number for it. A failed
   * record with more than one attempt is a dead letter: every try was spent.
   */
  attempts?: number;
  /** A fire drill's message (roadmap 15.10). */
  drill?: true;
}

/** Which slice of the delivery log the view is asking for. */
export type DeliveryState = "all" | "sent" | "failed";

export interface DeliveryPage {
  items: SentRecord[];
  page: number;
  pageSize: number;
  /** Sends matching the requested state, not the page's length. */
  total: number;
}

export interface DeliveryLogResponse {
  page: DeliveryPage;
  /** Every outcome's count, whichever one the page is showing. */
  counts: Record<DeliveryState, number>;
}

export interface IncidentDetail {
  incident: IncidentRow;
  timeline: TimelineEntry[];
  actionLog: SentRecord[];
  polls: SampleRow[];
  otherActiveIncidents: IncidentRow[];
  /** The operator's own notes on this incident, oldest first (roadmap 5.3). */
  notes: IncidentNote[];
  /**
   * What the provider changed about this incident after resolving it, oldest
   * first (roadmap 1.11). Empty for nearly every incident.
   */
  revisions?: IncidentRevision[];
  /**
   * Whether every update reaches every channel until it resolves (roadmap 3.6).
   * Optional because a server from before it existed answers without it.
   */
  followed?: boolean;
}

/** One field a provider edited on an incident it had already resolved (roadmap 1.11). */
export interface IncidentRevision {
  field: "impact" | "started_at" | "resolved_at";
  /** The first version read back: a provider's own impact word, or an ISO timestamp. */
  before: string;
  after: string;
  /** When IsItDown noticed the edit — the provider never says when it made it. */
  observedAt: string;
}

/** One note somebody here wrote about an incident (roadmap 5.3). */
export interface IncidentNote {
  id: number;
  body: string;
  createdAt: string;
}

export interface ServiceDefinition {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  /** Adapter-specific extras (e.g. a region). Absent when the adapter needs none. */
  options?: Record<string, string>;
  /**
   * How often this provider is polled. Absent means the global cadence; `null`
   * is only ever sent, on a patch, to put it back on that cadence.
   */
  intervalMinutes?: number | null;
  /**
   * The same, in seconds, on a probe only (roadmap 1.6). Never set together
   * with `intervalMinutes`; `null` is only ever sent, on a patch, to clear it.
   */
  intervalSeconds?: number | null;
  components: { id: string; name: string }[];
  scopeToComponents: boolean;
  /**
   * The group this provider belongs to (roadmap 2.6). Absent while it is in
   * none; `null` is only ever sent, on a patch, to take it out of one.
   */
  group?: string | null;
  /**
   * ISO 8601 while the provider is muted, absent when it is not. `null` is only
   * ever sent, on a patch, to lift a mute early.
   */
  mutedUntil?: string | null;
  /**
   * The monthly uptime this provider is supposed to deliver, as a percentage
   * (roadmap 4.13). Absent when nobody promised anything; `null` is only ever
   * sent, on a patch, to drop the promise.
   */
  slaTarget?: number | null;
  outageCostPerHour?: number | null;
  /**
   * Which source is the record for this provider — roadmap 9.1. Absent means
   * "whatever this adapter implies", which is how most providers are left.
   */
  authority?: "declared" | "observed" | null;
  /**
   * The providers this one runs on, declared by the operator (roadmap 2.9).
   * Absent while none is named; `null` only ever sent, on a patch, to clear it.
   */
  dependsOn?: string[] | null;
  /**
   * What breaks when this provider does, and who answers for it (roadmap 3.7).
   * Absent while unset; `null` only ever sent, on a patch, to clear one.
   */
  impact?: string | null;
  owner?: string | null;
  /** What to do when it is down, Markdown (roadmap 5.1). `null` clears it on a patch. */
  runbook?: string | null;
  /** Free labels beside the group (roadmap 5.4). `null` clears them on a patch. */
  tags?: string[] | null;
  /** Planned mutes (roadmap 5.2). `null` clears them on a patch. */
  muteSchedules?: MuteSchedule[] | null;
  /** Maintenance the operator declared (roadmap 5.3). `null` clears it on a patch. */
  maintenanceWindows?: OperatorMaintenanceWindow[] | null;
  /** What the public page shows of it (roadmap 9.12). `null` clears it on a patch. */
  publicPage?: PublicPageSetting | null;
}

/** How much of a provider the public page carries — `PUBLIC_DETAILS` in `src/core/config.schema.ts`. */
export type PublicDetail = "status" | "incidents" | "full";

/** Mirrors `publicPageSchema`: every field optional, absent meaning "as before". */
export interface PublicPageSetting {
  visible?: boolean;
  alias?: string;
  detail?: PublicDetail;
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** A planned mute (roadmap 5.2): one span, or a weekly window in a time zone. */
export type MuteSchedule =
  | { from: string; until: string }
  | { days: Weekday[]; start: string; end: string; timeZone: string };

/** A maintenance window the operator declared (roadmap 5.3). */
export interface OperatorMaintenanceWindow {
  title: string;
  startsAt: string;
  endsAt: string;
}

/** One provider's month against its target — `GET /sla` (roadmap 4.13). */
export interface SlaBudget {
  providerId: string;
  /** `YYYY-MM`, UTC. */
  month: string;
  target: number;
  /** `null` when the month holds no samples: that is not 0% uptime. */
  uptime: number | null;
  budgetMinutes: number;
  spentMinutes: number;
  remainingMinutes: number;
  /** Spend against elapsed time: 1 is exactly on budget. `null` when unmeasured. */
  burnRate: number | null;
  projectedUptime: number | null;
  willMiss: boolean;
  elapsedMinutes: number;
  monthMinutes: number;
  measuredMinutes: number;
}

export interface SlaResponse {
  month: string;
  providers: SlaBudget[];
}

/**
 * How closely one status page tracked what a probe observed — roadmap 8.1.
 *
 * A card that has not cleared the ten-episode floor carries `floor` and a count
 * and nothing else: the three axes are absent rather than zeroed, because a
 * median of nothing formatted as a number reads exactly like a measurement.
 */
export interface TrustPairRef {
  probeId: string;
  pageId: string;
  /** Empty when the comparison is against the page as a whole. */
  componentId: string;
}

export interface TrustCardData {
  key: string;
  pair: TrustPairRef;
  days: number;
  counted: number;
  /** Present only below the floor. */
  floor?: number;
  excluded?: { maintenance: number; fleetBlind: number };
  delay?: {
    medianMinutes: number;
    p90Minutes: number;
    admitted: number;
  } | null;
  coverage?: {
    observedMinutes: number;
    admittedMinutes: number;
    percent: number;
  } | null;
  never?: number;
  afterRecovery?: number;
  resolutionMinutes?: number;
  /**
   * Roadmap 1.11: how many of the page's incidents resolved inside the window it
   * edited afterwards, out of how many were read back. Carried below the floor
   * too, since it is not built from episodes.
   */
  revisions?: { revised: number; resolved: number };
}

export interface TrustResponse {
  days: number;
  windows: number[];
  cards: TrustCardData[];
}

/** What removing a service would delete along with it — `GET /config/services/:id/impact`. */
export interface ServiceImpact {
  samples: number;
  componentSamples: number;
  incidents: number;
  maintenances: number;
  routingRules: number;
  historyDays: number;
}

/** One credential field a channel needs: whether its env var is actually set, never its value. */
export interface DescribedField {
  name: string;
  envVar: string;
  isSet: boolean;
  /** The channel works without it, so unset is a choice rather than a hole. */
  optional?: boolean;
}

/** The only channel shape the API ever returns — no resolved secret leaves the server. */
export interface DescribedChannel {
  id: string;
  enabled: boolean;
  fields: DescribedField[];
  /** The language this channel writes in (roadmap 3.20); empty means the fleet's own. */
  locale: string;
  /** This channel's message template (roadmap 3.15); empty means the default rendering. */
  template: string;
}

/**
 * One component a `previewComponents` call found on the provider's status
 * page, before any service row exists for it.
 */
export interface ComponentPreview {
  id: string;
  name: string;
  /** Resolved group label (e.g. a Cloudflare region), null for ungrouped. */
  group: string | null;
  /** Statuspage's "featured" flag; a hint for the picker, nothing more. */
  showcase: boolean;
}

/** Mirrors `src/core/routing.ts`'s own `EventClass`/`SeverityFloor`/`RoutingRule`. */
export type EventClass = "status" | "incident" | "maintenance" | "monitoring";
export type SeverityFloor =
  "any" | "degraded" | "partial_outage" | "major_outage";

export interface RoutingRule {
  provider: string;
  classes: EventClass[];
  minSeverity: SeverityFloor;
  channels: string[];
}

/**
 * `invalidRules` counts saved rules the server could not parse back out of
 * SQLite and is dropping from evaluation — stated rather than swallowed,
 * since either direction of drop silently changes routing.
 */
export interface RoutingResponse {
  rules: RoutingRule[];
  invalidRules: number;
}

/** One person reached through several channels, preferred first — roadmap 3.5. */
export interface Recipient {
  id: string;
  name: string;
  channels: string[];
}

/** Mirrors `ManagedDescription` in `src/ui/managedConfig.ts` — roadmap 7.14. */
export interface ManagedConfig {
  source: string;
  services: string[];
  channels: string[];
  settings: string[];
  routing: boolean;
  recipients: boolean;
  appliedAt: string;
  checkedAt: string;
  error: string | null;
}

export interface RuntimeConfigResponse {
  polling: {
    intervalMinutes: number;
    requestTimeoutSeconds: number;
    maxRetries: number;
    failureThreshold: number;
    /** Poll a provider with an open incident on the cadence below — roadmap 2.3. */
    adaptivePolling?: boolean;
    adaptiveIntervalMinutes?: number;
    /** Slowest a stable provider may be read, minutes; 0 is off — roadmap 8.5. */
    calmCeilingMinutes?: number;
    /** Consecutive agreeing polls before a transition notifies. 1 is off. */
    confirmSamples?: number;
  };
  /** How long history is kept before the daily prune takes it. */
  retention: { days: number };
  /**
   * How much of what the rules admit actually goes out: quiet hours, the
   * digest window, the per-provider cap, and message editing. Optional for the
   * same reason the polling fields above are: a server from before the policy
   * existed answers without it, and the section then reads as everything off.
   */
  delivery?: DeliveryPolicy;
  services: ServiceDefinition[];
  channels: DescribedChannel[];
  routing: RoutingResponse;
  /** Roadmap 3.5. Optional: a server from before recipients answers without them. */
  recipients?: Recipient[];
  /** Removed but still restorable, newest removal first. */
  removed: RemovedService[];
  /**
   * Roadmap 15.11a: the opt-in "is a newer version out" check. Optional for
   * the same reason `delivery` is — a server from before this existed answers
   * without it, which the Settings row reads as off with nothing to show.
   */
  updateCheck?: UpdateCheckStatus;
  /** Roadmap 10.14: how the instance runs, as far as it can tell. Optional for an older server. */
  installMethod?: InstallMethod;
  /** Roadmap 2.2: opt-in signed catalog updates. Optional, like `updateCheck`. */
  catalogFeed?: CatalogFeedStatus;
  /** Roadmap 9.12: whether `PUBLIC_PAGE` is on. Optional for an older server. */
  publicPage?: { enabled: boolean };
  /** The file this configuration follows, null without one. Optional for an older server. */
  managed?: ManagedConfig | null;
}

/** Mirrors `CatalogFeedState` in `src/ui/catalogFeed.ts`, plus whether the option is on. */
export interface CatalogFeedStatus {
  enabled: boolean;
  status: "unknown" | "current" | "updated" | "failed";
  source: "bundled" | "remote";
  generatedAt: string;
  entries: number;
  checkedAt: string | null;
}

/** A configured provider whose catalog entry moved — roadmap 2.2. */
export interface CatalogProposal {
  serviceId: string;
  name: string;
  from: { adapter: string; baseUrl: string };
  to: { adapter: string; baseUrl: string };
}

/** Mirrors `InstallMethod` in `src/ui/installMethod.ts`. */
export type InstallMethod = "kubernetes" | "container" | "source";

/** Mirrors `UpdateCheckState` in `src/ui/updateCheck.ts`, plus whether the option is on. */
export interface UpdateCheckStatus {
  enabled: boolean;
  status: "unknown" | "current" | "available" | "failed";
  currentVersion: string;
  /** Set only when `status` is `"available"`. */
  latestVersion: string | null;
  checkedAt: string | null;
}

/** A severity floor, as the routing rules and the two floors below spell it. */
export type SeverityFloorName =
  "any" | "degraded" | "partial_outage" | "major_outage";

/** Quiet hours — roadmap 3.11. Mirrors `QuietHours` in `src/core/routing.ts`. */
export interface QuietHoursPolicy {
  enabled: boolean;
  /** Wall clock in `timeZone`, "HH:MM". A window may wrap midnight. */
  start: string;
  end: string;
  /** An IANA zone name, or "auto" for the server's own. */
  timeZone: string;
  minSeverity: SeverityFloorName;
}

/** Mirrors `DeliveryConfig` in `src/core/delivery.ts`. */
export interface DeliveryPolicy {
  quietHours: QuietHoursPolicy;
  /** Roadmap 3.12: batch everything under the floor into one message a window. */
  digest: {
    enabled: boolean;
    windowMinutes: number;
    immediateFloor: SeverityFloorName;
  };
  /** Roadmap 3.13: a ceiling of messages per hour, per provider. */
  cap: { enabled: boolean; maxPerHour: number };
  /** Roadmap 3.19: an incident's updates edit its first message. */
  updateInPlace: boolean;
  /**
   * Roadmap 3.3: a heads-up before a declared maintenance window opens.
   * Optional because a server from before it existed answers without it, which
   * reads as off.
   */
  maintenanceNotice?: { enabled: boolean; leadMinutes: number };
  /**
   * Roadmap 3.2: a change nobody took in charge is said again on another
   * channel. Optional for the same reason as above.
   */
  escalation?: {
    enabled: boolean;
    afterMinutes: number;
    channel: string;
    minSeverity: SeverityFloorName;
  };
  /** Roadmap 3.4: tell the other channels when one keeps failing. Optional, as above. */
  channelHealth?: { enabled: boolean; afterFailures: number };
  /** Roadmap 3.10: one message when a shared failure ends. Optional, as above. */
  incidentSummary?: { enabled: boolean };
  /** Roadmap 3.11: only the last update of an incident, once the window passes. Optional, as above. */
  coalesce?: { enabled: boolean; windowMinutes: number };
  /** Roadmap 3.14: updates of an announced major outage go to the digest. Optional, as above. */
  knownOutage?: { enabled: boolean };
  /** Roadmap 3.13: a weekly or monthly report on one channel. Optional, as above. */
  report?: { enabled: boolean; frequency: "weekly" | "monthly"; channel: string };
  /** Roadmap 3.15: the recipient on call this week also hears a major. Optional, as above. */
  onCall?: { enabled: boolean; minSeverity: string; rotation: string[]; startsOn: string };
  /** Roadmap 3.16: a weekly test message on every enabled channel. Optional, as above. */
  deliveryTest?: { enabled: boolean };
  /** Roadmap 3.12: attach the provider's last 24 hours as an SVG where a channel can carry one. Optional, as above. */
  attachChart?: boolean;
}

/**
 * One recorded adapter outcome — roadmap 5.18. Mirrors `AdapterProbe` in
 * `src/ui/adapterDebug.ts`.
 */
export interface AdapterProbe {
  at: string;
  ok: boolean;
  attempts: number;
  durationMs: number;
  /** A 304: a real round trip whose body was replayed from our own cache. */
  notModified?: boolean;
  error?: string;
  /** Why a successful read still did not say "operational" — a probe's reason. */
  note?: string;
}

export interface AdapterDebugProvider {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  /** The adapter's own options — a CSS selector, an RSS field. Never credentials. */
  options: Record<string, string>;
  /** Newest first, capped server-side. */
  probes: AdapterProbe[];
}

/**
 * Why a provider shows the status it shows — roadmap 5.11. Read off the state the
 * poller already keeps, never a fresh poll: `reading` is null for a provider
 * nothing has read yet, and `told` is what the operator was last told, which
 * differs from the reading while flap damping holds a change back.
 */
export interface ProviderExplanation {
  id: string;
  reading: { fetchedAt: string; overallStatus: OverallStatus; activeIncidents: number } | null;
  components: { id: string; name: string; status: OverallStatus }[];
  /** `scoped`: folded from the selected components; `overall`: the provider's own figure. */
  rule: "scoped" | "overall";
  told: OverallStatus | null;
  damping: { confirmSamples: number; count: number; held: boolean };
}

/**
 * Why an alert was sent — roadmap 5.12. The saved readings played back through
 * the live diff, damping, routing and quiet hours. `detail` is plain data the
 * panel words itself, never a sentence, so it can be translated.
 */
export interface ReplayStep {
  step: "diff" | "damping" | "routing" | "channel" | "quiet-hours" | "cap";
  outcome: string;
  detail: Record<string, unknown>;
}

export interface NotificationReplay {
  notification: { id: number; providerId: string; channel: string; kind: string; sentAt: string; ok: boolean };
  /** Always `current-settings`: the replay cannot know the rules of the day the alert was sent. */
  replayedWith: "current-settings";
  /** False for a report or a failing channel, which no pair of readings produces. */
  replayable: boolean;
  /** False once the readings behind the alert have been trimmed. */
  available: boolean;
  /** Whether today's settings produce this alert at all. */
  reproduced: boolean;
  previous: { fetchedAt: string; overallStatus: OverallStatus } | null;
  trigger: { fetchedAt: string; overallStatus: OverallStatus } | null;
  path: ReplayStep[];
}

export interface AdapterDebugResponse {
  providers: AdapterDebugProvider[];
}

/** What one live probe found: the whole reading, or why there was not one. */
/** What the detect endpoint worked out about a pasted url (roadmap 1.14). */
/** What `POST /config/import` reports it did (roadmap 4.3). */
export interface ConfigImportReport {
  added: string[];
  updated: string[];
  removed: string[];
  channels: string[];
  routingRules: number;
  settings: string[];
}

/** One value an import or a restore would move — roadmap 5.9. */
export interface ConfigChange {
  path: string;
  from: unknown;
  to: unknown;
}

/** What importing a file, or restoring a snapshot, would change — roadmap 5.9. */
export interface ConfigDiff {
  services: {
    added: string[];
    removed: string[];
    changed: { id: string; changes: ConfigChange[] }[];
  };
  settings: ConfigChange[];
  channels: { id: string; changes: ConfigChange[] }[];
  routing: { from: number; to: number } | null;
  recipients: { from: number; to: number } | null;
  empty: boolean;
}

/** A named configuration snapshot — roadmap 5.8. */
export interface ConfigSnapshot {
  id: number;
  name: string;
  createdAt: string;
  services: number;
}

/** One value a configuration write moved — roadmap 5.7. */
export interface HistoryEntry {
  id: number;
  at: string;
  actor: string;
  method: string;
  route: string;
  kind: "service" | "setting" | "channel" | "routing" | "recipients" | "credential";
  target: string;
  /** `*` for a provider added or removed as a whole. */
  field: string;
  before: unknown;
  after: unknown;
  revertible: boolean;
}

/** What `POST /config/restore` reports it put back (roadmap 4.4). */
export interface DbRestoreReport {
  /** Rows written per table, so the operator sees what actually came back. */
  tables: Record<string, number>;
  /** The schema the uploaded file was at; it may be older, never newer. */
  fromSchemaVersion: number;
  schemaVersion: number;
  /** A restore never replaces the credentials file beside the database. */
  secretsKept: boolean;
}

/** One row of the bundled provider catalog (roadmap 5.11). */
export interface CatalogProvider {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  /** Already watched: the row stays in the menu, saying so. */
  configured: boolean;
}

export interface AdapterDetection {
  /** Null when no adapter recognised the page. */
  adapter: string | null;
  baseUrl: string | null;
  probes: {
    adapter: string;
    url: string;
    outcome: "match" | "other-shape" | "unreachable";
  }[];
}

export interface AdapterProbeResult {
  ok: boolean;
  durationMs: number;
  error?: string;
  status?: {
    overallStatus: OverallStatus;
    activeIncidents: Incident[];
    components: ComponentStatus[];
    maintenances: MaintenanceWindow[];
    fetchedAt: string;
  };
}

/** A provider whose removal has not yet taken its history — roadmap 5.12. */
export interface RemovedService {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  removedAt: string;
  /** When the grace period runs out and the removal becomes permanent. */
  restoreUntil: string;
}

export interface MapPoint {
  providerId: string;
  providerName: string;
  componentId: string;
  name: string;
  lat: number;
  lon: number;
  status: OverallStatus;
  source: "iata" | "region";
}

export interface UnlocatedProvider {
  providerId: string;
  providerName: string;
  count: number;
}

/** `GET /config/heartbeats` — when each dead-man's switch last heard from its job. */
export interface HeartbeatsResponse {
  enabled: boolean;
  tokenRevealed: boolean;
  heartbeats: { providerId: string; url: string | null; lastPingAt: string | null; pings: number }[];
}

/** `GET /dashboards/:id` — roadmap 4.1. */
export interface DashboardResponse {
  id: string;
  name: string;
  layout: DashboardLayout;
  /** No customisation stored: the layout is the code default. */
  isDefault: boolean;
  /** The one the Overview opens on — roadmap 4.2. Optional: an older server sends none. */
  home?: boolean;
  /** The stored layout could not be read, so the default stands in for it. */
  layoutInvalid?: true;
  /** The version a save is checked against. */
  updatedAt: string;
}

/** `GET /dashboards` — one rail entry per named dashboard (roadmap 4.2). */
export interface DashboardSummary {
  id: string;
  name: string;
  /** The one `#/overview` opens on. Exactly one is. */
  home: boolean;
  isDefault: boolean;
  updatedAt: string;
}

/** What `DELETE /dashboards/:id` answers and `POST /dashboards/restore` takes back, for Undo. */
export interface RemovedDashboard {
  id: string;
  name: string;
  layout: string | null;
  position: number;
  home: boolean;
}

export interface MapResponse {
  points: MapPoint[];
  unlocated: UnlocatedProvider[];
  /** Newest observation in the snapshot, null when nothing is stored yet. */
  generatedAt: string | null;
}

export type MapView = "off" | "map" | "globe";

export interface Preferences {
  theme: "light" | "dark" | "system" | "contrast" | "colorblind" | "oled";
  /**
   * Instance identity — roadmap 4.19. Empty strings mean "the product's own";
   * optional because a server from before it answers without them.
   */
  accentColor?: string;
  instanceName?: string;
  logoUrl?: string;
  uiLocale: string;
  notificationLocale: string;
  mapView: MapView;
  /**
   * How tightly the fleet lists pack — roadmap 13.1. A stored preference rather
   * than a viewport rule: it is about how many providers there are, not how big
   * the window is.
   */
  density: "comfortable" | "compact";
  /**
   * The operator's own order for providers and groups — roadmap 4.24. Empty is
   * the automatic order; `/status` already answers in this one, so only the
   * dialog that arranges it reads these. Optional: an older server omits them.
   */
  fleetOrder?: string[];
  groupOrder?: string[];
  /** Roadmap 4.5 / 4.6. Optional: a server from before them answers without. */
  wizardDone?: boolean;
  tourSeen?: boolean;
  /** `auto` is the browser's own zone; anything else is an IANA name. */
  timeZone?: string;
  /**
   * When "while you were away" was last acknowledged — roadmap 4.4. Null is
   * "never"; absent is a server that predates the summary, which then stays off.
   */
  lastSeenAt?: string | null;
  /**
   * The version whose "What's new" card was last closed — roadmap 10.15. Null
   * is a fresh install; absent is a server that predates the card.
   */
  seenVersion?: string | null;
}

/**
 * What a retention window costs on disk, measured server-side. The dashboard
 * multiplies the last three itself so the projection tracks a half-typed
 * number without a request per keystroke.
 */
/** Scheduled backups — roadmap 10.1. `GET /config/backup/schedule`. */
export interface BackupSchedule {
  /** Empty while scheduled backups are off. */
  cron: string;
  keep: number;
  /** The server's folder the files go into: `BACKUP_DIR`, or `<data>/backups`. */
  dir: string;
  /** `env` means `BACKUP_CRON` / `BACKUP_KEEP` set it, and the dashboard cannot. */
  source: { cron: "env" | "settings" | "default"; keep: "env" | "settings" | "default" };
  uploads: { kind: "webdav" | "s3"; label: string }[];
  nextAt: string | null;
  lastAttemptAt: string | null;
  lastOkAt: string | null;
  lastFile: string | null;
  lastError: string | null;
}

export interface StorageReport {
  dbBytes: number;
  sampleCount: number;
  bytesPerSample: number;
  /** False when `bytesPerSample` is the server's built-in figure, not this database's. */
  measured: boolean;
  samplesPerDay: number;
}

/** `GET /config/usage-report` — roadmap 16.3. Counts and ids only. */
/** Mirrors `ReleaseNotes` in `src/ui/releaseNotes.ts` — roadmap 10.15. */
export interface ReleaseNoteSection {
  /** The commit title the release groups by: `UI`, `FEEDS`, … */
  surface: string;
  items: { emoji: string; text: string }[];
}

export interface ReleaseNotes {
  version: string;
  /** YYYY-MM-DD. */
  date: string | null;
  sections: ReleaseNoteSection[];
}

/** `GET /config/release-notes`: the running version's notes and up to nine before it. */
export interface BundledReleaseNotes {
  currentVersion: string;
  releases: ReleaseNotes[];
}

/** `GET /config/update-check/notes`: `sections` null when GitHub did not answer. */
export interface UpdateNotes {
  version: string;
  url: string;
  date: string | null;
  sections: ReleaseNoteSection[] | null;
}

export interface UsageReport {
  edition: "light" | "ui";
  version: string;
  providers: { total: number; enabled: number; byAdapter: Record<string, number> };
  channels: string[];
  delivery: string[];
  routingRules: number;
  recipients: number;
  features: Record<string, boolean>;
  deprecatedInUse: string[];
}

/** One provider `GET /config/health` thinks was forgotten — roadmap 5.15. */
export interface AbandonedProvider {
  id: string;
  name: string;
  reason: "disabled" | "failing";
  /** When it was switched off, or when it last read successfully. */
  since: string;
}

/** One line of the installation checklist — roadmap 5.16. */
export interface InstallCheck {
  id: "channels" | "channel-test" | "backup" | "retention" | "version" | "token";
  state: "ok" | "warn" | "unknown";
  /** A dashboard route, or an https link to the manual. */
  fix: string;
  days?: number;
}

/** What `GET /config/health` answers — roadmap 5.15 and 5.16. */
export interface InstallHealth {
  abandoned: AbandonedProvider[];
  checks: InstallCheck[];
}

/** One cell of the year heat calendar — roadmap 5.20. */
export interface CalendarDay {
  day: string;
  status: OverallStatus;
  /** How much of the day was up; `null` when it was never sampled. */
  uptime: number | null;
}

/** What `GET /history/calendar?provider=` answers — roadmap 5.20. */
export interface ProviderCalendar {
  providerId: string;
  days: number;
  cells: CalendarDay[];
  uptime: number;
  measuredDays: number;
}

/** What `POST /config/storage/maintenance` answers — roadmap 6.13. */
export interface DbMaintenanceReport {
  /** False when the integrity check found something; nothing was rewritten. */
  ok: boolean;
  /** Sqlite's own words: `ok`, or the problems it found. */
  integrity: string;
  bytesBefore: number;
  bytesAfter: number;
  reclaimed: number;
  durationMs: number;
}

/** One pair of providers whose incidents overlap far more than chance — roadmap 2.10. */
export interface CoincidentPair {
  providerId: string;
  otherId: string;
  together: number;
  incidents: number;
  rate: number;
  lift: number;
  declared: boolean;
}

export interface CoincidenceReport {
  days: number;
  pairs: CoincidentPair[];
}

/** `GET /config/ai` — roadmap 6.10. Never carries the key itself. */
export type AiProvider = "off" | "anthropic" | "openai" | "claude-cli";

/** `GET /config/ai/models` — what the model menu offers for the chosen provider. */
export interface AiModelList {
  models: { id: string; label: string }[];
  /** Why the live list could not be read; `models` is then the fallback. */
  error?: string;
}

export interface AiCredential {
  envVar: string;
  set: boolean;
  /** True only when the dashboard saved it — and so can clear it. */
  saved: boolean;
}

export interface AiSettingsResponse {
  provider: AiProvider;
  model: string;
  baseUrl: string;
  /** What a blank model means, per provider; empty where there is no default. */
  defaults: Record<Exclude<AiProvider, "off">, string>;
  key: AiCredential;
  /** `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, for Local CLI in a container. */
  cliToken: AiCredential;
  /** Whether a `claude` command is on the server's PATH. */
  claudeCli: boolean;
}

/** `POST /incidents/:p/:i/summary` — roadmap 6.10. */
export interface IncidentSummary {
  summary: string;
  model: string;
  /** How many provider updates it was written from. */
  updates: number;
  generatedAt: string;
}

/** One of the operator's own metrics — roadmap 6.11. */
export interface OperatorSeries {
  id: number;
  name: string;
  unit: string;
  source: "prometheus" | "csv";
  url: string | null;
  query: string | null;
  points: number;
  createdAt: string;
}

export interface SeriesPoint {
  at: string;
  value: number;
}

/** `GET /series/:id` — one series over a window, already thinned. */
export interface SeriesReading {
  series: OperatorSeries;
  from: string;
  to: string;
  points: SeriesPoint[];
}

export type NewOperatorSeries =
  | { source: "prometheus"; name: string; unit: string; url: string; query: string }
  | { source: "csv"; name: string; unit: string; csv: string };

/** What an API token may do — roadmap 9.11. `admin` implies every other. */
export type ApiScope = "read" | "annotations:write" | "push" | "mute" | "admin";

/** One API token as the list shows it: never the token, never its hash. */
export interface ApiToken {
  id: number;
  name: string;
  scopes: ApiScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** `GET /config/tokens`. `envToken`: whether `API_TOKEN` is set — a read token Settings cannot revoke. */
export interface ApiTokenList {
  tokens: ApiToken[];
  envToken: boolean;
}

/** `POST /config/tokens` — the only response that ever carries the token. */
export interface CreatedApiToken extends ApiToken {
  token: string;
}

/** A fire drill — roadmap 15.10. `endedAt` is null while it runs. */
export interface FireDrill {
  id: number;
  providerId: string;
  startedAt: string;
  endsAt: string;
  endedAt: string | null;
}

/** The running drill, or else the last one, and who it reached per channel. */
export interface FireDrillState {
  drill: FireDrill | null;
  reached: { channel: string; sent: number; failed: number }[];
}
