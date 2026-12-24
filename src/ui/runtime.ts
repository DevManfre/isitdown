import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { getAdapter } from "../adapters/index.ts";
import type { Adapter } from "../core/adapter.interface.ts";
import type { SummaryDeps } from "./incidentSummary.ts";
import type { PromDeps } from "./operatorSeries.ts";
import { registerPluginAdapters } from "../adapters/plugins.ts";
import type { ChannelConfig, ConfigSource, ServiceDefinition } from "../core/configSource.interface.ts";
import { createLogger, parseLogLevel, type Logger } from "../core/logger.ts";
import { createDeprecationLedger, type DeprecationLedger } from "./deprecations.ts";
import type { Dispatcher } from "../core/dispatcher.interface.ts";
import { createDispatcher } from "../core/notificationDispatcher.ts";
import type { Notifier } from "../core/notifier.interface.ts";
import { readOutposts } from "../core/outpost.ts";
import { createPoller, type CycleResult } from "../core/poller.ts";
import { createKumaPush, readKumaPush } from "../core/kumaPush.ts";
import { readHeartbeatTarget } from "../core/outboundHeartbeat.ts";
import { createScheduler, dispatchContextOf, type Scheduler } from "../core/scheduler.ts";
import { initTracing, tracer } from "../core/tracing.ts";
import { createWebPushNotifier } from "../notifiers/webpush.notifier.ts";
import { buildNotifiers } from "../notifiers/index.ts";
import { createChannelTopics, readTopicTargets } from "../notifiers/channelTopic.ts";
import { createMqttDiscovery } from "../notifiers/mqtt.discovery.ts";
import { createApp } from "./app.ts";
import { createAdapterDebugStore, type AdapterDebugStore } from "./adapterDebug.ts";
import { seedSelfMonitor, useSelfMonitor } from "./selfMonitor.ts";
import { createFireDrills, type FireDrills } from "./fireDrill.ts";
import { createBackupScheduler, type BackupScheduler } from "./backupSchedule.ts";
import { createBackfillService, type BackfillService } from "./backfill.ts";
import { readSettings, writeSettings } from "./dbSettings.ts";
import { listServices, purgeExpiredServices } from "./dbServices.ts";
import { createDbConfigSource } from "./dbConfigSource.ts";
import { migrate } from "./db/migrate.ts";
import { openDatabase } from "./db/open.ts";
import { seedDefaults } from "./db/seed.ts";
import { loadGeoTables } from "./geo/resolveLocation.ts";
import { createHistoryService } from "./history.ts";
import { costRatesOf } from "./outageCost.ts";
import { createReliabilityService } from "./reliability.ts";
import { createCoincidenceService } from "./coincidence.ts";
import { createLiveEvents, type LiveEvents } from "./liveEvents.ts";
import { buildStatusBody, type StatusBody } from "./statusBody.ts";
import { diffStatus, type StatusPatch } from "./statusDiff.ts";
import type { HistoryStore } from "./historyStore.interface.ts";
import { createMapLane, type MapLane } from "./mapLane.ts";
import { createMapStore, type MapStore } from "./mapStore.ts";
import { createApiTokenStore, type ApiTokenStore } from "./dbApiTokens.ts";
import { RATE_LIMIT_KINDS } from "./rateLimit.ts";
import { createMetricsRegistry, type MetricsRegistry } from "../core/metrics.ts";
import { componentTargetOf, inQuietHours } from "../core/routing.ts";
import { createReportService, reportPeriod } from "./periodicReport.ts";
import { weekKey } from "../core/onCall.ts";
import type { StatusChange } from "../core/types.ts";
import { createChartService } from "./uptimeChart.ts";
import { createSlaService, rememberSlaNotice, slaAlreadyTold } from "./sla.ts";
import { createTrustService, type TrustPair } from "./trust.ts";
import { createRevisionService, type RevisionService } from "./incidentRevisions.ts";
import { createCatalogFeed, CATALOG_CHECK_INTERVAL_MS, type CatalogFeed } from "./catalogFeed.ts";
import { createSqlitePushSubscriptionStore, type SqlitePushSubscriptionStore } from "./sqlitePushSubscriptionStore.ts";
import { loadSecretsFile, type SecretsFile } from "./secretsFile.ts";
import { createSqliteStateStore } from "./sqliteStateStore.ts";
import { seedFirstBoot, seedRequested } from "./firstBootSeed.ts";
import { configSourceRequested, createManagedConfig, type ManagedConfig } from "./managedConfig.ts";
import { demoRequested, useDemoSeed } from "./demoSeed.ts";
import { createUpdateChecker, CHECK_INTERVAL_MS as UPDATE_CHECK_INTERVAL_MS, type UpdateChecker } from "./updateCheck.ts";
import { ensureVapidKeys } from "./vapidKeys.ts";
import { useHeartbeatLedger, type HeartbeatLedger } from "./heartbeats.ts";

const PRUNE_INTERVAL_MS = 24 * 3600 * 1000;
const NOTIFICATION_FEED_LIMIT = 200;

export interface UiRuntimeOptions {
  dbPath: string;
  env: NodeJS.ProcessEnv;
  logger?: Logger | undefined;
  /** Seed the three starter providers into an empty database. Defaults on; the server turns it off. */
  seedProviders?: boolean | undefined;
  /**
   * Add the instance's own row (roadmap 10.6) on the first boot that has not.
   * Off by default, so a test's fleet is the one it built; the server turns it on.
   */
  seedSelfMonitor?: boolean | undefined;
  /** Test seams for the incident summary (roadmap 6.10); see `UiRuntimeCore`. */
  getAdapter?: ((id: string) => Adapter) | undefined;
  summaryDeps?: Partial<Omit<SummaryDeps, "env">> | undefined;
  seriesDeps?: Omit<PromDeps, "env"> | undefined;
}

/**
 * Everything the HTTP layer needs. Split from `UiRuntime` so `createApp` can take
 * the runtime it serves without the two types depending on each other.
 */
export interface UiRuntimeCore {
  db: DatabaseSync;
  /**
   * Where the database file lives, which is also where `secrets.env` sits
   * beside it. Carried so the backup route can say which of the two a download
   * covers (roadmap 4.4) without rebuilding the path from an environment
   * variable the runtime already read.
   */
  dbPath: string;
  /** The process environment secrets are resolved from; never serialised. */
  env: NodeJS.ProcessEnv;
  /**
   * Test seams for roadmap 6.10's incident summary: the adapter registry and
   * the model clients. Absent in production, where the real ones are used.
   */
  getAdapter?: ((id: string) => Adapter) | undefined;
  summaryDeps?: Partial<Omit<SummaryDeps, "env">> | undefined;
  /** Test seam for roadmap 6.11's Prometheus reads. */
  seriesDeps?: Omit<PromDeps, "env"> | undefined;
  /**
   * Credentials saved from the dashboard, applied to `env` on load — which is
   * what lets a save take effect without recreating the container.
   */
  secrets: SecretsFile;
  dispatcher: Dispatcher;
  /**
   * Channels whose messages may carry Ack and Mute because something is
   * listening for the press (roadmap 3.1). Web push is in from the start — its
   * buttons call this process's own routes — and `server.ts` adds `telegram`
   * once the bot is actually polling: a button drawn before anything can answer
   * it is a button that does nothing, which is worse than none.
   */
  interactiveChannels: Set<string>;
  store: HistoryStore;
  history: ReturnType<typeof createHistoryService>;
  reliability: ReturnType<typeof createReliabilityService>;
  coincidence: ReturnType<typeof createCoincidenceService>;
  /** The operator's timezone preference, read fresh — roadmap 10.7. */
  timeZone(): string;
  /** Monthly targets and what the month has spent of them — roadmap 4.13. */
  sla: ReturnType<typeof createSlaService>;
  /** How closely each cross-checked page tracked what a probe observed — roadmap 8.1. */
  trust: ReturnType<typeof createTrustService>;
  /**
   * Every probe/page pair a trust card can be built for. Derived from
   * `crossChecks`, so a fleet with no probe has none and the surface is absent
   * rather than empty.
   */
  trustPairs(): TrustPair[];
  /**
   * Resolved incidents read back from each provider's feed, and the edits made
   * to them since — roadmap 1.11. Built here, run by the server, like backfill.
   */
  revisions: RevisionService;
  configSource: ConfigSource;
  /** The `config.yml` this installation follows, if any — roadmap 7.14. */
  managed: ManagedConfig;
  scheduler: Scheduler;
  /** Fire drills — roadmap 15.10. */
  drills: FireDrills;
  /** Built here, run by the server at boot — never by the runtime builder, so tests stay offline. */
  backfill: BackfillService;
  mapStore: MapStore;
  /** Named, scoped, revocable API tokens — roadmap 9.11. */
  apiTokens: ApiTokenStore;
  /** The Prometheus scrape surface, fed by the dispatcher and the scheduler. */
  metrics: MetricsRegistry;
  /** The push channel behind `GET /events`; published to as each cycle finishes. */
  live: LiveEvents;
  pushSubscriptions: SqlitePushSubscriptionStore;
  /** Dead-man's-switch pings (roadmap 2.5), read by the `heartbeat` adapter. */
  heartbeats: HeartbeatLedger;
  /**
   * The last few adapter outcomes per provider, behind `GET /debug/adapters`
   * (roadmap 5.18). In memory: diagnostics for the run in front of you.
   */
  adapterDebug: AdapterDebugStore;
  /** Roadmap 10.1: scheduled backups into a mounted folder. */
  backups: BackupScheduler;
  /** Roadmap 15.11a: the opt-in "is a newer version out" check against GHCR. */
  updateCheck: UpdateChecker;
  /** The provider catalog in force, and its opt-in signed updates — roadmap 2.2. */
  catalogFeed: CatalogFeed;
  /**
   * The shared registry cannot build `webpush` on its own: that channel needs the
   * device list, which only this edition has. Composed once here so the scheduler
   * and the "send test" route build exactly the same set of channels.
   */
  buildNotifiers: (channels: ChannelConfig[]) => Notifier[];
  /**
   * Started by the server, like the scheduler — never by the runtime builder,
   * so tests stay offline and can drive `refresh()` explicitly.
   */
  mapLane: MapLane;
  logger: Logger;
  /** Deprecated surfaces served since start (roadmap 16.3), for the headers and the usage report. */
  deprecations: DeprecationLedger;
  /** Every configured provider, including disabled ones — the dashboard shows both. */
  listAllServices(): ServiceDefinition[];
  /**
   * Just the ids of the enabled ones. The history, incident and notification
   * views are about what IsItDown is watching, so they scope their queries to
   * this; the config and settings surfaces keep using `listAllServices`.
   */
  enabledProviderIds(): string[];
  providerCount(): number;
  lastCycleAt(): string | null;
  /**
   * The last cycle's own outcome, for readiness (roadmap 6.9): `lastCycleAt`
   * answers "when", and a cycle that finished on time having read nothing is
   * exactly the failure readiness exists to report. `null` until one completes.
   */
  lastCycleSummary(): { finishedAt: string; providers: number; failed: number } | null;
  notificationFeedLimit: number;
  close(): Promise<void>;
}

export interface UiRuntime extends UiRuntimeCore {
  app: Express;
}

/**
 * Assembles the UI edition: the same core engine as the Light edition with a
 * SQLite store and a database-backed config source injected, plus the HTTP layer.
 *
 * The scheduler is not started here — the server does that — so tests can drive
 * cycles explicitly and `/status` can be exercised without any polling.
 */
export async function buildUiRuntime(options: UiRuntimeOptions): Promise<UiRuntime> {
  const logger = options.logger ?? createLogger(parseLogLevel(options.env["LOG_LEVEL"]));

  // Before anything is polled, so the first cycle is traced too (roadmap 6.10).
  // Does nothing unless an OTLP endpoint is configured.
  initTracing(options.env, logger);

  // Before anything reads a service row, so a provider whose adapter comes from
  // a plugin resolves on the first cycle rather than on the second boot
  // (roadmap 1.13). Does nothing unless `PLUGINS_DIR` is set.
  await registerPluginAdapters(options.env, logger);

  const db = openDatabase(options.dbPath);
  // Roadmap 10.2: a newer schema is refused before anything is written, and an
  // upgrade copies the file to `<data>/backups/pre-v<N>.db` before its first write.
  const preUpgrade = migrate(db, options.dbPath === ":memory:" ? {} : { backupDir: join(dirname(options.dbPath), "backups") });
  if (preUpgrade !== null) logger.info("the database was copied before its schema upgrade", { backup: preUpgrade });
  // A seed the deploy asked for (roadmap 10.16) replaces the starter three.
  seedDefaults(db, {
    providers: (options.seedProviders ?? true) && !seedRequested(options.env) && !demoRequested(options.env) && !configSourceRequested(options.env),
  });
  // Roadmap 10.13: before the file/catalog seed, which a demo refuses to share
  // a database with — and on every boot of a demo database, for its adapter.
  useDemoSeed(db, options.env, logger);
  // Roadmap 7.14. Created before the seed, whose variables it refuses to share
  // a deploy with. Its callback runs only once the runtime below is up.
  const managed = createManagedConfig({
    db,
    env: options.env,
    logger,
    onApplied: (report, trigger) => {
      for (const id of report.added) void backfill.backfillOne(id);
      if (trigger !== "request") {
        void scheduler.triggerNow().catch((error: unknown) => {
          logger.error("the cycle after a configuration change failed", { error: error instanceof Error ? error.message : String(error) });
        });
      }
    },
  });
  seedFirstBoot(db, options.env, logger);
  // Before the first cycle, like the plugins: a heartbeat provider row has to
  // resolve to its adapter on the first read (roadmap 2.5).
  const heartbeats = useHeartbeatLedger(db);
  // Roadmap 10.6: the instance as a provider of its own. Bound whether or not
  // the row is seeded here, so a row a restored backup brings along is polled.
  useSelfMonitor(db, options.dbPath, logger);
  if (options.seedSelfMonitor === true) seedSelfMonitor(db, logger);

  // Before anything reads the environment: an entry saved from the dashboard on
  // a previous run has to be in place for the first cycle, exactly as it would
  // be had the container supplied it.
  const secretsPath = join(dirname(options.dbPath), "secrets.env");
  const secrets = await loadSecretsFile(secretsPath, options.env, logger);

  if (managed.following) await managed.reconcile("boot");

  const store = createSqliteStateStore(db);
  /**
   * The zone every calendar day in this edition is read in — roadmap 10.7.
   * A function rather than a value: the preference changes from the dashboard
   * without a restart, and a captured copy would keep drawing yesterday's day
   * boundaries onto today's bars.
   */
  const timeZone = (): string => readSettings(db, logger).timeZone;

  const costRates = () => costRatesOf(listServices(db));
  const history = createHistoryService(store, { timeZone, costRates });
  // Roadmap 12.2 and 12.3: the incident table, asked two questions it already
  // holds the answers to.
  const reliability = createReliabilityService(store, { timeZone, costRates });
  // Roadmap 2.10: the same rows, asked which providers break together.
  const coincidence = createCoincidenceService(store, { timeZone });
  // Roadmap 4.13. Reads the same monthly report the export and the History view
  // are drawn from, so a budget can never disagree with the uptime beside it.
  const sla = createSlaService({ history });
  const reports = createReportService({ history, sla });
  const trust = createTrustService(db);
  const configSource = createDbConfigSource(db, options.env, logger);
  const mqttDiscovery = createMqttDiscovery(logger);
  const kumaPush = createKumaPush(logger);
  const kumaTargets = readKumaPush(options.env);
  const topics = createChannelTopics(readTopicTargets(options.env), logger);

  const pushSubscriptions = createSqlitePushSubscriptionStore(db);
  /**
   * The shared registry cannot build `webpush` on its own: that channel needs the
   * device list, which only this edition has. Composed once here so the scheduler
   * and the "send test" route build exactly the same set of channels.
   */
  const buildAllNotifiers = (channels: ChannelConfig[]): Notifier[] =>
    buildNotifiers(channels, {
      // The settings argument carries nothing for this channel: its VAPID pair
      // is this server's own, generated on first use and read from SQLite.
      webpush: () => createWebPushNotifier({ keys: ensureVapidKeys(db, logger), store: pushSubscriptions }),
    });

  const mapStore = createMapStore(db);
  const mapLane = createMapLane({
    store: mapStore,
    tables: loadGeoTables(),
    logger,
    getAdapter,
    listServices: () => listServices(db),
    timeoutMs: 8000,
  });

  const poller = createPoller({ getAdapter, store, logger, outposts: readOutposts(options.env), acks: store });
  const live = createLiveEvents();
  /** The `/status` body the last cycle event was diffed into — roadmap 8.7. */
  let lastStatusBody: StatusBody | undefined;

  const metrics = createMetricsRegistry({
    store,
    listEnabledServices: () => listServices(db).filter((service) => service.enabled),
    rateLimitKinds: RATE_LIMIT_KINDS,
  });
  const adapterDebug = createAdapterDebugStore();

  const chartService = createChartService({
    recentSamples: (providerId, limit) => store.getRecentSamples(providerId, limit),
  });
  const dispatcher = createDispatcher({
    logger,
    // Where the id of the message already sent about an incident lives, so the
    // next update can edit it rather than add another (roadmap 3.19). The same
    // store as everything else: the references cascade with the provider.
    messageRefs: store,
    // Escalation (roadmap 3.2) asks the same store 3.1's buttons write to, and
    // reads whether the provider is still in trouble off its last stored
    // reading — the same two things the poller lets go of an acknowledgement on.
    escalation: {
      isAcked: async (providerId) => (await store.getAck(providerId)) !== null,
      inTrouble: async (providerId) => {
        // A running drill is trouble to escalation and to nothing else: it is
        // what the drill exists to find out about (roadmap 15.10).
        if (drills.isRunning(providerId)) return true;
        const last = (await store.getState(providerId)).last;
        if (last === null) return false;
        // `unknown` is not trouble: it is a page we could not read, which the
        // poller's own `inTrouble` leaves out for the same reason.
        const bad = last.overallStatus !== "operational" && last.overallStatus !== "unknown";
        return bad || last.activeIncidents.length > 0;
      },
    },
    // Incidents followed from the dashboard (roadmap 3.6), in the same store
    // so a follow cascades with its provider.
    follows: {
      isFollowed: (providerId, incidentId) => store.isIncidentFollowed(providerId, incidentId),
      unfollow: (providerId, incidentId) => store.unfollowIncident(providerId, incidentId),
    },
    // The day of uptime attached to a message (roadmap 3.12), drawn from the
    // stored readings at the cadence they were taken.
    charts: {
      uptimeBar: async (providerId, name) =>
        chartService.uptimeBar(providerId, name, (await configSource.load()).polling.intervalMinutes),
    },
    // What the dashboard's notification feed is built from, and — since every
    // outbound message passes here — what the delivery counters count.
    onSent: (record) => {
      metrics.recordSent(record);
      return store.recordNotification(record);
    },
  });

  const interactiveChannels = new Set<string>(["webpush"]);

  // Roadmap 15.10. The drill's changes go to the same dispatcher, with the same
  // context a cycle builds, so they meet the routing, quiet hours and channels
  // a real outage would.
  const drills = createFireDrills({
    db,
    logger,
    lastReading: async (providerId) => (await store.getState(providerId)).last,
    locale: async () => (await configSource.load()).locale,
    dispatch: async (changes) => {
      const config = await configSource.load();
      return dispatcher.dispatch(
        changes,
        dispatchContextOf(config, buildAllNotifiers(config.channels), [...interactiveChannels]),
      );
    },
  });

  let lastCycle: CycleResult | undefined;
  const scheduler = createScheduler({
    configSource,
    poller,
    dispatcher,
    // IsItDown's own dead-man's switch (roadmap 10.5): environment only here.
    heartbeat: readHeartbeatTarget(options.env),
    buildNotifiers: buildAllNotifiers,
    interactiveChannels: () => [...interactiveChannels],
    logger,
    // Roadmap 8.7: the deadline the cycle event cannot carry, sent the moment
    // the scheduler re-arms, so a tab's countdown needs no re-read of `/status`.
    onArm: (nextPollAt) =>
      live.publish({ type: "schedule", data: { nextPollAt, serverNow: new Date().toISOString() } }),
    onCycle: async (result) => {
      lastCycle = result;
      metrics.recordCycle(result);
      // The poller's own liveness, as its own trace — roadmap 10.1. Written
      // before anything else the cycle produces, because this is the row that
      // later says whether a stretch with no samples was a quiet fleet or a
      // stopped container, and a failure further down this callback must not be
      // able to turn the second into the first.
      //
      // The cadence stored is the one this cycle ran at, not today's: it is what
      // decides how long a following silence has to be before it is an absence,
      // and a cadence changed since says nothing about that.
      await store.recordPollCycle({
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        intervalMinutes: await poller.nextIntervalMinutes(await configSource.load()),
        providers: result.results.length,
      });
      // Recorded next to the metrics and for the same reason: both are read
      // from a page rather than from the logs, and the debug panel is the one
      // that says *why* a read failed.
      adapterDebug.recordCycle(result);
      // Published after the metrics are recorded and `lastCycle` is set, so a
      // client that re-reads the moment it hears about the cycle cannot be
      // answered with the previous one's numbers.
      // Roadmap 8.7: the rows this cycle moved, built only while a tab is
      // listening — nobody watching costs nothing, and the next tab to connect
      // is told to read in full once, since there is no body to diff against.
      let status: StatusPatch = { resync: true };
      if (live.subscriberCount() > 0) {
        const body = await buildStatusBody(core);
        status = diffStatus(lastStatusBody, body);
        lastStatusBody = body;
      } else {
        lastStatusBody = undefined;
      }
      live.publish({
        type: "cycle",
        data: {
          startedAt: result.startedAt,
          finishedAt: result.finishedAt,
          // No `nextPollAt` here, unlike the greeting: the scheduler re-arms
          // *after* this callback returns, so the deadline readable now is the
          // one that just expired. The fresh one follows as a `schedule` event.
          serverNow: new Date().toISOString(),
          providers: result.results.length,
          failed: result.results.filter((entry) => !entry.ok).length,
          // Which providers moved, for the views keyed on history: a cycle
          // where nothing moved is the common case, and it should cost a
          // client nothing but a new countdown.
          changedProviders: [...new Set(result.changes.map((change) => change.providerId))],
          status,
        },
      });

      // Roadmap 7.6: Home Assistant's entities follow the fleet, when the mqtt
      // channel asks for it. After the dashboard's own event, since a broker
      // that is slow to answer must not hold the tabs back.
      const mirrored = await configSource.load();
      // Roadmap 7.13: started, not awaited, and environment only here.
      kumaPush.sync(kumaTargets, mirrored, store, result);
      // Roadmap 7.12: started, not awaited, like the line above.
      topics.sync(mirrored, store);
      await mqttDiscovery.sync(mirrored.channels, mirrored.services, store);

      await reportSlaBurn();
    await reportPeriodic();
    await reportDeliveryTest();
      await rebuildTrust();
      // The drill's own timer ends it on time; this catches one whose timer a
      // suspended laptop or a restart lost.
      await drills.sweep();
    },
  });

  /**
   * The error-budget alert — roadmap 4.13.
   *
   * After the cycle rather than inside it, because it is not about the cycle:
   * it reads a month of stored samples, which only this edition has, and the
   * poller is edition-agnostic. The *decision* is still the diff engine's
   * (`slaBurn`), and the *sending* is still the dispatcher's, through the same
   * context the scheduler just used — so routing rules, quiet hours and the
   * digest window apply to it exactly as they do to an outage.
   *
   * Said once per provider per month, and the marker is written only after the
   * dispatcher has taken the message: a marker written first, by a cycle whose
   * dispatch then threw, is a month of silence about a budget already gone.
   */
  async function reportSlaBurn(): Promise<void> {
    try {
      const config = await configSource.load();
      const changes = await sla.burnChanges(
        config.services,
        config.polling.intervalMinutes,
        (providerId, month) => slaAlreadyTold(db, providerId, month),
      );
      if (changes.length === 0) return;
      await dispatcher.dispatch(changes, dispatchContextOf(config, buildAllNotifiers(config.channels), [...interactiveChannels]),
      );
      for (const change of changes) {
        if (change.sla === undefined) continue;
        rememberSlaNotice(db, change.providerId, change.sla.month);
        logger.warn("a provider is on course to miss its monthly target", {
          providerId: change.providerId,
          month: change.sla.month,
          target: change.sla.target,
          projected: change.sla.projectedUptime,
        });
      }
    } catch (error) {
      // A failure here must not take the cycle down with it: the poll worked,
      // and an arithmetic lane that cannot read its own table is not a reason
      // to stop monitoring.
      logger.error("checking error budgets failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The weekly or monthly report (roadmap 3.13), after the cycle like the budget
   * alert and for the same reason: it reads the stored history, which only this
   * edition has.
   *
   * Held while quiet hours are on rather than sent through them: nobody asked to
   * be woken for a summary, and because the marker is only written once the
   * message has been handed over, the next cycle after the morning sends it.
   */
  async function reportPeriodic(): Promise<void> {
    try {
      const config = await configSource.load();
      const policy = config.delivery.report;
      if (!policy.enabled) return;
      if (policy.channel === "") {
        if (!reportWithoutChannelWarned) {
          reportWithoutChannelWarned = true;
          logger.warn("the periodic report is on but no channel is chosen for it, so nothing will be sent");
        }
        return;
      }
      const at = new Date();
      if (inQuietHours(config.delivery.quietHours, at)) return;
      const period = reportPeriod(policy.frequency, at);
      if (readSettings(db, logger).reportLastSent === period.key) return;

      const change = await reports.build(config.services, policy.frequency, config.polling.intervalMinutes, at);
      if (change === null) return;
      await dispatcher.dispatch(
        [change],
        dispatchContextOf(config, buildAllNotifiers(config.channels), [...interactiveChannels]),
      );
      writeSettings(db, { reportLastSent: period.key });
      logger.info("the periodic report was sent", { period: period.key, channel: policy.channel });
    } catch (error) {
      logger.error("sending the periodic report failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  let reportWithoutChannelWarned = false;

  /**
   * The routine delivery test (roadmap 3.16): once a UTC week, one message on
   * every enabled channel that says it is a test. Goes through the dispatcher
   * like everything else, whose channel-health tracking turns a failed test
   * into the "channel failing" alert that already exists.
   *
   * Held while quiet hours are on, like the report: the marker is written only
   * once the messages are handed over, so the first cycle after morning sends it.
   */
  async function reportDeliveryTest(): Promise<void> {
    try {
      const config = await configSource.load();
      if (!config.delivery.deliveryTest.enabled) return;
      const at = new Date();
      if (inQuietHours(config.delivery.quietHours, at)) return;
      const week = `weekly:${weekKey(at)}`;
      if (readSettings(db, logger).deliveryTestLastSent === week) return;

      const notifiers = buildAllNotifiers(config.channels);
      const [subject] = config.services.filter((service) => service.enabled);
      if (subject === undefined || notifiers.length === 0) return;
      // One change per channel, so each result lands on its own channel's
      // health record: a lone message to several channels could not say which.
      const changes: StatusChange[] = notifiers.map((notifier) => ({
        kind: "delivery_test",
        providerId: subject.id,
        currentStatus: "unknown",
        channel: { id: notifier.id, failures: 0, since: at.toISOString() },
        at: at.toISOString(),
      }));
      const records = await dispatcher.dispatch(
        changes,
        dispatchContextOf(config, notifiers, [...interactiveChannels]),
      );
      writeSettings(db, { deliveryTestLastSent: week });
      logger.info("the routine delivery test was sent", {
        week,
        failed: records.filter((record) => record.kind === "delivery_test" && !record.ok).map((record) => record.channel),
      });
    } catch (error) {
      logger.error("sending the routine delivery test failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Every probe that names a page to cross-check, as a pair to fold episodes for. */
  function trustPairs(): TrustPair[] {
    const pairs: TrustPair[] = [];
    for (const service of listServices(db)) {
      if (service.crossChecks === undefined) continue;
      const narrowed = componentTargetOf(service.crossChecks);
      pairs.push({
        probeId: service.id,
        pageId: narrowed?.providerId ?? service.crossChecks,
        componentId: narrowed?.componentId ?? "",
      });
    }
    return pairs;
  }

  /**
   * Fold the cycle's samples into trust episodes — roadmap 8.1.
   *
   * After the cycle and outside it, like the budget alert above and for the
   * same reason: it reads stored samples, which only this edition has. Cheap
   * because it is incremental — each pair resumes from its own last episode —
   * and a failure is logged rather than thrown, since a card that cannot be
   * built is not a reason to stop monitoring.
   */
  async function rebuildTrust(): Promise<void> {
    const pairs = trustPairs();
    if (pairs.length === 0) return;
    try {
      const config = await configSource.load();
      trust.rebuild(pairs, { confirmations: config.polling.confirmSamples });
    } catch (error) {
      logger.error("folding trust episodes failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const backfill = createBackfillService({ getAdapter, store, configSource, logger });
  const revisions = createRevisionService({ db, getAdapter, configSource, logger });

  /**
   * Two jobs on one timer: history past the retention window, and providers
   * whose removal has outlived its grace period. Both destroy rows nobody is
   * looking at any more, and a removal that expired while the container was
   * off has to be taken on the next boot rather than sit there forever.
   */
  const prune = async (): Promise<void> => {
    // Read per run, not captured once: a retention changed from the dashboard
    // has to take effect on the next prune without a restart.
    await store.pruneOlderThan(readSettings(db, logger).retentionDays);
    const purged = purgeExpiredServices(db);
    if (purged.length > 0) {
      logger.info("removed providers past their restore window were deleted", { providers: purged });
    }
  };

  await prune();
  const pruneTimer = setInterval(() => {
    void prune().catch((error: unknown) => {
      logger.error("pruning history failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, PRUNE_INTERVAL_MS);
  pruneTimer.unref();

  /**
   * Roadmap 15.11a. Off by default and read fresh on every run, like `prune`
   * above reads `retentionDays`: a toggle flipped from the dashboard takes
   * effect on the next run without a restart. `maybeRun` returns immediately
   * when `enabled` is false, before touching the network — an installation
   * that never turns this on makes zero requests to GHCR, ever.
   */
  const updateChecker = createUpdateChecker({ logger });
  await updateChecker.maybeRun(readSettings(db, logger).updateCheckEnabled);
  const updateCheckTimer = setInterval(() => {
    void updateChecker
      .maybeRun(readSettings(db, logger).updateCheckEnabled)
      .catch((error: unknown) => {
        logger.error("checking for an update failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, UPDATE_CHECK_INTERVAL_MS);
  updateCheckTimer.unref();

  // Roadmap 2.2. The update check's shape again: off by default, read fresh on
  // every run, nothing fetched while the switch is off.
  const catalogFeed = createCatalogFeed({ db, logger });
  const runCatalogFeed = (): void => {
    void catalogFeed.maybeRun(readSettings(db, logger).catalogFeedEnabled).catch((error: unknown) => {
      logger.error("checking the provider catalog failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  runCatalogFeed();
  const catalogFeedTimer = setInterval(runCatalogFeed, CATALOG_CHECK_INTERVAL_MS);
  catalogFeedTimer.unref();

  // Roadmap 10.1. Off until a schedule is set, read fresh on every arm so a
  // change saved from the dashboard reschedules without a restart.
  const backups = createBackupScheduler({ db, dbPath: options.dbPath, env: options.env, logger, timeZone });
  if (options.dbPath !== ":memory:") backups.start();

  // A drill a restart interrupted: ended now if its time ran out meanwhile, its
  // timer armed again if not.
  await drills.sweep();

  const core: UiRuntimeCore = {
    db,
    dbPath: options.dbPath,
    env: options.env,
    getAdapter: options.getAdapter,
    summaryDeps: options.summaryDeps,
    seriesDeps: options.seriesDeps,
    secrets,
    dispatcher,
    interactiveChannels,
    store,
    history,
    reliability,
    coincidence,
    timeZone,
    sla,
    trust,
    trustPairs,
    revisions,
    configSource,
    managed,
    scheduler,
    drills,
    backfill,
    mapStore,
    apiTokens: createApiTokenStore(db),
    metrics,
    live,
    pushSubscriptions,
    heartbeats,
    backups,
    adapterDebug,
    updateCheck: updateChecker,
    catalogFeed,
    buildNotifiers: buildAllNotifiers,
    mapLane,
    logger,
    deprecations: createDeprecationLedger(logger),
    listAllServices: () => listServices(db),
    enabledProviderIds: () =>
      listServices(db)
        .filter((service) => service.enabled)
        .map((service) => service.id),
    providerCount: () => listServices(db).length,
    lastCycleAt: () => lastCycle?.finishedAt ?? null,
    lastCycleSummary: () =>
      lastCycle === undefined
        ? null
        : {
            finishedAt: lastCycle.finishedAt,
            providers: lastCycle.results.length,
            failed: lastCycle.results.filter((entry) => !entry.ok).length,
          },
    notificationFeedLimit: NOTIFICATION_FEED_LIMIT,
    async close(): Promise<void> {
      clearInterval(pruneTimer);
      clearInterval(updateCheckTimer);
      clearInterval(catalogFeedTimer);
      managed.stop();
      backups.stop();
      mapLane.stop();
      drills.stop();
      scheduler.stop();
      await scheduler.settled();
      await kumaPush.settled();
      await topics.settled();
      // The last cycle's spans are the interesting ones when a container is
      // being stopped, so they are sent rather than dropped on the way out.
      await tracer().flush();
      await store.close();
    },
  };

  return { ...core, app: createApp(core) };
}
