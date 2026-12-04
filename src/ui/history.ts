import type { DailyBucket, HistoryStore, IncidentRow } from "./historyStore.interface.ts";
import { offsetSegments, resolveZone, shiftDay, zonedDayKey } from "./calendarDays.ts";
import { coverageByDay, coverageOver, type DayCoverage } from "./coverage.ts";
import type { OverallStatus } from "../core/types.ts";
import { downtimeCost, type CostRates } from "./outageCost.ts";

/**
 * Enough days to cover a 90-day view, the 90-day window it is compared
 * against, and four calendar months.
 */
const WINDOW_DAYS = 180;
const MONTHS_SHOWN = 4;

export interface HistoryBucket {
  day: string;
  status: OverallStatus;
}

/**
 * One day's uptime as a percentage, or `null` when nothing was sampled that
 * day. `null` rather than 0 because the trend chart has to break its line at
 * an unmeasured day: a 0 would draw a full-day outage that never happened.
 */
export interface DayUptime {
  day: string;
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
   * Samples backing the percentages in this window. Zero means never measured,
   * which is a different statement from 0% uptime and must not be averaged in.
   */
  sampleCount: number;
  incidentCount: number;
  downtimeMinutes: number;
  /**
   * Exactly `days` entries, oldest first, gap-filled with `uptime: null`.
   * `buckets` answers "what status was that day"; this answers "how much of
   * it was up", which a worst-status cannot: one bad sample out of ninety
   * colours the bar exactly like ninety bad ones.
   */
  dailySeries: DayUptime[];
  /**
   * The same-length window immediately before this one, for the delta the
   * dashboard prints beside its headline. `null` when that window holds no
   * samples.
   */
  previousUptime: number | null;
  /**
   * How much of each day the poller was running — roadmap 10.1. Same length and
   * same days as `dailySeries`, so a chart can hatch the stretch nobody was
   * watching directly under the bar it belongs to.
   *
   * A property of the poller rather than of this provider: one loop reads the
   * whole fleet, so it is the same series on every provider in a response. It is
   * repeated rather than published once because a single provider's history is
   * also served on its own, and a figure that needs a caveat must not be able to
   * arrive without it.
   */
  dailyCoverage: DayCoverage[];
  /**
   * The window's coverage as one number, 0 to 1 — what the uptime figure beside
   * it has to be read against. `null` when no day in the window has an answer.
   */
  coverage: number | null;
  /**
   * How long after the provider declared an incident the poller first carried
   * it — roadmap 1.1 — over the window's incidents that can be measured.
   * `null` when none can.
   */
  detectionDelay: DetectionDelay | null;
}

export interface DetectionDelay {
  medianMinutes: number;
  worstMinutes: number;
  /** The incidents behind both figures — a median of one is one incident. */
  measured: number;
}

const MINUTE_MS = 60_000;

/**
 * Minutes from a provider declaring an incident to the poll that first carried
 * it, or `undefined` when the row cannot say: the page published no creation
 * stamp, or the incident was already open on the first reading anybody took.
 *
 * Clamped at zero. A provider's clock running ahead of ours would otherwise
 * report that we saw the incident before it was declared, and a negative delay
 * would drag the median towards a speed nobody has.
 */
export function detectionDelayMinutes(incident: IncidentRow): number | undefined {
  if (incident.declaredAt === undefined || incident.firstSeenAt === undefined) return undefined;
  const declared = Date.parse(incident.declaredAt);
  const seen = Date.parse(incident.firstSeenAt);
  if (Number.isNaN(declared) || Number.isNaN(seen)) return undefined;
  return Math.max(0, seen - declared) / MINUTE_MS;
}

/** Median and worst detection delay over `incidents`, `null` when none is measurable. */
export function detectionDelayOf(incidents: readonly IncidentRow[]): DetectionDelay | null {
  const delays = incidents
    .map(detectionDelayMinutes)
    .filter((delay): delay is number => delay !== undefined)
    .sort((a, b) => a - b);
  if (delays.length === 0) return null;
  const middle = Math.floor(delays.length / 2);
  const median = delays.length % 2 === 1 ? delays[middle]! : (delays[middle - 1]! + delays[middle]!) / 2;
  return { medianMinutes: median, worstMinutes: delays[delays.length - 1]!, measured: delays.length };
}

/**
 * One day in the year calendar — roadmap 5.20.
 *
 * `status` is the day's worst reading, which is what colours the cell, and
 * `uptime` is how much of it was up, which is what the cell says on hover. The
 * two are separate for the same reason `buckets` and `dailySeries` are: one bad
 * sample out of a day's worth colours the cell exactly like a day that was down
 * throughout, and only the percentage tells the two apart.
 */
export interface CalendarDay {
  day: string;
  status: OverallStatus;
  uptime: number | null;
}

export interface ProviderCalendar {
  providerId: string;
  days: number;
  /** Exactly `days` entries, oldest first, gap-filled with `unknown` / `null`. */
  cells: CalendarDay[];
  /** Uptime across the whole window, on the same rule as every other figure here. */
  uptime: number;
  /** Days with at least one sample — how much of the year is real rather than gap-filled. */
  measuredDays: number;
}

export interface ComponentHistory {
  componentId: string;
  name: string;
  /** Exactly `days` entries, oldest first, gap-filled `unknown`. */
  buckets: HistoryBucket[];
  uptime7: number;
  uptime30: number;
  uptime90: number;
  sampleCount: number;
}

export interface HistorySummary {
  aggregateUptime: number;
  /**
   * Fleet uptime per day: the unweighted mean across the providers measured
   * that day, `null` on a day none were.
   *
   * Unweighted on purpose — the same one-provider-one-vote rule
   * `aggregateUptime` already uses. A sample-weighted mean would let the line
   * and the figure printed beside it disagree, and the operator would have no
   * way to tell which of the two to trust.
   */
  dailyUptime: DayUptime[];
  /**
   * The fleet's change against the previous window of equal length, in
   * percentage points. `null` when nothing exists to compare.
   *
   * Computed here, over the providers with samples in BOTH windows — never
   * by having the client subtract `aggregateUptime` from a published
   * "previous aggregate". `aggregateUptime` averages every provider with
   * samples now; a previous-window aggregate published alongside it would
   * only ever average the providers that already existed that far back —
   * usually a smaller set. A mean over seven providers minus a mean over
   * four is not a change in anything, it is an artifact of which providers
   * happen to be new. This file's own rule is that the dashboard never
   * re-derives a figure from other figures it was sent (see the module
   * doc comment); the aggregate delta is exactly that kind of figure, so it
   * is computed once, here, and shipped as a single number the client only
   * paints.
   */
  aggregateDelta: number | null;
  /** `uptime` is null for a month with no samples: 0% would read as an outage. */
  months: { month: string; uptime: number | null }[];
  providers: ProviderHistory[];
  /** The fleet's coverage, day by day — roadmap 10.1. See `ProviderHistory`. */
  dailyCoverage: DayCoverage[];
  coverage: number | null;
}

/**
 * One provider's month, in the report of roadmap 4.7.
 *
 * `uptime` is `null` rather than 0 when the month holds no samples at all: a
 * provider added halfway through, or one that was disabled, did not have a bad
 * month — it had no month, and averaging a 0 into the fleet figure would say
 * something untrue about everything else.
 */
export interface MonthlyProviderReport {
  providerId: string;
  uptime: number | null;
  /** Days of the month with at least one sample — how much of it is real. */
  measuredDays: number;
  sampleCount: number;
  downtimeMinutes: number;
  /**
   * `downtimeMinutes` at the provider's declared hourly cost — roadmap 6.3.
   * `null` when no cost was declared, which is not the same as free.
   */
  downtimeCost: number | null;
  /** Incidents open at any point in the month, not only those that started in it. */
  incidentCount: number;
  /**
   * The measured day with the least uptime, which is the day worth looking up.
   * `null` when nothing was measured. A month with no trouble still names one,
   * at 100% — "which day was worst" and "was any day bad" are different
   * questions, and the second is answered by the number rather than by absence.
   */
  worstDay: { day: string; uptime: number; status: OverallStatus } | null;
  /**
   * Every measured day, oldest first — what the printable report draws its
   * daily strip from (roadmap 6.6). A day with no samples is absent, never 0%.
   */
  days: { day: string; uptime: number; status: OverallStatus }[];
}

export interface MonthlyReport {
  /** `YYYY-MM`, UTC, like every other day key here. */
  month: string;
  /** First and last day covered, inclusive. */
  from: string;
  to: string;
  /**
   * The month is not over, so the figures below cover part of it. Reported
   * rather than refused: the useful time to read this month's report is during
   * this month, and a report that hides that it is partial is the dangerous
   * one.
   */
  partial: boolean;
  /** Mean of the measured providers' uptime, on the same rule as the summary's. */
  fleetUptime: number | null;
  providers: MonthlyProviderReport[];
  /** Every incident open at any point in the month, newest first. */
  incidents: IncidentRow[];
}

/** How a period is matched to the year before it — roadmap 6.2. */
export type YearOverYearBasis = "date" | "weekday";

export interface YearOverYearReport {
  basis: YearOverYearBasis;
  current: Omit<MonthlyReport, "month" | "partial">;
  /** The same shape, over the matched period a year earlier. */
  previous: Omit<MonthlyReport, "month" | "partial">;
  /**
   * Current fleet uptime minus the previous one, in percentage points. `null`
   * when either period measured nothing: a year in which the provider did not
   * exist is not a year it was perfect.
   */
  fleetDelta: number | null;
}

/**
 * The period a year before `from`..`to`. `date` keeps the calendar dates, so
 * "August" is read against August, and 29 February against the 28th.
 * `weekday` goes back 52 weeks instead, so a Monday is read against a Monday —
 * the right basis for a service whose load follows the working week, and the
 * one that drifts a day a year against the calendar.
 */
export function previousYearRange(
  from: string,
  to: string,
  basis: YearOverYearBasis,
): { from: string; to: string } {
  if (basis === "weekday") return { from: shiftDay(from, -364), to: shiftDay(to, -364) };
  const back = (day: string): string => {
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    const lastOfMonth = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
    return `${year - 1}-${String(month).padStart(2, "0")}-${String(Math.min(date, lastOfMonth)).padStart(2, "0")}`;
  };
  return { from: back(from), to: back(to) };
}

export interface HistoryServiceDeps {
  /** Injected so day bucketing does not depend on when a test runs. */
  now?: (() => Date) | undefined;
  /**
   * Which zone a calendar day is read in — roadmap 10.7. Read per call rather
   * than captured at construction, because it is an operator preference that
   * changes without a restart, and a service holding a stale one would draw
   * yesterday's boundaries onto today's bars.
   *
   * Absent means UTC, which is what every figure here meant before the
   * preference reached it.
   */
  timeZone?: (() => Promise<string> | string) | undefined;
  /**
   * The operator's declared hourly outage cost per provider — roadmap 6.3. A
   * function for the same reason `timeZone` is: it is edited without a restart.
   */
  costRates?: (() => CostRates) | undefined;
}

/**
 * Uptime and incident aggregation, server-side and in one place.
 *
 * The dashboard never re-derives any of this: the uptime bars, the percentages
 * and the incident timeline all come from the same samples and the same incident
 * rows, so no two views of the same window can disagree.
 *
 * Percentages are returned as numbers, never as formatted strings — the client
 * formats them with `Intl` in the active locale.
 */
export function createHistoryService(store: HistoryStore, deps: HistoryServiceDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const zoneOf = async (): Promise<string> => resolveZone((await deps.timeZone?.()) ?? "UTC");

  /**
   * The day a window ends on: today in the operator's zone, or the end of an
   * arbitrary range (roadmap 5.5). A day key rather than a Date, because every
   * window in this file is counted in calendar days and a calendar day is not
   * always 24 hours long — see `shiftDay`.
   */
  const anchorOf = (endDay: string | undefined, zone: string): string =>
    endDay ?? zonedDayKey(now(), zone);

  /**
   * The first day of buckets a window needs. Twice the window, so the
   * previous-window delta is covered, and never less than `WINDOW_DAYS`, which
   * is what the four months of month totals need.
   */
  const bucketsFrom = (days: number, anchorDay: string): string =>
    shiftDay(anchorDay, -(Math.max(WINDOW_DAYS, days * 2) - 1));

  function uptimeOver(buckets: DailyBucket[], days: number, todayKey: string): number {
    const from = shiftDay(todayKey, -(days - 1));
    let ok = 0;
    let total = 0;
    for (const bucket of buckets) {
      if (bucket.day < from) continue;
      ok += bucket.okSamples;
      total += bucket.totalSamples;
    }
    // No samples in the window is not 100%: it is nothing observed.
    return total === 0 ? 0 : round2((ok / total) * 100);
  }

  function fill(buckets: DailyBucket[], days: number, todayKey: string): HistoryBucket[] {
    const byDay = new Map(buckets.map((bucket) => [bucket.day, bucket]));
    const filled: HistoryBucket[] = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const day = shiftDay(todayKey, -offset);
      // A day with no samples is rendered, not skipped: dropping it would shift
      // every later bar and quietly misdate the whole row.
      filled.push({ day, status: byDay.get(day)?.worstStatus ?? "unknown" });
    }
    return filled;
  }

  /**
   * Per-day uptime over the same gap-filled window `fill` walks. Deliberately
   * not folded into `fill`: a bucket's `worstStatus` and its ok/total ratio
   * answer different questions, and on an unmeasured day one is `"unknown"`
   * while the other is `null`.
   */
  function dailySeriesOf(buckets: DailyBucket[], days: number, todayKey: string): DayUptime[] {
    const byDay = new Map(buckets.map((bucket) => [bucket.day, bucket]));
    const series: DayUptime[] = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const day = shiftDay(todayKey, -offset);
      const bucket = byDay.get(day);
      series.push({
        day,
        uptime:
          bucket === undefined || bucket.totalSamples === 0
            ? null
            : round2((bucket.okSamples / bucket.totalSamples) * 100),
      });
    }
    return series;
  }

  /**
   * Uptime over an explicit day range, `null` when the range holds no samples.
   *
   * `uptimeOver` answers 0 for an unmeasured window, which is right for the
   * headline figures it feeds — they sit beside a `sampleCount` that says as
   * much. A delta cannot use that answer: it would print a 92-point fall on a
   * dashboard that has simply not been running long enough.
   */
  function uptimeBetween(buckets: DailyBucket[], fromDay: string, toDay: string): number | null {
    let ok = 0;
    let total = 0;
    for (const bucket of buckets) {
      if (bucket.day < fromDay || bucket.day > toDay) continue;
      ok += bucket.okSamples;
      total += bucket.totalSamples;
    }
    return total === 0 ? null : round2((ok / total) * 100);
  }

  /**
   * The fleet's own daily series, keyed by day rather than by array index:
   * every `getProviderHistory` call reads `now()` for itself, so positional
   * alignment between two providers' series is an assumption, not a
   * guarantee. A day is `null` when no provider measured it.
   */
  function aggregateDaily(providers: ProviderHistory[], days: number, todayKey: string): DayUptime[] {
    const byProvider = providers.map(
      (provider) => new Map(provider.dailySeries.map((entry) => [entry.day, entry.uptime])),
    );
    const series: DayUptime[] = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const day = shiftDay(todayKey, -offset);
      const measured: number[] = [];
      for (const provider of byProvider) {
        const uptime = provider.get(day);
        if (uptime !== undefined && uptime !== null) measured.push(uptime);
      }
      series.push({
        day,
        uptime:
          measured.length === 0
            ? null
            : round2(measured.reduce((sum, value) => sum + value, 0) / measured.length),
      });
    }
    return series;
  }

  /**
   * The poller's coverage over the window a view is drawing — roadmap 10.1.
   *
   * Reads the cycles for exactly the days being shown, on exactly the day seams
   * the samples were bucketed on, so "how much of Tuesday was watched" and "how
   * much of Tuesday was up" are measured over the same hours.
   */
  async function coverageFor(
    days: number,
    todayKey: string,
    zone: string,
  ): Promise<{ dailyCoverage: DayCoverage[]; coverage: number | null }> {
    const segments = offsetSegments(shiftDay(todayKey, -(days - 1)), todayKey, zone);
    const first = segments[0];
    const last = segments.at(-1);
    if (first === undefined || last === undefined) return { dailyCoverage: [], coverage: null };
    const cycles = await store.listPollCycles(first.fromIso, last.toIso);
    const shown = Array.from({ length: days }, (_, index) => shiftDay(todayKey, -(days - 1 - index)));
    const dailyCoverage = coverageByDay(cycles, segments, shown, now());
    return { dailyCoverage, coverage: coverageOver(dailyCoverage) };
  }

  async function getProviderHistory(
    providerId: string,
    days: number,
    intervalMinutes: number,
    endDay?: string | undefined,
  ): Promise<ProviderHistory> {
    const zone = await zoneOf();
    const coverage = await coverageFor(days, anchorOf(endDay, zone), zone);
    return (await providerHistoryIn(zone, coverage, providerId, days, intervalMinutes, endDay)).history;
  }

  /**
   * One provider's history with the fleet-wide parts handed in — roadmap 8.1.
   * The zone and the poller's coverage are the same for every provider in a
   * summary, and reading them once per provider was most of what a 500-provider
   * `/history` spent. The buckets come back beside it, so the summary's month
   * totals add up the same read instead of making a second one.
   */
  async function providerHistoryIn(
    zone: string,
    coverage: { dailyCoverage: DayCoverage[]; coverage: number | null },
    providerId: string,
    days: number,
    intervalMinutes: number,
    endDay: string | undefined,
  ): Promise<{ history: ProviderHistory; buckets: DailyBucket[] }> {
    const today = anchorOf(endDay, zone);
    const buckets = await store.getDailyBuckets(
      providerId,
      offsetSegments(bucketsFrom(days, today), today, zone),
    );
    // `days` is anchored on now inside the store, so a window that ends in the
    // past has to name its two ends instead. The fixed windows keep asking the
    // way they always have: `days` counts incidents that *started* in the
    // window, `openFrom`/`openTo` counts the ones that were *running* in it,
    // and quietly swapping one for the other would move every existing
    // provider's incident count.
    const incidents = await store.listIncidents(
      endDay === undefined
        ? { providerId, days }
        : { providerId, openFrom: shiftDay(today, -(days - 1)), openTo: today },
    );

    let notOk = 0;
    let sampleCount = 0;
    const from = shiftDay(today, -(days - 1));
    for (const bucket of buckets) {
      if (bucket.day < from) continue;
      notOk += bucket.totalSamples - bucket.okSamples;
      sampleCount += bucket.totalSamples;
    }

    const history: ProviderHistory = {
      providerId,
      buckets: fill(buckets, days, today),
      uptime7: uptimeOver(buckets, 7, today),
      uptime30: uptimeOver(buckets, 30, today),
      uptime90: uptimeOver(buckets, 90, today),
      sampleCount,
      incidentCount: incidents.length,
      downtimeMinutes: notOk * intervalMinutes,
      dailySeries: dailySeriesOf(buckets, days, today),
      previousUptime: uptimeBetween(buckets, shiftDay(today, -(2 * days - 1)), shiftDay(today, -days)),
      ...coverage,
      detectionDelay: detectionDelayOf(incidents),
    };
    return { history, buckets };
  }

  /**
   * Each provider's uptime over the last `days` — the one figure `/status` puts
   * on a provider (roadmap 8.1), read without the rest of its history. The same
   * `uptimeOver` the full history computes, over the same days.
   */
  async function getUptimes(providerIds: readonly string[], days: number): Promise<Map<string, number>> {
    const zone = await zoneOf();
    const today = anchorOf(undefined, zone);
    const segments = offsetSegments(shiftDay(today, -(days - 1)), today, zone);
    const uptimes = new Map<string, number>();
    for (const providerId of providerIds) {
      uptimes.set(providerId, uptimeOver(await store.getDailyBuckets(providerId, segments), days, today));
    }
    return uptimes;
  }

  async function getComponentHistories(
    providerId: string,
    selection: { id: string; name: string }[],
    days: number,
  ): Promise<ComponentHistory[]> {
    const zone = await zoneOf();
    const today = zonedDayKey(now(), zone);
    const from = shiftDay(today, -(days - 1));
    const segments = offsetSegments(shiftDay(today, -(WINDOW_DAYS - 1)), today, zone);
    return Promise.all(
      selection.map(async ({ id, name }) => {
        const buckets = await store.getComponentDailyBuckets(providerId, id, segments);
        let sampleCount = 0;
        for (const bucket of buckets) {
          if (bucket.day < from) continue;
          sampleCount += bucket.totalSamples;
        }
        return {
          componentId: id,
          name,
          buckets: fill(buckets, days, today),
          uptime7: uptimeOver(buckets, 7, today),
          uptime30: uptimeOver(buckets, 30, today),
          uptime90: uptimeOver(buckets, 90, today),
          sampleCount,
        };
      }),
    );
  }

  /**
   * A year of day cells for one provider — roadmap 5.20.
   *
   * Reads `days` of buckets rather than the shared `WINDOW_DAYS`: that constant
   * exists to cover a 90-day view and the window it is compared against, and a
   * year is neither. Retention has been allowed to run to 3650 days since 4.5,
   * so the samples are there; this is the view that shows them.
   */
  async function getProviderCalendar(providerId: string, days: number): Promise<ProviderCalendar> {
    const zone = await zoneOf();
    const today = zonedDayKey(now(), zone);
    const buckets = await store.getDailyBuckets(
      providerId,
      offsetSegments(shiftDay(today, -(days - 1)), today, zone),
    );
    const uptimeByDay = new Map(dailySeriesOf(buckets, days, today).map((entry) => [entry.day, entry.uptime]));

    return {
      providerId,
      days,
      cells: fill(buckets, days, today).map((bucket) => ({
        day: bucket.day,
        status: bucket.status,
        uptime: uptimeByDay.get(bucket.day) ?? null,
      })),
      uptime: uptimeOver(buckets, days, today),
      measuredDays: [...uptimeByDay.values()].filter((uptime) => uptime !== null).length,
    };
  }

  /**
   * Every provider and the fleet over `from`..`to`, both inclusive calendar days
   * (roadmap 4.7, and the periodic report of 3.13). Shared by the monthly report
   * and the weekly one so a figure means the same thing in both: the same daily
   * buckets, the same incident rows, the same rule for who counts as measured.
   */
  async function getRangeReport(
    from: string,
    to: string,
    intervalMinutes: number,
    only?: string[] | undefined,
  ): Promise<Omit<MonthlyReport, "month" | "partial">> {
    const zone = await zoneOf();
    const segments = offsetSegments(from, to, zone);

    const providerIds = only ?? (await store.listProviderIds());
    const rates = deps.costRates?.() ?? new Map<string, number>();
    const providers: MonthlyProviderReport[] = [];
    const incidents: IncidentRow[] = [];

    for (const providerId of providerIds) {
      const buckets = await store.getDailyBuckets(providerId, segments);

      let ok = 0;
      let total = 0;
      let measuredDays = 0;
      let worstDay: MonthlyProviderReport["worstDay"] = null;
      const days: MonthlyProviderReport["days"] = [];
      for (const bucket of buckets) {
        ok += bucket.okSamples;
        total += bucket.totalSamples;
        if (bucket.totalSamples === 0) continue;
        measuredDays += 1;
        const uptime = round2((bucket.okSamples / bucket.totalSamples) * 100);
        days.push({ day: bucket.day, uptime, status: bucket.worstStatus });
        // Strictly less, so a tie keeps the earlier day: "the worst day" should
        // be stable between two runs of the same report.
        if (worstDay === null || uptime < worstDay.uptime) {
          worstDay = { day: bucket.day, uptime, status: bucket.worstStatus };
        }
      }

      // Open at any point in the month, not merely started in it: an outage
      // that began in July and ran into August is part of August's story, and
      // a report that dropped it would show downtime with nothing causing it.
      const open = await store.listIncidents({ providerId, openFrom: from, openTo: to });
      incidents.push(...open);
      // Roadmap 6.1: incidents retention already deleted survive as a count per
      // day. Their rows are gone, so none is counted twice.
      const rolled = await store.countRolledIncidents(providerId, from, to);

      providers.push({
        providerId,
        uptime: total === 0 ? null : round2((ok / total) * 100),
        measuredDays,
        sampleCount: total,
        downtimeMinutes: (total - ok) * intervalMinutes,
        downtimeCost: downtimeCost(rates, providerId, (total - ok) * intervalMinutes),
        incidentCount: open.length + rolled,
        worstDay,
        days,
      });
    }

    // Measured means "has samples". Same rule as the summary's headline, and
    // for the same reason: a provider nobody polled must not drag the fleet
    // figure down as though it had been down.
    const measured = providers.filter(
      (provider): provider is MonthlyProviderReport & { uptime: number } => provider.uptime !== null,
    );

    return {
      from,
      to,
      fleetUptime:
        measured.length === 0
          ? null
          : round2(measured.reduce((sum, provider) => sum + provider.uptime, 0) / measured.length),
      providers,
      incidents: incidents.sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    };
  }

  /**
   * A period beside the same one a year earlier — roadmap 6.2. Both halves are
   * range reports, so uptime, downtime and incident counts mean here what they
   * mean everywhere else; what a year-old half reads from is the daily rollups
   * retention keeps (roadmap 6.1).
   */
  async function getYearOverYear(
    from: string,
    to: string,
    basis: YearOverYearBasis,
    intervalMinutes: number,
    only?: string[] | undefined,
  ): Promise<YearOverYearReport> {
    const before = previousYearRange(from, to, basis);
    const current = await getRangeReport(from, to, intervalMinutes, only);
    const previous = await getRangeReport(before.from, before.to, intervalMinutes, only);
    return {
      basis,
      current,
      previous,
      fleetDelta:
        current.fleetUptime === null || previous.fleetUptime === null
          ? null
          : round2(current.fleetUptime - previous.fleetUptime),
    };
  }

  /**
   * One calendar month, per provider and for the fleet — roadmap 4.7.
   *
   * It reads the same daily buckets and the same incident rows every other
   * figure here comes from, so a month's report can never disagree with the
   * History view it was taken beside. What it adds is the shape of a month
   * rather than of a rolling window: the 30-day view answers "how have we been
   * doing lately", and this answers "how was August", which is the one somebody
   * asks for in writing.
   *
   * `month` is `YYYY-MM`, UTC. A month still running is reported as far as
   * today and flagged `partial`, rather than refused — the useful time to read
   * this month's report is during this month.
   */
  async function getMonthlyReport(
    month: string,
    intervalMinutes: number,
    only?: string[] | undefined,
  ): Promise<MonthlyReport> {
    const zone = await zoneOf();
    const todayKey = zonedDayKey(now(), zone);
    const from = `${month}-01`;
    // The last day of the month is the day before the first of the next one.
    // Calendar arithmetic on the key, so a month containing a DST transition is
    // still exactly as many days long as the calendar says.
    const [year, monthNumber] = month.split("-").map(Number) as [number, number];
    const lastDay = shiftDay(new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10), -1);
    const to = lastDay > todayKey ? todayKey : lastDay;

    // The month is asked for directly now rather than selected out of a window
    // counted back from today: the store takes two ends, so a report on a month
    // two years ago reads that month and nothing else.
    const range = await getRangeReport(from, to, intervalMinutes, only);
    return { month, partial: lastDay > todayKey, ...range };
  }

  /**
   * `only` narrows the summary to a caller-supplied set of providers — how the
   * history page drops a disabled one. The store still keeps every provider's
   * samples, so an omitted provider is hidden rather than forgotten, and it
   * comes back with its whole history when it is re-enabled. Omitting `only`
   * summarises everything the store knows.
   */
  async function getSummary(
    days: number,
    intervalMinutes: number,
    only?: string[] | undefined,
    endDay?: string | undefined,
  ): Promise<HistorySummary> {
    const zone = await zoneOf();
    const today = anchorOf(endDay, zone);
    const stored = await store.listProviderIds();
    const providerIds = only === undefined ? stored : stored.filter((id) => only.includes(id));
    const coverage = await coverageFor(days, today, zone);
    const read = await Promise.all(
      providerIds.map((providerId) => providerHistoryIn(zone, coverage, providerId, days, intervalMinutes, endDay)),
    );
    const providers = read.map(({ history }) => history);

    const [anchorYear, anchorMonth] = today.split("-").map(Number) as [number, number];
    const monthTotals = new Map<string, { ok: number; total: number }>();
    for (let back = MONTHS_SHOWN - 1; back >= 0; back -= 1) {
      const month = new Date(Date.UTC(anchorYear, anchorMonth - 1 - back, 1));
      monthTotals.set(month.toISOString().slice(0, 7), { ok: 0, total: 0 });
    }
    for (const { buckets } of read) {
      for (const bucket of buckets) {
        const totals = monthTotals.get(bucket.day.slice(0, 7));
        if (totals === undefined) continue;
        totals.ok += bucket.okSamples;
        totals.total += bucket.totalSamples;
      }
    }

    // Measured means "has samples", not "has uptime above zero". A provider that
    // was fully down was measured, and averaging it out would let the headline
    // claim 100% while a month below it reports real downtime.
    const measured = providers.filter((provider) => provider.sampleCount > 0);
    // The delta's own set: providers measured in *both* windows. Deliberately
    // not `measured` (current window only) and not "has previousUptime" alone
    // (previous window only) — either one lets a provider that is missing from
    // the other window distort the comparison. See the `aggregateDelta` doc
    // comment on `HistorySummary` for why this can't instead be `aggregateUptime`
    // minus a published previous-window mean.
    const comparable = measured.filter(
      (provider): provider is typeof provider & { previousUptime: number } =>
        provider.previousUptime !== null,
    );
    return {
      aggregateUptime:
        measured.length === 0
          ? 0
          : round2(
              measured.reduce((sum, provider) => sum + uptimeKey(provider, days), 0) / measured.length,
            ),
      dailyUptime: aggregateDaily(providers, days, today),
      aggregateDelta:
        comparable.length === 0
          ? null
          : round2(
              comparable.reduce((sum, provider) => sum + uptimeKey(provider, days), 0) / comparable.length -
                comparable.reduce((sum, provider) => sum + provider.previousUptime, 0) / comparable.length,
            ),
      months: [...monthTotals.entries()].map(([month, totals]) => ({
        month,
        uptime: totals.total === 0 ? null : round2((totals.ok / totals.total) * 100),
      })),
      providers,
      ...coverage,
    };
  }

  return {
    getProviderHistory,
    getUptimes,
    getProviderCalendar,
    getComponentHistories,
    getSummary,
    getMonthlyReport,
    getRangeReport,
    getYearOverYear,
  };
}

const uptimeKey = (provider: ProviderHistory, days: number): number =>
  days <= 7 ? provider.uptime7 : days <= 30 ? provider.uptime30 : provider.uptime90;

const round2 = (value: number): number => Math.round(value * 100) / 100;
