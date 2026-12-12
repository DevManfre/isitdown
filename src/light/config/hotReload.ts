import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { RuntimeConfig } from "../../core/configSource.interface.ts";
import type { Logger } from "../../core/logger.ts";
import { inspectConfig, loadConfig, type LightConfig } from "./loadConfig.ts";

/**
 * Hot reload of `config.yml` — roadmap 11.2.
 *
 * The Light edition always re-read its file once per cycle; what this adds is
 * the two things that made an edit feel slow and fragile:
 *
 * - **No waiting for the cycle.** A save (seen by a file watcher) or a
 *   `SIGHUP` validates the file at once and, when it is valid and different,
 *   runs a cycle on it immediately — new providers are read now, a new
 *   interval re-arms the timer now.
 * - **A broken edit no longer stops the polling.** Before, an invalid file
 *   failed every cycle until it was fixed — a typo in a channel silenced the
 *   whole fleet. Now the last configuration that loaded stays in use, and the
 *   log says, with line and field, what is wrong with the new one.
 *
 * The very first load is still fatal (`buildLightRuntime`): a container that
 * never had a good configuration has nothing to fall back on.
 */

export type ReloadOutcome = "applied" | "unchanged" | "rejected";

export interface HotConfig {
  /** What the scheduler reads every cycle: the file, or the last good version of it. */
  source: { load(): Promise<LightConfig> };
  /** Validates the file now and, if it changed and is valid, hands it to `apply`. */
  reload(trigger: "watch" | "signal"): Promise<ReloadOutcome>;
}

/** What a reload log line says changed — ids only: channel settings carry secrets. */
export interface ConfigDiff {
  providersAdded: string[];
  providersRemoved: string[];
  providersChanged: string[];
  channelsChanged: string[];
  /** Anything outside services and channels: polling, delivery, routing, recipients, locale. */
  otherChanged: boolean;
}

export function diffConfig(before: RuntimeConfig, after: RuntimeConfig): ConfigDiff {
  const services = (config: RuntimeConfig): Map<string, string> =>
    new Map(config.services.map((service) => [service.id, JSON.stringify(service)]));
  const channels = (config: RuntimeConfig): Map<string, string> =>
    new Map(config.channels.map((channel) => [channel.id, JSON.stringify(channel)]));
  const old = services(before);
  const next = services(after);
  const oldChannels = channels(before);
  const nextChannels = channels(after);
  const rest = ({ services: _s, channels: _c, ...others }: RuntimeConfig): string => JSON.stringify(others);
  return {
    providersAdded: [...next.keys()].filter((id) => !old.has(id)),
    providersRemoved: [...old.keys()].filter((id) => !next.has(id)),
    providersChanged: [...next.keys()].filter((id) => old.has(id) && old.get(id) !== next.get(id)),
    channelsChanged: [...new Set([...oldChannels.keys(), ...nextChannels.keys()])].filter(
      (id) => oldChannels.get(id) !== nextChannels.get(id),
    ),
    otherChanged: rest(before) !== rest(after),
  };
}

const isEmpty = (diff: ConfigDiff): boolean =>
  diff.providersAdded.length + diff.providersRemoved.length + diff.providersChanged.length + diff.channelsChanged.length === 0 &&
  !diff.otherChanged;

export function createHotConfig(options: {
  path: string;
  env: NodeJS.ProcessEnv;
  logger: Logger;
  /** Runs a cycle on the new configuration — the scheduler's `triggerNow`. */
  apply: () => Promise<unknown>;
}): HotConfig {
  const { path, env, logger } = options;
  let lastGood: LightConfig | undefined;
  /** The problem last logged, so a broken file is reported once rather than every cycle. */
  let lastReported: string | undefined;

  const source: HotConfig["source"] = {
    async load() {
      try {
        lastGood = await loadConfig(path, env);
        lastReported = undefined;
        return lastGood;
      } catch (error) {
        if (lastGood === undefined) throw error;
        const problem = error instanceof Error ? error.message : String(error);
        if (problem !== lastReported) {
          lastReported = problem;
          logger.error("config.yml is invalid: polling continues with the previous configuration", { problem });
        }
        return lastGood;
      }
    },
  };

  return {
    source,
    async reload(trigger) {
      const { problems, config } = await inspectConfig(path, env);
      if (problems.length > 0 || config === null) {
        lastReported = problems[0];
        logger.error("configuration not reloaded: polling continues with the previous configuration", {
          trigger,
          problems,
        });
        return "rejected";
      }
      if (lastGood !== undefined) {
        const diff = diffConfig(lastGood, config);
        if (isEmpty(diff)) {
          logger.debug("config.yml saved without changes", { trigger });
          return "unchanged";
        }
        logger.info("configuration reloaded", { trigger, ...diff });
      } else {
        logger.info("configuration reloaded", { trigger });
      }
      await options.apply();
      return "applied";
    },
  };
}

/**
 * Calls `onChange` once per burst of filesystem events on `path`.
 *
 * Two watchers, because editors save in two ways: in place (the file's own
 * watcher fires; the only kind a single-file Docker bind mount ever shows) or
 * by writing a temporary file and renaming it over the original (only the
 * directory's watcher sees that — the file watcher is left on the old inode,
 * so it is re-attached after every burst). The debounce folds the three or
 * four events one save makes into a single reload.
 *
 * A filesystem that sends no events at all (some network and VM mounts) costs
 * nothing but the immediacy: `SIGHUP` and the per-cycle re-read still work.
 */
export function watchConfigFile(path: string, onChange: () => void, debounceMs = 250): () => void {
  const name = basename(path);
  let fileWatcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const attachFile = (): void => {
    fileWatcher?.close();
    fileWatcher = undefined;
    try {
      fileWatcher = watch(path, { persistent: false }, schedule);
      fileWatcher.on("error", () => fileWatcher?.close());
    } catch {
      // Mid-rename the file may not exist; the directory watcher will call again.
    }
  };

  function schedule(): void {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      attachFile();
      onChange();
    }, debounceMs);
  }

  let dirWatcher: FSWatcher | undefined;
  try {
    dirWatcher = watch(dirname(path), { persistent: false }, (_event, changed) => {
      if (changed === null || changed === name) schedule();
    });
    dirWatcher.on("error", () => dirWatcher?.close());
  } catch {
    // An unreadable directory leaves the file watcher alone; nothing worse.
  }
  attachFile();

  return () => {
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    fileWatcher?.close();
    dirWatcher?.close();
  };
}
