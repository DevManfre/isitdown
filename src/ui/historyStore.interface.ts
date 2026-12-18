import type { DaySegment } from "./calendarDays.ts";
import type { PollCycle } from "./coverage.ts";
import type { SentRecord } from "../core/dispatcher.interface.ts";
import type { MessageRefStore } from "../core/messageRefStore.interface.ts";
import type { AckStore } from "../core/ackStore.interface.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import type { HistoricalIncident, MaintenanceWindow, OverallStatus } from "../core/types.ts";

/**
 * What the UI edition needs on top of the shared StateStore: the history the
 * charts and the incident timeline read. Declared here rather than in core
 * because the UI is its only consumer — core stays unaware that history exists.
 */

export interface IncidentRow {
  providerId: string;
  incidentId: string;
  name: string;
  impact: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /**
   * Roadmap 1.1. When the provider published the incident, by its own clock.
   * Absent when the page publishes no such stamp.
   */
  declaredAt?: string | undefined;
  /**
   * The poll that first carried it. Absent for an incident that was already
   * open on the provider's very first reading, or that predates the column.
   */
  firstSeenAt?: string | undefined;
}

export interface SampleRow {
  observedAt: string;
  overallStatus: OverallStatus;
  ok: boolean;
}

export interface IncidentFilter {
  providerId?: string | undefined;
  /**
   * The only providers whose rows may be returned — how a disabled provider
   * leaves the dashboard's lists. It has to be applied in SQL rather than by
   * the caller: the list is paged and counted server-side, so dropping rows
   * from a page in hand would page and count the disabled ones anyway. An
   * empty array means no provider qualifies, and matches nothing.
   */
  providerIds?: string[] | undefined;
  state?: "active" | "resolved" | undefined;
  days?: number | undefined;
  /**
   * Open at any point between these two days (`YYYY-MM-DD`, inclusive), which
   * is a different question from `days`: that one asks when an incident
   * *started*, and a month's report needs the ones that were *running* in it —
   * an outage that began in July and ran into August is part of August's
   * downtime, and dropping it would leave the minutes with nothing causing
   * them. Applied in SQL rather than by the caller for the usual reason: the
   * alternative is reading a provider's whole incident history to filter four
   * rows out of it.
   */
  openFrom?: string | undefined;
  openTo?: string | undefined;
  /**
   * Free text matched against the incident name, case-insensitively (roadmap
   * 5.19). Applied in SQL for the same reason `providerIds` is: the list is
   * paged and counted server-side, so searching a page already in hand would
   * search 20 rows and report the result as the whole history.
   */
  query?: string | undefined;
  limit?: number | undefined;
  /** Rows to skip before the page starts. Honoured with or without a `limit`. */
  offset?: number | undefined;
}

/** How many incidents match a filter, split by state — the paged list's totals. */
export interface IncidentCounts {
  all: number;
  active: number;
  resolved: number;
}

export interface MaintenanceFilter {
  providerId?: string | undefined;
  /** Same semantics as `IncidentFilter.providerIds`: an empty array matches nothing. */
  providerIds?: string[] | undefined;
  days?: number | undefined;
  /** `false` excludes windows whose `startsAt` is still in the future. */
  includeUpcoming?: boolean | undefined;
  limit?: number | undefined;
}

export type MaintenanceRow = MaintenanceWindow & {
  providerId: string;
  /** When we first saw this window, regardless of what the provider's own timestamps say. */
  firstSeenAt: string;
  /** When we most recently saw this window. */
  lastSeenAt: string;
  /** How many times the window changed since first seen — the calendar feed's SEQUENCE (roadmap 7.3). */
  revision: number;
  /** When a window that had not started yet stopped being declared; null while it stands. */
  cancelledAt: string | null;
};

export interface NotificationFilter {
  /** Same semantics as `IncidentFilter.providerIds`: an empty array matches nothing. */
  providerIds?: string[] | undefined;
  /** `failed` is the outcome the view leads with — a dead channel is the reason it exists. */
  state?: "sent" | "failed" | undefined;
  channel?: string | undefined;
  limit?: number | undefined;
  /** Rows to skip before the page starts. Honoured with or without `limit`. */
  offset?: number | undefined;
}

export interface NotificationCounts {
  all: number;
  sent: number;
  failed: number;
}

export interface DailyBucket {
  /** Calendar day in the operator's zone, `YYYY-MM-DD` — roadmap 10.7. */
  day: string;
  /** Worst status seen that day. `unknown` only when nothing better was seen. */
  worstStatus: OverallStatus;
  okSamples: number;
  totalSamples: number;
}

/**
 * A colour a marker may be drawn in — roadmap 12.1.
 *
 * A closed set of token names rather than free text, because the dashboard
 * resolves them through `chartConfig.ts` like every other chart colour. A hex
 * value stored here would be a colour that looks right in one theme and
 * disappears in the other, and nothing on the way in could tell.
 */
export const ANNOTATION_COLOURS = ["accent", "warn", "danger", "neutral"] as const;
export type AnnotationColour = (typeof ANNOTATION_COLOURS)[number];

/** One marker the operator put on the timeline — roadmap 12.1. */
export interface Annotation {
  id: number;
  /** When the thing happened, as the operator states it. */
  at: string;
  label: string;
  colour: AnnotationColour;
  /**
   * The provider this is about, or null for the whole fleet — which a deploy
   * usually is.
   */
  providerId: string | null;
  createdAt: string;
  /**
   * Who put it there, as the trusted reverse proxy named them (roadmap 9.3);
   * null without one, or for a marker an API token or the CLI wrote.
   */
  createdBy: string | null;
}

/** One operator note on one incident (roadmap 5.3). */
export interface IncidentNote {
  id: number;
  body: string;
  createdAt: string;
}

/** An operator note a text search matched, with the incident it sits on (roadmap 4.15). */
export interface IncidentNoteHit extends IncidentNote {
  providerId: string;
  incidentId: string;
  /** Null when the incident row is gone: the note outlives it, by design. */
  incidentName: string | null;
}

export interface HistoryStore extends StateStore, MessageRefStore, AckStore {
  /**
   * One row per day that has samples, oldest first. Days with none are absent.
   *
   * The window arrives as segments of constant UTC offset rather than as a
   * number of days — roadmap 10.7. The store does not know what zone the
   * operator reads in, and should not: `calendarDays.ts` turns the preference
   * into stretches over which one fixed offset is correct, and the store
   * aggregates each of them with it. A day cut in half by a DST transition is
   * reported once, summed across the two segments it lies in.
   */
  getDailyBuckets(providerId: string, segments: readonly DaySegment[]): Promise<DailyBucket[]>;
  /** Daily buckets for one selected component, same shape as the provider's. */
  getComponentDailyBuckets(
    providerId: string,
    componentId: string,
    segments: readonly DaySegment[],
  ): Promise<DailyBucket[]>;
  /**
   * Records that a cycle finished — roadmap 10.1. The poller's own liveness,
   * kept as its own trace so a stretch with no samples can say which kind of
   * nothing it was.
   */
  recordPollCycle(cycle: PollCycle & { providers: number }): Promise<void>;
  /** Finished cycles that started inside the window, oldest first. */
  listPollCycles(fromIso: string, toIso: string): Promise<PollCycle[]>;
  /**
   * Markers between two instants, oldest first — roadmap 12.1.
   *
   * `providerId` widens rather than narrows: asking about one provider returns
   * its own markers *and* the fleet-wide ones, because a deploy that broke one
   * provider's page is exactly the marker wanted on that provider's chart.
   * Omitting it returns everything.
   */
  listAnnotations(
    fromIso: string,
    toIso: string,
    providerId?: string | undefined,
  ): Promise<Annotation[]>;
  addAnnotation(input: Omit<Annotation, "id" | "createdAt" | "createdBy"> & { createdBy?: string | null }): Promise<Annotation>;
  /** Returns whether a row was removed, so a stale id reads 404 rather than 204. */
  deleteAnnotation(id: number): Promise<boolean>;
  /** Every configured provider, enabled or not: its history is real either way. */
  listProviderIds(): Promise<string[]>;
  recordNotification(record: SentRecord): Promise<void>;
  /**
   * Newest first. `providerIds` narrows the feed the same way it narrows the
   * incident list, and for the same reason: the limit is applied by the query,
   * so filtering afterwards would return fewer rows than were asked for.
   */
  listNotifications(limit: number, providerIds?: string[] | undefined): Promise<SentRecord[]>;
  /**
   * One page of the delivery log. Same discipline as the incident list: the
   * filter, the window and the counts are all SQL, because a page filtered in
   * the browser would report that page's totals as the whole log's.
   */
  queryNotifications(filter: NotificationFilter): Promise<SentRecord[]>;
  /**
   * How many sends match the filter, split by outcome — the delivery log's
   * pills show every count while one state is on screen, so they cannot be
   * derived from the loaded page. `state`, `limit` and `offset` are ignored:
   * counting every outcome at once is the point.
   */
  countNotifications(
    filter: Omit<NotificationFilter, "state" | "limit" | "offset">,
  ): Promise<NotificationCounts>;
  listIncidents(filter: IncidentFilter): Promise<IncidentRow[]>;
  /**
   * The counts behind the incident list's pager and its filter pills. One
   * statement for all three numbers: a paged list cannot derive them from the
   * rows it loaded, and three COUNT queries would scan the same index three
   * times. `state` is ignored — counting every state at once is the point.
   */
  countIncidents(filter: Omit<IncidentFilter, "state" | "limit" | "offset">): Promise<IncidentCounts>;
  getIncident(providerId: string, incidentId: string): Promise<IncidentRow | null>;
  /**
   * The operator's own notes on one incident, oldest first — roadmap 5.3. The
   * one thing about an incident IsItDown can never observe: why it mattered
   * here. Oldest first because they read as a small log, the way the timeline
   * beside them does.
   */
  listIncidentNotes(providerId: string, incidentId: string): Promise<IncidentNote[]>;
  /**
   * Notes whose body contains `query`, case-insensitively, newest first —
   * roadmap 4.15. Scoped to `providerIds` like the incident list, so a
   * disabled provider's notes are not news either. `query` is plain text, not a
   * pattern.
   */
  searchIncidentNotes(query: string, providerIds: string[], limit: number): Promise<IncidentNoteHit[]>;
  /**
   * Annotations whose label contains `query`, newest first — roadmap 4.15.
   * Fleet-wide markers match whatever `providerIds` says, as they do on every
   * chart.
   */
  searchAnnotations(query: string, providerIds: string[], limit: number): Promise<Annotation[]>;
  /** Returns the stored note, so the caller never has to re-read to render it. */
  addIncidentNote(providerId: string, incidentId: string, body: string): Promise<IncidentNote>;
  /** False when the note is not this incident's, or is already gone. */
  deleteIncidentNote(providerId: string, incidentId: string, id: number): Promise<boolean>;
  /**
   * Incidents followed from the dashboard — roadmap 3.6. Every update of a
   * followed incident reaches every enabled channel until it resolves, which is
   * when the dispatcher lets go of it. Following twice is following once.
   */
  followIncident(providerId: string, incidentId: string): Promise<void>;
  unfollowIncident(providerId: string, incidentId: string): Promise<void>;
  isIncidentFollowed(providerId: string, incidentId: string): Promise<boolean>;
  /** Newest first by `startsAt`. */
  listMaintenances(filter: MaintenanceFilter): Promise<MaintenanceRow[]>;
  /** Newest first, for the incident view's poll strip. */
  getRecentSamples(providerId: string, limit: number): Promise<SampleRow[]>;
  /**
   * Every raw poll in `[fromIso, toIso)`, oldest first — roadmap 6.5. The SLA
   * evidence rebuilds its downtime windows from these, poll by poll; a stretch
   * retention already folded into daily rollups is simply absent, and the
   * caller says so rather than reading the gap as uptime.
   */
  getSamplesBetween(providerId: string, fromIso: string, toIso: string): Promise<SampleRow[]>;
  /**
   * Every response time recorded for the provider since `sinceIso`, oldest
   * first — roadmap 4.14. Samples with no reading (a failed poll, a row from
   * before the column existed) are left out: an absent latency is not 0 ms.
   */
  getLatencySamples(providerId: string, sinceIso: string): Promise<{ observedAt: string; latencyMs: number }[]>;
  /**
   * Retention, as a resolution policy — roadmap 6.1. Raw samples and resolved
   * incidents older than `days` are deleted, but first folded into one
   * `daily_rollups` row per provider and UTC day, which `getDailyBuckets`
   * keeps reading and which is never pruned.
   */
  pruneOlderThan(days: number): Promise<void>;
  /**
   * Incidents that started between two UTC days (inclusive, `YYYY-MM-DD`) and
   * have since been rolled up and deleted by retention — roadmap 6.1. The live
   * incident rows are not counted here: they are listed by `listIncidents`.
   */
  countRolledIncidents(providerId: string, fromDay: string, toDay: string): Promise<number>;
  /** MIN(observed_at) for the provider, or null when it has no samples yet. */
  getEarliestSampleTime(providerId: string): Promise<string | null>;
  /**
   * Backfill write path: samples plus historical incidents in one transaction.
   * Never touches provider_state — the first real poll must still see a null
   * baseline — and never overwrites an incident row the live path already owns.
   */
  applyBackfill(
    providerId: string,
    data: { samples: SampleRow[]; incidents: HistoricalIncident[] },
  ): Promise<void>;
}
