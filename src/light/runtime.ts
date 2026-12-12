import { getAdapter } from "../adapters/index.ts";
import { registerPluginAdapters } from "../adapters/plugins.ts";
import type { ConfigSource } from "../core/configSource.interface.ts";
import { configureOutbound, parseAllowList, unusableAllowEntries } from "../core/outboundPolicy.ts";
import { createLogger, parseLogLevel, type Logger } from "../core/logger.ts";
import { createDispatcher } from "../core/notificationDispatcher.ts";
import { readOutposts } from "../core/outpost.ts";
import { createPoller } from "../core/poller.ts";
import { readHeartbeatTarget } from "../core/outboundHeartbeat.ts";
import { createScheduler, type Scheduler } from "../core/scheduler.ts";
import { initTracing, tracer } from "../core/tracing.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import { buildNotifiers } from "../notifiers/index.ts";
import { createHotConfig, watchConfigFile, type ReloadOutcome } from "./config/hotReload.ts";
import { loadConfig } from "./config/loadConfig.ts";
import { createFileStateStore } from "./fileStateStore.ts";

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
}

export interface LightRuntime {
  scheduler: Scheduler;
  store: StateStore;
  configSource: ConfigSource;
  logger: Logger;
  /** Re-reads the config file now — what a save and `SIGHUP` call (roadmap 11.2). */
  reloadConfig(trigger?: "watch" | "signal"): Promise<ReloadOutcome>;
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

  await loadConfig(options.configPath, options.env);
  // Roadmap 11.2: the scheduler reads the file through this, so a broken edit
  // falls back on the last good configuration instead of failing every cycle.
  let started: Scheduler | undefined;
  const hot = createHotConfig({
    path: options.configPath,
    env: options.env,
    logger,
    apply: () => started?.triggerNow() ?? Promise.resolve(),
  });
  const configSource = hot.source;
  const store = await createFileStateStore(options.dataPath);

  const poller = createPoller({ getAdapter, store, logger, outposts: readOutposts(options.env) });
  // The state file keeps the message ids too, so an incident's updates can edit
  // the message its opening sent (roadmap 3.19).
  const dispatcher = createDispatcher({ logger, messageRefs: store });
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
    onCycle: () => store.flush(),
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
  const stopWatching =
    options.watchConfig === false ? () => {} : watchConfigFile(options.configPath, () => void reloadConfig("watch"));

  return {
    scheduler,
    reloadConfig,
    store,
    configSource,
    logger,
    async close(): Promise<void> {
      stopWatching();
      scheduler.stop();
      await scheduler.settled();
      // The last cycle's spans are the interesting ones when a container is
      // being stopped, so they are sent rather than dropped on the way out.
      await tracer().flush();
      await store.close();
    },
  };
}
