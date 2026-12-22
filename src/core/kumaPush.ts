import { z } from "zod";
import type { ServiceDefinition } from "./configSource.interface.ts";
import { USER_AGENT } from "./http.ts";
import { t } from "./i18n/index.ts";
import type { Logger } from "./logger.ts";
import type { CycleResult } from "./poller.ts";
import { COMPONENT_SEPARATOR, GROUP_PREFIX, TAG_PREFIX } from "./routing.ts";
import type { StateStore } from "./stateStore.interface.ts";
import type { NormalizedStatus, OverallStatus } from "./types.ts";

/**
 * The fleet mirrored into Uptime Kuma — roadmap 7.13.
 *
 * The `uptimekuma` adapter reads a Kuma page; this is the other direction, for
 * an operator whose one screen is already Kuma. Each entry pairs a target with
 * the URL of a Kuma monitor of type *Push*, and after every cycle that monitor
 * is told whether the target is up.
 *
 * Not a notifier, like the MQTT mirror (`mqtt.discovery.ts`) and for the same
 * reason: a push monitor wants a beat every interval, changed or not, and
 * raises its own alarm when the beats stop. It says where things stand, so
 * nothing here is news and nothing goes through the diff engine.
 *
 * Targets are the routing rules' own: a provider id, `group:<slug>`,
 * `tag:<slug>`, or `*`. One monitor for "anything critical is down" is
 * therefore `tag:critical`, with no second notion of criticality to maintain.
 */

/** Target to push URL. The URL's token is a credential. */
export type KumaPushMap = Readonly<Record<string, string>>;

/** Short on purpose, like the outbound heartbeat: a beat this late is a missed beat. */
export const KUMA_PUSH_TIMEOUT_MS = 5_000;

/** Statuses Kuma is told are down. A degraded provider still works, so it is up with a message. */
const DOWN: ReadonlySet<OverallStatus> = new Set(["partial_outage", "major_outage"]);

const pushUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\/[^?#]+\/api\/push\/[^/?#]+/i.test(value), "must be an Uptime Kuma push URL (…/api/push/<token>)");

// Checked on the record rather than by a key schema, whose own message zod
// folds into "Invalid key in record".
export const kumaPushSchema = z.record(z.string(), pushUrl).superRefine((map, ctx) => {
  for (const key of Object.keys(map)) {
    if (key.trim() === "") ctx.addIssue({ code: "custom", path: [key], message: "a target cannot be empty" });
    if (key.includes(COMPONENT_SEPARATOR)) {
      ctx.addIssue({ code: "custom", path: [key], message: "one component cannot be a target: name its provider" });
    }
  }
});

/**
 * `KUMA_PUSH`: `target=url` pairs separated by commas or white space. Undefined
 * when unset. Throws on a pair that cannot work, naming the target and never
 * the URL.
 */
export function readKumaPush(env: Record<string, string | undefined>): KumaPushMap | undefined {
  const pairs = (env["KUMA_PUSH"] ?? "").split(/[\s,]+/).filter((pair) => pair !== "");
  if (pairs.length === 0) return undefined;
  const map: Record<string, string> = {};
  for (const [index, pair] of pairs.entries()) {
    const at = pair.indexOf("=");
    // By position: a pair with no target may be nothing but the credential.
    if (at <= 0) throw new Error(`KUMA_PUSH: entry ${index + 1} is not target=url`);
    const key = pair.slice(0, at);
    if (map[key] !== undefined) throw new Error(`KUMA_PUSH: ${key} is listed twice`);
    map[key] = pair.slice(at + 1);
  }
  const parsed = kumaPushSchema.safeParse(map);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`KUMA_PUSH: ${String(issue?.path[0] ?? "")}: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data;
}

function covers(name: string, service: ServiceDefinition): boolean {
  if (name === "*") return true;
  if (name.startsWith(GROUP_PREFIX)) return service.group === name.slice(GROUP_PREFIX.length);
  if (name.startsWith(TAG_PREFIX)) return service.tags?.includes(name.slice(TAG_PREFIX.length)) ?? false;
  return service.id === name;
}

export interface Beat {
  up: boolean;
  msg: string;
  /** The page's answer time in ms, for a target that is one provider. */
  ping?: number | undefined;
}

interface Reading {
  service: ServiceDefinition;
  status: NormalizedStatus | null;
}

/**
 * What one monitor is told, or null for nothing at all: with no reading behind
 * it, "up" and "down" would both be invented, and a beat that does not arrive
 * is Kuma's own way of saying nobody knows.
 */
export function beatOf(readings: readonly Reading[], locale: string, single: boolean): Beat | null {
  const known = readings.filter(
    (entry): entry is { service: ServiceDefinition; status: NormalizedStatus } =>
      entry.status !== null && entry.status.overallStatus !== "unknown",
  );
  if (known.length === 0) return null;
  const word = (status: OverallStatus): string => t(locale, `status.${status.replace("_", "-")}`);
  const describe = ({ service, status }: (typeof known)[number]): string => {
    const incident = status.activeIncidents.find((entry) => entry.name !== "")?.name;
    const said = incident === undefined ? word(status.overallStatus) : `${word(status.overallStatus)} — ${incident}`;
    return single ? said : `${service.name}: ${said}`;
  };
  const down = known.filter((entry) => DOWN.has(entry.status.overallStatus));
  const troubled = down.length > 0 ? down : known.filter((entry) => entry.status.overallStatus !== "operational");
  return {
    up: down.length === 0,
    // Kuma keeps 250 characters of it; cut here so the cut is ours.
    msg: (troubled.length === 0 ? word("operational") : troubled.map(describe).join("; ")).slice(0, 250),
  };
}

export interface KumaPush {
  /**
   * Beats every monitor once. Returns at once: a Kuma that is down or slow
   * must not hold the cycle, so the requests are only waited for by `settled`.
   */
  sync(
    map: KumaPushMap | undefined,
    config: { services: readonly ServiceDefinition[]; locale: string },
    store: Pick<StateStore, "getState">,
    result: Pick<CycleResult, "results">,
  ): void;
  /** Resolves once no beat is in flight. */
  settled(): Promise<void>;
}

export function createKumaPush(logger: Logger, timeoutMs: number = KUMA_PUSH_TIMEOUT_MS): KumaPush {
  /** Targets whose last beat failed, so an hour of Kuma downtime is one warning each. */
  const failing = new Set<string>();
  const unmatched = new Set<string>();
  const inFlight = new Set<Promise<void>>();

  async function push(name: string, url: string, beat: Beat): Promise<void> {
    const to = new URL(url);
    // The URL Kuma offers to copy already carries `?status=up&msg=OK&ping=`.
    to.search = "";
    to.searchParams.set("status", beat.up ? "up" : "down");
    to.searchParams.set("msg", beat.msg);
    to.searchParams.set("ping", beat.ping === undefined ? "" : String(Math.round(beat.ping)));
    try {
      // Plain `fetch`, like the outbound heartbeat: the URL is the operator's
      // own, from the environment or config.yml, and Kuma is usually on the LAN.
      const response = await fetch(to, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (failing.delete(name)) logger.info("uptime kuma reachable again", { target: name });
    } catch (error) {
      // The target and the host, never the URL: its token is the credential.
      const fields = { target: name, host: to.host, error: error instanceof Error ? error.message : String(error) };
      if (failing.has(name)) logger.debug("uptime kuma push failed", fields);
      else logger.warn("uptime kuma push failed; the cycle carries on", fields);
      failing.add(name);
    }
  }

  return {
    sync(map, config, store, result) {
      if (map === undefined) return;
      for (const [name, url] of Object.entries(map)) {
        const services = config.services.filter((service) => service.enabled && covers(name, service));
        if (services.length === 0) {
          if (!unmatched.has(name)) logger.warn("uptime kuma push: no enabled provider answers to this target", { target: name });
          unmatched.add(name);
          continue;
        }
        unmatched.delete(name);
        const single = !(name === "*" || name.startsWith(GROUP_PREFIX) || name.startsWith(TAG_PREFIX));
        const work = (async () => {
          const readings = await Promise.all(
            services.map(async (service) => ({ service, status: (await store.getState(service.id)).last })),
          );
          const beat = beatOf(readings, config.locale, single);
          if (beat === null) return;
          const ping = single ? result.results.find((entry) => entry.providerId === name)?.latencyMs : undefined;
          await push(name, url, { ...beat, ping });
        })().catch((error: unknown) => {
          logger.warn("uptime kuma push failed; the cycle carries on", {
            target: name,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        inFlight.add(work);
        void work.finally(() => inFlight.delete(work));
      }
    },
    async settled() {
      await Promise.all(inFlight);
    },
  };
}
