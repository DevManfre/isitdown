import { getAdapter } from "../adapters/index.ts";
import { registerPluginAdapters } from "../adapters/plugins.ts";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { Server } from "node:http";
import { readBindHost } from "../core/bindHost.ts";
import type { ConfigSource } from "../core/configSource.interface.ts";
import { createMetricsRegistry } from "../core/metrics.ts";
import type { CycleSummary } from "../core/readiness.ts";
import { configureOutbound, parseAllowList, unusableAllowEntries } from "../core/outboundPolicy.ts";
import { createLogger, parseLogLevel, type Logger } from "../core/logger.ts";
import { createDispatcher } from "../core/notificationDispatcher.ts";
import { readOutposts } from "../core/outpost.ts";
import { createPoller } from "../core/poller.ts";
import { createKumaPush, readKumaPush } from "../core/kumaPush.ts";
import { readHeartbeatTarget } from "../core/outboundHeartbeat.ts";
import { createScheduler, type Scheduler } from "../core/scheduler.ts";
import { initTracing, tracer } from "../core/tracing.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import { buildNotifiers } from "../notifiers/index.ts";
import { createChannelTopics, readTopicTargets } from "../notifiers/channelTopic.ts";
import { createMqttDiscovery } from "../notifiers/mqtt.discovery.ts";
import { createHotConfig, watchConfigFile, type ReloadOutcome } from "./config/hotReload.ts";
import { loadConfig, type LightConfig } from "./config/loadConfig.ts";
import { createFileStateStore } from "./fileStateStore.ts";
import { createTransitionLog } from "./transitions.ts";
import { createLightHttpServer, readLightHttpPort } from "./httpServer.ts";

export interface LightRuntimeOptions {
  configPath: string;
  dataPath: string;
  env: NodeJS.ProcessEnv;
  logger?: Logger | undefined;
  /**
   * Whether a save to the config file reloads it at once (roadmap 11.2). On
   * unless a test wants the file still; `SIGHUP` and `reloadConfig` work either way.
   */
  watchConfig?: boolean | undefined;
  /**
   * The optional HTTP port (roadmap 11.1), instead of `LIGHT_HTTP_PORT` — a
   * test passes 0 for any free one. Absent reads the environment.
   */
  httpPort?: number | null | undefined;
}

export interface LightRuntime {
  scheduler: Scheduler;
  store: StateStore;
  configSource: ConfigSource;
  logger: Logger;
  /** Re-reads the config file now — what a save and `SIGHUP` call (roadmap 11.2). */
  reloadConfig(trigger?: "watch" | "signal"): Promise<ReloadOutcome>;
  /**
   * Where the optional `/health`, `/ready`, `/metrics` and badge port listens
   * (roadmap 11.1) — `null` when `LIGHT_HTTP_PORT` is unset, the default.
   */
  http: { host: string; port: number } | null;
  close(): Promise<void>;
}

/**
 * Assembles the Light edition. Kept apart from the entrypoint so the end-to-end
 * test can build the same wiring the container runs, rather than a lookalike.
 *
 * The configuration is loaded once here purely to fail fast: a container that
 * starts with a broken config and polls nothing is harder to diagnose than one
 * that exits with the reason.
 */
export async function buildLightRuntime(options: LightRuntimeOptions): Promise<LightRuntime> {
  const logger =
    options.logger ?? createLogger(parseLogLevel(options.env["LOG_LEVEL"]));

  // Before anything is polled, so the first cycle is traced too (roadmap 6.10).
  // Does nothing unless an OTLP endpoint is configured.
  initTracing(options.env, logger);

  // Before the configuration is read, so a provider whose adapter comes from a
  // plugin validates rather than failing as "unknown adapter" (roadmap 1.13).
  // Does nothing unless `PLUGINS_DIR` is set.
  await registerPluginAdapters(options.env, logger);

  // Roadmap 9.1: this edition watches homelabs, so a private or loopback
  // target is read — once per host, the log says the UI edition would refuse it.
  configureOutbound({ privateTargets: "warn", warn: (message, fields) => logger.warn(message, fields) });
  for (const entry of unusableAllowEntries(parseAllowList(options.env["EGRESS_ALLOW"]))) {
    logger.warn("EGRESS_ALLOW entry ignored: neither an address, a CIDR range nor a host name", { entry });
  }

  // Read before anything starts, so a mistyped port refuses the start like a
  // broken config file does rather than leaving a probe that never answers.
  const httpPort = options.httpPort === undefined ? readLightHttpPort(options.env) : options.httpPort;
  let current: LightConfig = await loadConfig(options.configPath, options.env);
  // Roadmap 11.2: the scheduler reads the file through this, so a broken edit
  // falls back on the last good configuration instead of failing every cycle.
  let started: Scheduler | undefined;
  const hot = createHotConfig({
    path: options.configPath,
    env: options.env,
    logger,
    apply: () => started?.triggerNow() ?? Promise.resolve(),
  });
  // What the scheduler read last, so `/metrics` and `/ready` describe the
  // providers actually being polled — a reload included.
  const configSource: ConfigSource = {
    async load() {
      current = await hot.source.load();
      return current;
    },
  };
  // Roadmap 11.3: status changes, appended beside the state file.
  const store = await createFileStateStore(options.dataPath, {
    transitions: createTransitionLog({
      path: join(dirname(options.dataPath), "transitions.jsonl"),
      keep: () => current.history.keep,
    }),
  });
  const enabledServices = () => current.services.filter((service) => service.enabled);
  const metrics = createMetricsRegistry({ store, listEnabledServices: enabledServices });
  let lastCycle: CycleSummary | null = null;

  const poller = createPoller({ getAdapter, store, logger, outposts: readOutposts(options.env) });
  const mqttDiscovery = createMqttDiscovery(logger);
  const kumaPush = createKumaPush(logger);
  const kumaTargets = readKumaPush(options.env);
  const topics = createChannelTopics(readTopicTargets(options.env), logger);
  // The state file keeps the message ids too, so an incident's updates can edit
  // the message its opening sent (roadmap 3.19).
  const dispatcher = createDispatcher({ logger, messageRefs: store, onSent: (record) => metrics.recordSent(record) });
  const scheduler = createScheduler({
    configSource,
    poller,
    dispatcher,
    buildNotifiers,
    logger,
    // config.yml's `heartbeat:` wins when it has one (roadmap 10.5).
    heartbeat: readHeartbeatTarget(options.env),
    // One write of the state file per cycle, after dispatch has saved its
    // message ids too, rather than one per mutation (ALE-234).
    onCycle: async (result) => {
      metrics.recordCycle(result);
      lastCycle = {
        finishedAt: result.finishedAt,
        providers: result.results.length,
        failed: result.results.filter((entry) => !entry.ok).length,
      };
      await store.flush();
      // Roadmap 7.13: started, not awaited. config.yml's map wins over KUMA_PUSH.
      kumaPush.sync(current.kumaPush ?? kumaTargets, current, store, result);
      // Roadmap 7.12: started, not awaited, like the line above.
      topics.sync(current, store);
      // Roadmap 7.6: Home Assistant's entities follow the fleet, when the mqtt
      // channel asks for it. After the state is on disk, so a broker that is
      // slow to answer never delays that write.
      await mqttDiscovery.sync(current.channels, current.services, store);
    },
  });

  started = scheduler;

  const reloadConfig = async (trigger: "watch" | "signal" = "signal"): Promise<ReloadOutcome> => {
    try {
      return await hot.reload(trigger);
    } catch (error) {
      // The cycle it runs failed — logged like any other failed cycle; the
      // configuration itself was valid, and is what the next one reads.
      logger.error("poll cycle after reload failed", { error: error instanceof Error ? error.message : String(error) });
      return "applied";
    }
  };
  let server: Server | undefined;
  let http: LightRuntime["http"] = null;
  if (httpPort !== null) {
    server = createLightHttpServer({
      store,
      metrics,
      enabledServices,
      intervalMinutes: () => current.polling.intervalMinutes,
      lastCycle: () => lastCycle,
      bootedAt: new Date(),
      logger,
    });
    const host = readBindHost(options.env);
    const listening = server;
    await new Promise<void>((resolve, reject) => {
      listening.once("error", reject);
      listening.listen(httpPort, host, () => {
        listening.off("error", reject);
        resolve();
      });
    });
    http = { host, port: (listening.address() as AddressInfo).port };
    logger.info("light http endpoints listening", http);
  }

  const stopWatching =
    options.watchConfig === false ? () => {} : watchConfigFile(options.configPath, () => void reloadConfig("watch"));

  return {
    scheduler,
    reloadConfig,
    http,
    store,
    configSource,
    logger,
    async close(): Promise<void> {
      stopWatching();
      server?.closeAllConnections();
      if (server !== undefined) await new Promise((resolve) => server?.close(resolve));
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
}
