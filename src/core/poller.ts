import type { AckStore } from "./ackStore.interface.ts";
import { systemClock, type Clock } from "./clock.ts";
import type { Adapter, ReadingNote } from "./adapter.interface.ts";
import {
  configuredIntervalMinutes,
  type RuntimeConfig,
  type ServiceDefinition,
} from "./configSource.interface.ts";
import { CALM_CEILING_MAX_MINUTES } from "./config.schema.ts";
import {
  confirmedChanges,
  correlatedOutage,
  silentOutage,
  slowStatusPage,
  upcomingMaintenance,
  worseningsIn,
  type WorseningReading,
} from "./diffEngine.ts";
import { DELIVERY_DEFAULTS } from "./delivery.ts";
import { pushLatency } from "./latency.ts";
import { activeWindows, withOperatorMaintenance } from "./maintenance.ts";
import { effectiveMutedUntil } from "./mute.ts";
import { RetryAfterError, type StatusPageRead } from "./http.ts";
import type { Logger } from "./logger.ts";
import type {
  ProviderRuntimeState,
  StateStore,
} from "./stateStore.interface.ts";
import { componentTargetOf } from "./routing.ts";
import { authorityOf } from "./authority.ts";
import { askOutpost, decideByConsensus, type Outpost, type OutpostReading } from "./outpost.ts";
import { advanceFreshness, staleReading } from "./freshness.ts";
import { tracer } from "./tracing.ts";
import type { NormalizedStatus, StatusChange, Suspicion } from "./types.ts";

/**
 * How much of a provider's own cadence the staggered start may spread over, and
 * the ceiling on it whatever the cadence. A cycle is not finished until its
 * slowest provider is, so the spread is paid in cycle wall time and lands on
 * top of the scheduler's own jitter — a tenth of an interval, capped, keeps
 * both inside the slack `DUE_SLACK` already allows.
 */
const STAGGER_FRACTION = 0.1;
const MAX_STAGGER_MS = 20_000;
/**
 * How much of a provider's own interval may still be missing and have the poll
 * count as due. The scheduler arms with up to a tenth of an interval of jitter
 * either way, so an exact comparison would drop every early tick — a provider
 * asking for the same cadence as the global one would then be polled every
 * second cycle, which is the opposite of what configuring an interval means.
 */
const DUE_SLACK = 0.15;
/**
 * Stable providers slow down (roadmap 8.5): after this many calm reads in a row
 * that all said the same thing, the provider's interval grows by `CALM_STEP`,
 * and again after as many more, up to `polling.calmCeilingMinutes`.
 */
const CALM_READS_PER_STEP = 3;
const CALM_STEP = 1.5;
const BACKOFF_BASE_MS = 500;
const BACKOFF_JITTER_MS = 250;

/**
 * How long a shared failure may wait for its last member before the summary
 * goes out without it (roadmap 3.10). Long enough for a real incident to run its
 * course, short enough that one provider stuck down does not silence everyone
 * else's recovery for a week.
 */
const SUMMARY_HOLD_MS = 6 * 3600_000;

/** FNV-1a, 32-bit: small, stable across runs, and no dependency. */
function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    h ^= value.charCodeAt(index);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Where inside the cadence this provider's request goes (roadmap 2.11).
 *
 * Anchored on the provider's id rather than its position in the list, which is
 * what makes it stable: adding or removing a provider used to shift every
 * request after it in the array onto a different offset, and a fleet that
 * re-shuffles on every configuration edit is not a stagger, it is noise. Two
 * instances watching the same provider still collide — the id is the same on
 * both — which is what the scheduler's per-instance jitter is for.
 */
export function staggerOffsetMs(
  providerId: string,
  intervalMinutes: number,
): number {
  const budget = Math.min(
    Math.round(intervalMinutes * 60_000 * STAGGER_FRACTION),
    MAX_STAGGER_MS,
  );
  if (budget <= 0) return 0;
  return hash(providerId) % budget;
}

export interface ProviderResult {
  providerId: string;
  ok: boolean;
  status?: NormalizedStatus | undefined;
  attempts: number;
  /** Wall-clock time the fetch took, retries included, stagger excluded. */
  durationMs: number;
  /**
   * Whether the successful read was a 304 whose body came from our own cache.
   * Absent when nothing measured one — a failed read, or an adapter that does
   * not report its reads. The debug panel (roadmap 5.18) is what needs it:
   * without it, "the provider answered instantly" and "we never asked" look
   * the same.
   */
  notModified?: boolean | undefined;
  /**
   * How long the page took to answer the read behind this reading, when the
   * adapter measured it. What roadmap 1.10's latency band is built from.
   */
  latencyMs?: number | undefined;
  error?: string | undefined;
  /**
   * What the reading amounted to, when the severity does not say it — a probe
   * reporting *why* it is down (roadmap 1.8). Absent on a healthy read and on
   * every adapter that reports none.
   */
  note?: string | undefined;
  /**
   * The target never answered. Set only by an adapter that tells the two apart,
   * and read across the cycle: see `looksLikeOurOwnNetwork`.
   */
  unreachable?: boolean | undefined;
}

/**
 * Whether a cycle's results are better explained by our own network than by the
 * fleet (roadmap 1.8, phase B).
 *
 * A probe reads a refused connection as an outage, correctly — from here, the
 * service is unreachable. But a container that has lost DNS or egress reads
 * *every* target that way at once, and three simultaneous outages across
 * unrelated providers is the least likely explanation on offer. The evidence is
 * the rest of the fleet: a cycle in which a status page answered normally rules
 * our own network out, whatever the probes say.
 *
 * Deliberately narrow. It needs at least two providers, since one probe failing
 * is simply one probe failing, and at least one of them unreachable rather than
 * merely reading badly — an endpoint answering 503 answered. It changes no
 * reading and silences no message: turning this into one fleet-wide alert
 * instead of N is roadmap 2.7's shape, and needs a change kind that is not
 * about a single provider.
 */
export function looksLikeOurOwnNetwork(results: ProviderResult[]): boolean {
  if (results.length < 2) return false;
  const blind = results.filter(
    (result) => !result.ok || result.unreachable === true,
  );
  return (
    blind.length === results.length &&
    results.some((result) => result.unreachable === true)
  );
}

/** The store writes one provider's read owes, run inside the cycle's transaction. */
type PendingWrite = () => Promise<{ result: ProviderResult; changes: StatusChange[] }>;

export interface CycleResult {
  changes: StatusChange[];
  results: ProviderResult[];
  startedAt: string;
  finishedAt: string;
}

export interface CycleOptions {
  /**
   * Polls every enabled provider whether its own interval has elapsed or not.
   * A manual poll from the dashboard means "ask now", so a provider on an hourly
   * cadence must not sit the request out.
   */
  ignoreSchedule?: boolean | undefined;
  /**
   * Poll only these providers, and leave everything else untouched — what a
   * provider's own push arriving means (roadmap 2.10): GitHub said something
   * changed, so read GitHub, not the fleet.
   *
   * Absent — the normal case — is every enabled provider. A cycle narrowed to
   * one provider is deliberately still a cycle: it goes through the same
   * `pollOne`, the same diff engine and the same dispatcher, so a pushed
   * reading and a polled one cannot end up being two different code paths that
   * agree only by accident. What it does not do is fold correlations, which
   * would be nonsense across a set of one.
   */
  only?: readonly string[] | undefined;
}

export interface Poller {
  runCycle(config: RuntimeConfig, options?: CycleOptions): Promise<CycleResult>;
  /**
   * The shortest cadence any enabled provider is asking for right now, in
   * minutes — which is how often the scheduler has to tick for nobody to be
   * starved. It lives here rather than in the scheduler because the answer
   * depends on stored state, not only on the configuration: a provider with an
   * open incident asks for the adaptive cadence (roadmap 2.3), and the poller
   * is the one thing that reads both.
   */
  nextIntervalMinutes(config: RuntimeConfig): Promise<number>;
}

export interface PollerDeps {
  getAdapter: (id: string) => Adapter;
  store: StateStore;
  logger: Logger;
  /**
   * Injected so a test asserts the backoff schedule and moves a provider's
   * interval along instead of waiting either out. The wall clock when absent.
   */
  clock?: Clock | undefined;
  /**
   * Second points of view for probes — roadmap 1.7. Empty or absent means a
   * probe's reading is this container's alone, which is how it always was.
   */
  outposts?: Outpost[] | undefined;
  /**
   * Where "I'm on it" is kept (roadmap 3.1). The poller's one job with it is to
   * let go: an acknowledgement belongs to a stretch of trouble, and the poller is
   * what sees that stretch end. Absent in the Light edition, which has none.
   */
  acks?: AckStore | undefined;
}

/**
 * One polling cycle over every enabled provider.
 *
 * Three properties matter more than speed here: a provider's failure is
 * isolated from the others, a failure never overwrites the last known status
 * (so it can never be mistaken for a recovery next cycle), and the warning that
 * our own monitoring is failing is sent once per streak rather than every cycle.
 */
export function createPoller(deps: PollerDeps): Poller {
  const { getAdapter, store, logger } = deps;
  const clock = deps.clock ?? systemClock;
  const sleep = (ms: number) => clock.sleep(ms);
  const now = () => clock.now();
  const outposts = deps.outposts ?? [];
  const acks = deps.acks;

  /**
   * When each provider was last reached for, attempt or not. Kept here rather
   * than read from the stored status, because a failing provider's last status
   * is the one from before the failure — scheduling off it would retry a broken
   * provider on every tick regardless of the cadence it asked for.
   *
   * In memory on purpose: after a restart every provider is due, which is what
   * an operator who just restarted the container expects to see.
   */
  const lastAttemptAt = new Map<string, number>();

  /**
   * Providers that answered `Retry-After` and when the hold runs out. In memory
   * for the same reason as the map above: a restart is an operator asking for a
   * poll now, and a hold that survived one would be a provider that stays dark
   * with nothing on the dashboard to explain it.
   */
  const holdUntil = new Map<string, number>();

  /**
   * The correlation window (roadmap 2.7): every worsening seen recently, so a
   * shared failure can be recognised across cycles rather than only inside one.
   * Providers are staggered and on their own cadences, so three pages going bad
   * together are rarely read in the same cycle.
   *
   * In memory for the same reason the two maps above are: after a restart the
   * window is empty, which costs at most one meta-event that would have folded
   * alerts the operator gets individually instead — the safe direction.
   */
  let window: WorseningReading[] = [];
  /**
   * The provider set of the correlation last announced, so a window that keeps
   * matching does not re-announce it on every cycle. A new provider joining is
   * news and re-announces; the same three still being down is not.
   */
  let announced: string | null = null;

  /**
   * The shared failure still waiting for its members (roadmap 3.10): who is in
   * it, which of them have been seen back, since when, and the cause named when
   * it was announced. While it is open the members' own recoveries are held
   * back, because they are exactly what the single summary replaces.
   *
   * In memory like the window above. After a restart nothing is open and each
   * provider's recovery is reported on its own, the direction that loses
   * nothing.
   */
  let open: {
    members: Set<string>;
    recovered: Set<string>;
    since: number;
    lead: string;
    cause: string | undefined;
    windowMinutes: number;
  } | null = null;

  /**
   * One message when a shared failure ends (roadmap 3.10), in place of one
   * "resolved" per member.
   *
   * It lives here, beside the fold that announced the failure, because it is
   * the same decision seen from the other end: which readings are news. A
   * member's recovery is dropped from `changes` while the failure is open, and
   * a single `correlated_resolved` takes their place once the last one is back.
   *
   * A member that stays down must not hold the others' recoveries for ever, so
   * after `SUMMARY_HOLD_MS` the summary goes out for the members that did
   * recover and the rest are reported on their own again.
   */
  function foldSummary(
    changes: StatusChange[],
    results: ProviderResult[],
    announcedNow: StatusChange | null,
    config: RuntimeConfig,
    at: string,
  ): void {
    if (!(config.delivery ?? DELIVERY_DEFAULTS).incidentSummary.enabled) {
      open = null;
      return;
    }
    const now = Date.parse(at);

    if (announcedNow?.correlated !== undefined) {
      const { providerIds, windowMinutes, cause } = announcedNow.correlated;
      const began = window
        .filter((reading) => providerIds.includes(reading.providerId))
        .map((reading) => Date.parse(reading.at))
        .filter((taken) => !Number.isNaN(taken));
      // A provider joining an open failure widens it rather than starting a
      // second one, and is not "recovered" for having just gone bad.
      open = {
        members: new Set([...(open?.members ?? []), ...providerIds]),
        recovered: new Set([...(open?.recovered ?? [])].filter((id) => !providerIds.includes(id))),
        since: Math.min(open?.since ?? now, now, ...began),
        lead: open?.lead ?? announcedNow.providerId,
        cause: cause ?? open?.cause,
        windowMinutes,
      };
    }
    const failure = open;
    if (failure === null) return;

    for (const result of results) {
      if (!failure.members.has(result.providerId) || result.status === undefined) continue;
      const status = result.status.overallStatus;
      if (status === "operational") failure.recovered.add(result.providerId);
      else if (status !== "unknown") failure.recovered.delete(result.providerId);
    }

    // The recoveries the summary stands in for. A member that has gone bad
    // again is no longer in `recovered`, so its next news is not swallowed.
    const kept = changes.filter(
      (change) =>
        !(
          failure.recovered.has(change.providerId) &&
          ((change.kind === "status_change" && change.currentStatus === "operational") ||
            change.kind === "incident_resolved")
        ),
    );
    changes.length = 0;
    changes.push(...kept);

    const done = failure.recovered.size >= failure.members.size;
    if (!done && now - failure.since <= SUMMARY_HOLD_MS) return;

    open = null;
    const providerIds = [...(done ? failure.members : failure.recovered)];
    if (providerIds.length === 0) return;
    changes.push({
      kind: "correlated_resolved",
      providerId: providerIds.includes(failure.lead) ? failure.lead : (providerIds[0] ?? failure.lead),
      currentStatus: "operational",
      correlated: {
        providerIds,
        windowMinutes: failure.windowMinutes,
        durationMinutes: Math.max(1, Math.round((now - failure.since) / 60_000)),
        ...(failure.cause === undefined ? {} : { cause: failure.cause }),
      },
      at,
    });
  }

  /**
   * Each status page's recent answer times, and how many slow readings in a
   * row it has given — roadmap 1.10. In memory, like the correlation window:
   * a restart costs the band its first twenty readings, which is a short spell
   * of saying nothing rather than a spell of saying something wrong.
   */
  const latencies = new Map<string, number[]>();
  const slowStreak = new Map<string, number>();
  /** Pages whose slowness has been announced, so a slow hour is one alert. */
  const slowAnnounced = new Set<string>();
  /**
   * Maintenance windows already announced ahead of time, per provider (roadmap
   * 3.3). In memory like the slow-page set above: a restart inside the lead
   * costs one repeated heads-up, which is the side of the trade an operator
   * would pick over a heads-up that was lost.
   */
  const announcedWindows = new Map<string, Set<string>>();

  async function attemptFetch(
    service: ServiceDefinition,
    config: RuntimeConfig,
  ): Promise<{
    status: NormalizedStatus;
    attempts: number;
    latencyMs?: number | undefined;
    notModified?: boolean | undefined;
    note?: ReadingNote | undefined;
  }> {
    const adapter = getAdapter(service.adapter);
    const timeoutMs = config.polling.requestTimeoutSeconds * 1000;
    let lastError: unknown;

    for (let attempt = 0; attempt < config.polling.maxRetries; attempt += 1) {
      if (attempt > 0) {
        // Exponential backoff with jitter, so a provider recovering from an
        // outage is not hit by every IsItDown instance in lockstep.
        const delay =
          BACKOFF_BASE_MS * 2 ** (attempt - 1) +
          Math.random() * BACKOFF_JITTER_MS;
        await sleep(Math.round(delay));
      }
      // The read the successful attempt made; a retried attempt's own timing
      // describes the failure, not the page we ended up reading.
      let read: StatusPageRead | undefined;
      let note: ReadingNote | undefined;
      try {
        const status = await adapter.fetchStatus(
          {
            id: service.id,
            name: service.name,
            baseUrl: service.baseUrl,
            options: service.options,
            components: service.components,
            scopeToComponents: service.scopeToComponents,
          },
          {
            timeoutMs,
            // The last note wins: an adapter that reports one reports it once
            // per reading, and a retry's note describes the attempt that stuck.
            onNote: (reported) => {
              note = reported;
            },
            onRead: (observed) => {
              read = observed;
            },
          },
        );
        return {
          status,
          attempts: attempt + 1,
          latencyMs: read?.latencyMs,
          notModified: read?.notModified,
          note,
        };
      } catch (error) {
        lastError = error;
        logger.debug("poll attempt failed", {
          providerId: service.id,
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        // A stated window is the one failure the in-cycle retries cannot help
        // with: the backoff here is seconds and the window is at least tens of
        // them, so every remaining attempt would be another request the
        // provider already refused.
        if (error instanceof RetryAfterError) break;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Every outpost's reading of one probe, or none for anything else: a status
   * page says the same from anywhere, so a second vantage point on it is noise.
   */
  async function askOutposts(
    service: ServiceDefinition,
    config: RuntimeConfig,
  ): Promise<OutpostReading[]> {
    if (outposts.length === 0) return [];
    let adapter: Adapter;
    try {
      adapter = getAdapter(service.adapter);
    } catch {
      // An unknown adapter fails the local read with the reason; nothing to ask.
      return [];
    }
    if (adapter.kind !== "probe") return [];
    const ref = { id: service.id, name: service.name, baseUrl: service.baseUrl, options: service.options };
    const readings = await Promise.all(
      outposts.map((outpost) =>
        askOutpost(outpost, service.adapter, ref, config.polling.requestTimeoutSeconds * 1000),
      ),
    );
    for (const reading of readings) {
      if ("error" in reading) {
        logger.warn("outpost did not answer", {
          providerId: service.id,
          outpost: reading.outpost,
          error: reading.error,
        });
      }
    }
    return readings;
  }

  /**
   * Folds a successful page reading into the provider's freshness — roadmap
   * 1.8 — and says so in the log the moment the reading stops looking alive.
   *
   * Pages only: a probe that reads "up" for a month is a service that stayed
   * up, not a parser that went blind. Written only when something moved, so
   * the common poll of an unchanged page costs no write.
   */
  async function trackFreshness(
    service: ServiceDefinition,
    before: ProviderRuntimeState,
    status: NormalizedStatus,
  ): Promise<void> {
    if (getAdapter(service.adapter).kind === "probe") return;
    const previousReadAt = before.last?.fetchedAt ?? null;
    const next = advanceFreshness(before.freshness, status, previousReadAt);
    if (next !== before.freshness) await store.setFreshness(service.id, next);
    // Judged as of each reading's own time: an `unchanged` verdict arrives by
    // the clock alone, with no write to hang it on.
    const was = previousReadAt === null ? null : staleReading(before.freshness, previousReadAt);
    const is = staleReading(next, status.fetchedAt);
    if (is !== null && was?.reason !== is.reason) {
      logger.warn("a provider's reading has stopped looking alive — the adapter may no longer be reading the page", {
        providerId: service.id,
        reason: is.reason,
        since: is.since,
      });
    }
  }

  /**
   * A provider's read, minus its writes: what it returns is the store work the
   * reading owes, run later by `runCycle` together with every other provider's
   * in one transaction — ALE-242. Network first and every write after is what
   * lets a cycle commit once rather than two or three times per provider, each
   * commit an fsync the event loop sits through.
   */
  async function pollOne(
    service: ServiceDefinition,
    config: RuntimeConfig,
    options: CycleOptions,
  ): Promise<PendingWrite> {
    // Spread the requests across the cadence rather than firing every provider
    // on the same millisecond of every cycle. A manual poll skips it: the
    // operator pressed the button and is watching, so a deliberate wait of up
    // to a fifth of a minute is a dashboard that looks stuck.
    if (options.ignoreSchedule !== true) {
      await sleep(
        staggerOffsetMs(
          service.id,
          configuredIntervalMinutes(service, config.polling),
        ),
      );
    }

    const before = await store.getState(service.id);

    const startedAt = now();
    // Asked alongside the local read rather than after it, so an outpost costs
    // a provider no time of its own. Never rejects: a silent outpost abstains.
    const remote = askOutposts(service, config);
    let outcome: Awaited<ReturnType<typeof attemptFetch>>;
    try {
      outcome = await attemptFetch(service, config);
      const decided = decideByConsensus(
        { status: outcome.status, note: outcome.note },
        await remote,
      );
      // The operator's own maintenance windows (roadmap 5.3) join the reading
      // here, before the engine sees it, so they silence and announce exactly
      // as a window the page published would.
      outcome = {
        ...outcome,
        status: withOperatorMaintenance(decided.status, service.maintenanceWindows),
        note: decided.note,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A provider that said "not now" is held off until it said to come back
      // (roadmap 2.12). Still a failed read — the failure count and the
      // monitoring warning behind it are how an operator finds out that we
      // have stopped being able to read a page — but asking again on the next
      // tick is exactly what the header exists to stop.
      if (error instanceof RetryAfterError) {
        // The injected clock, not the wall one: it is compared against the
        // cycle's own `at` in `isDue`, and two clocks there is a hold that
        // either never expires or never applies.
        const until = now() + error.retryAfterMs;
        holdUntil.set(service.id, until);
        logger.warn("provider asked to be left alone", {
          providerId: service.id,
          retryAfterMs: error.retryAfterMs,
          until: new Date(until).toISOString(),
        });
      }
      const durationMs = now() - startedAt;
      return async () => {
        const failureCount = await store.recordFailure(service.id);
        logger.warn("provider poll failed", {
          providerId: service.id,
          failureCount,
          attempts: config.polling.maxRetries,
          error: message,
        });

        const changes: StatusChange[] = [];
        if (
          failureCount >= config.polling.failureThreshold &&
          !before.degradedNotified
        ) {
          changes.push({
            kind: "monitoring_degraded",
            providerId: service.id,
            currentStatus: before.last?.overallStatus ?? "unknown",
            failureCount,
            at: new Date(now()).toISOString(),
          });
          await store.setDegradedNotified(service.id, true);
        }

        return {
          result: {
            providerId: service.id,
            ok: false,
            attempts: config.polling.maxRetries,
            durationMs,
            error: message,
          },
          changes,
        };
      };
    }

    // Ask the engine what is news, against the state read before this save.
    // The gate is what flap damping and a mute are expressed through: both
    // decide whether a reading notifies, so both belong on this one path
    // rather than anywhere a message could be sent from.
    const gate = confirmedChanges(outcome.status, {
      baseline: before.notifyBaseline,
      last: before.last,
      pending: before.pending,
      confirmations: config.polling.confirmSamples,
      // Pressed and planned mutes alike (roadmap 5.2), folded into one instant.
      mutedUntil: effectiveMutedUntil(service, outcome.status.fetchedAt),
    });
    const changes = gate.changes;
    const durationMs = now() - startedAt;
    const read = outcome;
    return async () => {
      await store.saveStatus(read.status, {
        latencyMs: read.latencyMs,
        // Read off the adapter that took this reading, not off the service row:
        // the service says which adapter, the adapter says which revision of it,
        // and only the second one changes without the configuration changing.
        adapterVersion: getAdapter(service.adapter).version ?? 1,
      });
      await store.saveNotifyState(service.id, gate.baseline, gate.pending);
      // The trouble an acknowledgement was given for is over once the provider is
      // calm *and* has nothing open — the same two things `inTrouble` reads. Judged
      // on the reading rather than on a resolving change, because a mute or a
      // maintenance window swallows that change, and an acknowledgement left
      // behind would silence the escalation of the next, unrelated outage.
      if (
        acks !== undefined &&
        read.status.overallStatus === "operational" &&
        read.status.activeIncidents.length === 0
      ) {
        await acks.clearAck(service.id);
      }
      await trackFreshness(service, before, read.status);
      if (before.failureCount > 0) await store.clearFailures(service.id);
      if (before.degradedNotified)
        await store.setDegradedNotified(service.id, false);

      return {
        result: {
          providerId: service.id,
          ok: true,
          status: read.status,
          attempts: read.attempts,
          durationMs,
          ...(read.notModified === undefined
            ? {}
            : { notModified: read.notModified }),
          ...(read.latencyMs === undefined ? {} : { latencyMs: read.latencyMs }),
          ...(read.note === undefined ? {} : { note: read.note.text }),
          ...(read.note?.unreachable === true ? { unreachable: true } : {}),
        },
        changes,
      };
    };
  }

  /**
   * Whether the provider's last reading was anything but calm.
   *
   * An open incident or a status worse than operational counts; `unknown` does
   * not. `unknown` is what a provider we have never read successfully looks
   * like, and polling a page we cannot parse every minute would hammer it for
   * nothing — a failing fetch is already the retry and failure-threshold
   * path's business, not this one's.
   */
  function inTrouble(state: ProviderRuntimeState): boolean {
    const last = state.last;
    if (last === null) return false;
    return (
      last.activeIncidents.length > 0 ||
      (last.overallStatus !== "operational" && last.overallStatus !== "unknown")
    );
  }

  /**
   * How long each stable provider has kept saying the same thing (roadmap 8.5):
   * what its last calm reading said, and how many calm reads in a row said it.
   *
   * In memory like the maps above: after a restart every provider is back on
   * its own cadence and has to earn the slowdown again, which is the safe
   * direction.
   */
  const calm = new Map<string, { said: string; reads: number }>();

  /** What a reading says, without when it was taken — two identical pages compare equal. */
  function sayingOf(last: NormalizedStatus): string {
    return JSON.stringify([last.overallStatus, last.activeIncidents, last.components, last.maintenances]);
  }

  /**
   * Counts a cycle's reads towards each provider's calm streak. A failed read,
   * a reading in trouble, or one that says anything new ends the streak — the
   * provider is back on its own cadence for its very next read.
   */
  async function countCalm(results: readonly ProviderResult[]): Promise<void> {
    for (const result of results) {
      const state = result.ok ? await store.getState(result.providerId) : null;
      const last = state?.last ?? null;
      if (state === null || last === null || inTrouble(state)) {
        calm.delete(result.providerId);
        continue;
      }
      const said = sayingOf(last);
      const before = calm.get(result.providerId);
      calm.set(result.providerId, {
        said,
        reads: before !== undefined && before.said === said ? before.reads + 1 : 1,
      });
    }
  }

  /**
   * How far a stable provider has been slowed, as an interval in minutes, or
   * `undefined` when it is not slowed at all (roadmap 8.5).
   *
   * Never for a probe: an HTTP, TCP or DNS check is the operator's own
   * detection, and its delay is the whole point of it. Never while a provider
   * this one runs on is in trouble either — "GitHub is down" is exactly when the
   * things built on it have to be watched at their own pace again.
   */
  async function calmIntervalMinutes(
    service: ServiceDefinition,
    config: RuntimeConfig,
    configured: number,
  ): Promise<number | undefined> {
    const ceiling = Math.min(config.polling.calmCeilingMinutes ?? 0, CALM_CEILING_MAX_MINUTES);
    if (ceiling <= configured) return undefined;
    const steps = Math.floor((calm.get(service.id)?.reads ?? 0) / CALM_READS_PER_STEP);
    if (steps === 0) return undefined;
    let kind: string | undefined;
    try {
      kind = getAdapter(service.adapter).kind;
    } catch {
      return undefined;
    }
    if (kind === "probe") return undefined;
    for (const upstream of service.dependsOn ?? []) {
      if (inTrouble(await store.getState(upstream))) return undefined;
    }
    return Math.min(ceiling, configured * CALM_STEP ** steps);
  }

  /**
   * How often this provider wants to be polled: its own interval, the global
   * one when it has none, the adaptive cadence while it is in trouble, and a
   * slower one once it has been calm for long enough (roadmap 8.5).
   *
   * The adaptive value is taken as a *minimum* against what was configured,
   * never as a replacement: a provider deliberately put on an hourly cadence
   * still gets watched closely through its incident, and one already polled
   * more often than the adaptive cadence is not slowed down by having one.
   */
  async function effectiveIntervalMinutes(
    service: ServiceDefinition,
    config: RuntimeConfig,
    state: ProviderRuntimeState,
  ): Promise<number> {
    const configured = configuredIntervalMinutes(service, config.polling);
    if (inTrouble(state)) {
      if (!config.polling.adaptivePolling) return configured;
      return Math.min(configured, config.polling.adaptiveIntervalMinutes);
    }
    return (await calmIntervalMinutes(service, config, configured)) ?? configured;
  }

  /**
   * The scheduler ticks at the shortest cadence anything asked for, so every
   * provider on a slower one has to sit ticks out here. That now includes the
   * providers with no interval of their own: before adaptive polling the tick
   * *was* the global cadence and they could simply follow it, but a single
   * provider in trouble pulls the tick down to the adaptive cadence, and the
   * rest of the fleet must not come along with it.
   */
  async function isDue(
    service: ServiceDefinition,
    at: number,
    config: RuntimeConfig,
  ): Promise<boolean> {
    const held = holdUntil.get(service.id);
    if (held !== undefined) {
      if (at < held) return false;
      // Spent: dropped rather than left to be compared against forever, so the
      // map holds only live holds and a provider cannot be skipped twice for
      // the same 429.
      holdUntil.delete(service.id);
    }
    const last = lastAttemptAt.get(service.id);
    if (last === undefined) return true;
    const interval = await effectiveIntervalMinutes(
      service,
      config,
      await store.getState(service.id),
    );
    return at - last >= interval * 60_000 * (1 - DUE_SLACK);
  }

  /**
   * Folds this cycle's worsenings into one shared-failure change when enough
   * providers went bad inside the window (roadmap 2.7).
   *
   * The suppression rule is deliberately small: the member alerts *from this
   * cycle* are dropped and replaced by the one change, and nothing else is.
   * Alerts that already went out in an earlier cycle have been read; a provider
   * that joins the window later still gets its own alert, because a fourth
   * provider going down is news the meta-event did not already carry.
   *
   * Mutates `changes` rather than returning a new list: it is this cycle's
   * outbound set, and having two lists in flight is how one of them ends up
   * being the one that is sent.
   */
  function foldCorrelated(
    changes: StatusChange[],
    config: RuntimeConfig,
    at: string,
  ): StatusChange | null {
    const { correlationThreshold, correlationWindowMinutes } = config.polling;
    if (correlationThreshold < 2) return null;

    const fresh = worseningsIn(changes);
    const opens = Date.parse(at) - correlationWindowMinutes * 60_000;
    window = [...window, ...fresh].filter((reading) => {
      const taken = Date.parse(reading.at);
      return !Number.isNaN(taken) && taken >= opens;
    });

    const correlated = correlatedOutage({
      recent: window,
      windowMinutes: correlationWindowMinutes,
      threshold: correlationThreshold,
      at,
      dependsOn: new Map(
        config.services.flatMap((service) =>
          service.dependsOn === undefined
            ? []
            : [[service.id, service.dependsOn] as const],
        ),
      ),
    });
    if (correlated === null) {
      announced = null;
      return null;
    }

    const members = new Set(correlated.correlated?.providerIds ?? []);
    const signature = [...members].sort().join(",");
    // The same providers still being down is not news a second time; a new one
    // joining them is, so the set is what decides rather than a cooldown.
    if (signature === announced) return null;
    announced = signature;

    const folded = changes.filter(
      (change) =>
        !members.has(change.providerId) || worseningsIn([change]).length === 0,
    );
    changes.length = 0;
    changes.push(...folded, correlated);
    return correlated;
  }

  /**
   * The silent-outage cross-check (roadmap 1.10): a probe that cannot reach a
   * service whose provider's page still claims to be operational.
   *
   * Runs on this cycle's probe readings against the provider's *stored* state,
   * because the two are separate services on separate cadences and are rarely
   * read in the same cycle. It adds a change rather than replacing one: the
   * probe's own alert still stands, and this says the thing the probe cannot —
   * that the page has not caught up.
   */
  async function crossCheck(
    results: ProviderResult[],
    config: RuntimeConfig,
    at: string,
  ): Promise<StatusChange[]> {
    const probes = config.services.filter(
      (service) => service.enabled && service.crossChecks !== undefined,
    );
    if (probes.length === 0) return [];
    const byId = new Map(results.map((result) => [result.providerId, result]));
    const changes: StatusChange[] = [];

    for (const probe of probes) {
      // `crossChecks` may name one component (`provider#component`), which only
      // narrows what the trust card compares against (roadmap 8.1). The
      // silent-outage check below is about a page claiming nothing at all is
      // wrong, so it reads the provider either way.
      const declared = probe.crossChecks as string;
      const target = componentTargetOf(declared)?.providerId ?? declared;
      const reading = byId.get(probe.id);
      // Not polled this cycle: its last reading has already been judged, and
      // re-judging it here would re-accuse the page every cycle in between.
      if (reading === undefined) continue;

      const page = config.services.find((service) => service.id === target);
      if (page === undefined || !page.enabled) {
        logger.warn(
          "a probe cross-checks a provider that is not being polled",
          {
            providerId: probe.id,
            crossChecks: target,
          },
        );
        continue;
      }

      const state = await store.getState(target);
      const change =
        reading.ok && reading.status !== undefined
          ? silentOutage({
              probe: {
                id: probe.id,
                status: reading.status.overallStatus,
                note: reading.note,
              },
              page:
                state.last === null
                  ? null
                  : {
                      id: target,
                      status: state.last.overallStatus,
                      openIncidents: state.last.activeIncidents.length,
                      // Roadmap 9.1. Resolved here rather than stored, so a
                      // provider that never said follows the rule instead of
                      // carrying a copy of it taken the day it was added.
                      authority: authorityOf(page, getAdapter(page.adapter)),
                    },
              at,
            })
          : null;

      // The open disagreement is the provider's stored suspicion (roadmap
      // 1.3), one per accusing probe. Kept in the store rather than in memory,
      // so the dashboard can show it and a restart neither forgets it nor
      // announces it a second time.
      const others = state.suspicions.filter((suspicion) => suspicion.probeId !== probe.id);
      const existing = state.suspicions.find((suspicion) => suspicion.probeId === probe.id);

      if (change === null) {
        // Dropped the moment the two agree, so the next disagreement is news.
        if (existing !== undefined) await store.setSuspicions(target, others);
        continue;
      }

      const suspicion: Suspicion = {
        status: change.currentStatus,
        probeId: probe.id,
        since: existing?.since ?? at,
        ...(reading.note === undefined ? {} : { note: reading.note }),
      };
      if (existing === undefined || existing.status !== suspicion.status || existing.note !== suspicion.note) {
        await store.setSuspicions(target, [...others, suspicion]);
      }
      // Said once per disagreement: a page that stays wrong for an hour is one
      // alert, the way a failing fetch is one `monitoring_degraded`.
      if (existing !== undefined) continue;
      changes.push(change);
    }
    return changes;
  }

  /**
   * Status pages answering far slower than they usually do — roadmap 1.10.
   *
   * Judged across the cycle rather than inside `pollOne`, for the reason the
   * cross-check is: a slow container makes every page slow at once, and only
   * the whole cycle can tell that apart from one page in trouble. When every
   * page that could be judged came in slow, the readings say something about
   * our network, so none of them is announced — or folded into a band, where
   * an evening of our own congestion would teach it that slow is normal.
   *
   * Two slow readings in a row before anything is said: one is a page that
   * stalled for a moment, which is the most ordinary thing a request does.
   */
  function judgeLatency(
    results: ProviderResult[],
    config: RuntimeConfig,
  ): StatusChange[] {
    const judged: {
      service: ServiceDefinition;
      status: NormalizedStatus;
      latencyMs: number;
      slow: StatusChange | null;
    }[] = [];
    for (const result of results) {
      if (!result.ok || result.status === undefined || result.latencyMs === undefined) continue;
      // A 304 answers without the body, so it is faster by construction; a band
      // mixing both would call every full read an anomaly.
      if (result.notModified === true) continue;
      const service = config.services.find((candidate) => candidate.id === result.providerId);
      if (service === undefined) continue;
      // A probe's answer time is the service itself, which is what its reading
      // already says; this is about the page that describes a service.
      if (getAdapter(service.adapter).kind === "probe") continue;
      judged.push({
        service,
        status: result.status,
        latencyMs: result.latencyMs,
        slow: slowStatusPage({
          providerId: service.id,
          status: result.status.overallStatus,
          latencyMs: result.latencyMs,
          recentMs: latencies.get(service.id) ?? [],
          at: result.status.fetchedAt,
        }),
      });
    }

    const slow = judged.filter((entry) => entry.slow !== null);
    if (slow.length >= 2 && slow.length === judged.length) {
      logger.warn("every status page answered slowly this cycle — looks like our own network, not theirs", {
        providers: slow.length,
      });
      return [];
    }

    const changes: StatusChange[] = [];
    for (const { service, status, latencyMs, slow: change } of judged) {
      latencies.set(service.id, pushLatency(latencies.get(service.id) ?? [], latencyMs));
      if (change === null) {
        slowStreak.delete(service.id);
        slowAnnounced.delete(service.id);
        continue;
      }
      const streak = (slowStreak.get(service.id) ?? 0) + 1;
      slowStreak.set(service.id, streak);
      if (streak < 2 || slowAnnounced.has(service.id)) continue;
      // The operator's "I know" and the provider's declared window both cover a
      // slow page as much as they cover anything else about it.
      if (effectiveMutedUntil(service, status.fetchedAt) !== null) continue;
      if (activeWindows(status).length > 0) continue;
      slowAnnounced.add(service.id);
      logger.warn("a status page is answering far slower than it usually does", {
        providerId: service.id,
        latencyMs: change.latency?.latencyMs,
        medianMs: change.latency?.medianMs,
      });
      changes.push(change);
    }
    // A provider removed from configuration must not keep its window.
    const known = new Set(config.services.map((service) => service.id));
    for (const id of latencies.keys()) {
      if (known.has(id)) continue;
      latencies.delete(id);
      slowStreak.delete(id);
      slowAnnounced.delete(id);
    }
    return changes;
  }

  /**
   * Declared windows about to open — roadmap 3.3.
   *
   * Said once per window, when the first reading finds it inside the lead. The
   * mute and a window already running both mean "I know" and are answered here
   * as they are everywhere else — and answered *before* the window is marked as
   * said, so lifting a mute still gets the operator the heads-up they asked
   * not to hear while it was on.
   */
  function judgeUpcoming(results: ProviderResult[], config: RuntimeConfig): StatusChange[] {
    const notice = (config.delivery ?? DELIVERY_DEFAULTS).maintenanceNotice;
    if (!notice.enabled) {
      announcedWindows.clear();
      return [];
    }

    const changes: StatusChange[] = [];
    for (const result of results) {
      if (!result.ok || result.status === undefined) continue;
      const service = config.services.find((candidate) => candidate.id === result.providerId);
      if (service === undefined) continue;
      const { status } = result;

      // Forgotten once the provider stops listing it, so a window id reused a
      // month later is announced again rather than treated as already said.
      const listed = new Set(status.maintenances.map((window) => window.id));
      const said = new Set([...(announcedWindows.get(service.id) ?? [])].filter((id) => listed.has(id)));
      announcedWindows.set(service.id, said);

      if (effectiveMutedUntil(service, status.fetchedAt) !== null) continue;
      if (activeWindows(status).length > 0) continue;
      for (const change of upcomingMaintenance({
        status,
        leadMinutes: notice.leadMinutes,
        at: status.fetchedAt,
      })) {
        const id = change.maintenance?.id;
        if (id === undefined || said.has(id)) continue;
        said.add(id);
        logger.info("a maintenance window is about to open", {
          providerId: service.id,
          windowId: id,
          startsInMinutes: change.startsInMinutes,
        });
        changes.push(change);
      }
    }
    // A provider removed from configuration must not keep its memory.
    const known = new Set(config.services.map((service) => service.id));
    for (const id of announcedWindows.keys()) {
      if (!known.has(id)) announcedWindows.delete(id);
    }
    return changes;
  }

  return {
    async nextIntervalMinutes(config: RuntimeConfig): Promise<number> {
      let shortest = config.polling.intervalMinutes;
      for (const service of config.services) {
        if (!service.enabled) continue;
        shortest = Math.min(
          shortest,
          await effectiveIntervalMinutes(
            service,
            config,
            await store.getState(service.id),
          ),
        );
      }
      return shortest;
    },

    async runCycle(
      config: RuntimeConfig,
      options: CycleOptions = {},
    ): Promise<CycleResult> {
      const startedAt = new Date(now()).toISOString();
      const at = now();
      // A loop rather than `filter`: whether a provider is due now depends on
      // its stored state, and reading that is asynchronous.
      const enabled: ServiceDefinition[] = [];
      const narrowed =
        options.only === undefined ? null : new Set(options.only);
      for (const service of config.services) {
        if (!service.enabled) continue;
        // Narrowed before the schedule is consulted: a push is a reason to read
        // this provider, and the other providers are not being asked at all.
        if (narrowed !== null && !narrowed.has(service.id)) continue;
        // A manual poll overrides the schedule, a `Retry-After` hold included:
        // the operator asked for one request now, which is not the hammering
        // the hold exists to prevent.
        if (
          options.ignoreSchedule === true ||
          (await isDue(service, at, config))
        )
          enabled.push(service);
      }
      for (const service of enabled) lastAttemptAt.set(service.id, at);
      // A provider removed from the configuration must not keep its slot here,
      // or a long-lived process accumulates one per id it has ever seen.
      const known = new Set(config.services.map((service) => service.id));
      for (const id of lastAttemptAt.keys()) {
        if (!known.has(id)) lastAttemptAt.delete(id);
      }
      for (const id of holdUntil.keys()) {
        if (!known.has(id)) holdUntil.delete(id);
      }
      for (const id of calm.keys()) {
        if (!known.has(id)) calm.delete(id);
      }

      const settled = await Promise.allSettled(
        enabled.map((service) =>
          // One span per provider read — roadmap 6.10. Here rather than inside
          // `pollOne` so the span covers the stagger wait too: "this provider
          // took 14 seconds" has to include the seconds it spent deliberately
          // waiting, or the trace explains a slow cycle with nothing in it.
          tracer().span(
            "provider.read",
            {
              "isitdown.provider": service.id,
              "isitdown.adapter": service.adapter,
            },
            () => pollOne(service, config, options),
          ),
        ),
      );

      const results: ProviderResult[] = [];
      const changes: StatusChange[] = [];
      const crashed = (service: ServiceDefinition | undefined, reason: unknown): void => {
        // Only a bug in the poller itself, or a store that throws, can land
        // here; a provider's own failure is already handled inside pollOne.
        const message = reason instanceof Error ? reason.message : String(reason);
        logger.error("polling a provider crashed unexpectedly", {
          providerId: service?.id,
          error: message,
        });
        results.push({
          providerId: service?.id ?? "unknown",
          ok: false,
          attempts: 0,
          durationMs: 0,
          error: message,
        });
      };
      // Every read is in, so the writes they owe go in one transaction: one
      // commit for the cycle. Each provider's writes are a unit of their own
      // inside it, so a write that throws costs its own provider and nothing
      // else, as a failed read does.
      try {
        await store.transaction(async () => {
          for (const [index, outcome] of settled.entries()) {
            if (outcome.status === "rejected") {
              crashed(enabled[index], outcome.reason);
              continue;
            }
            try {
              const written = await store.transaction(outcome.value);
              results.push(written.result);
              changes.push(...written.changes);
            } catch (error) {
              crashed(enabled[index], error);
            }
          }
        });
      } catch (error) {
        // The commit itself failed, or the store lost the transaction under a
        // full disk: nothing this cycle read is recorded. Nothing of it is
        // announced either — the next cycle compares against the state before
        // this one, so it finds the same news and says it then, once.
        const message = error instanceof Error ? error.message : String(error);
        logger.error("a poll cycle's writes were lost — nothing from it is recorded or announced", {
          error: message,
        });
        changes.length = 0;
        for (const [index, result] of results.entries()) {
          if (!result.ok) continue;
          results[index] = {
            providerId: result.providerId,
            ok: false,
            attempts: result.attempts,
            durationMs: result.durationMs,
            error: message,
          };
        }
      }

      await countCalm(results);

      if (looksLikeOurOwnNetwork(results)) {
        // Said once, with the fleet as the evidence. Every reading in the cycle
        // still stands on its own — nothing here suppresses an alert, because
        // from this container those services really are unreachable — but the
        // operator reading three "down" messages at once deserves to find this
        // line in the log and this sentence in the diagnostics panel.
        logger.warn(
          "every provider in this cycle failed or never answered — this looks like a local network failure",
          {
            providers: results.length,
          },
        );
        for (const result of results) {
          if (result.unreachable !== true) continue;
          result.note =
            `${result.note ?? ""} — and nothing else answered in this cycle either, so this looks like a failure on our side rather than theirs`.trim();
        }
      }

      const finishedAt = new Date(now()).toISOString();

      // Before the fold: a page caught claiming to be fine is not a worsening
      // the correlation window should count. Skipped entirely when the cycle
      // already looks like our own network failing — a container that cannot
      // reach anything must not spend that outage accusing status pages of
      // lying.
      if (!looksLikeOurOwnNetwork(results)) {
        changes.push(...(await crossCheck(results, config, finishedAt)));
      }

      changes.push(...judgeLatency(results, config));
      changes.push(...judgeUpcoming(results, config));

      const correlated = foldCorrelated(changes, config, finishedAt);
      foldSummary(changes, results, correlated, config, finishedAt);
      if (correlated !== null) {
        logger.warn(
          "several providers went bad inside the correlation window — reporting one shared failure",
          {
            providers: correlated.correlated?.providerIds,
            windowMinutes: correlated.correlated?.windowMinutes,
          },
        );
      }

      logger.info("poll cycle finished", {
        providers: results.length,
        skipped:
          config.services.filter((service) => service.enabled).length -
          enabled.length,
        failed: results.filter((result) => !result.ok).length,
        changes: changes.length,
      });
      return { changes, results, startedAt, finishedAt };
    },
  };
}
