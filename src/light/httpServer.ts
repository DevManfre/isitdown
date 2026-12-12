import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BADGE_COLORS, BADGE_LABELS, renderBadge, worstStatus } from "../core/badge.ts";
import type { ServiceDefinition } from "../core/configSource.interface.ts";
import type { Logger } from "../core/logger.ts";
import type { MetricsRegistry } from "../core/metrics.ts";
import { readiness, type CycleSummary } from "../core/readiness.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import type { OverallStatus } from "../core/types.ts";

/**
 * The Light edition's optional HTTP surface — roadmap 11.1.
 *
 * The Light edition listens on nothing by design, and still does unless
 * `LIGHT_HTTP_PORT` is set: then it answers exactly four things, all reads of
 * what the process already holds — `/health`, `/ready`, `/metrics` and the
 * status badge. No dashboard, no write, nothing that reaches a provider, so a
 * Prometheus scrape or a Kubernetes probe costs a lookup in memory.
 *
 * Node's own `http` rather than Express, as the outpost does: four GET routes
 * do not earn a framework, and the Light image does not ship one.
 */

export interface LightHttpOptions {
  port: number;
  host: string;
}

/**
 * `LIGHT_HTTP_PORT`, or `null` when it is unset or empty — the default, and the
 * edition's behaviour before this existed. Anything else that is not a port
 * number throws: a typo here would otherwise look like a probe that never
 * answers, which is the failure this port exists to rule out.
 */
export function readLightHttpPort(env: NodeJS.ProcessEnv): number | null {
  const raw = env["LIGHT_HTTP_PORT"]?.trim();
  if (raw === undefined || raw === "") return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`LIGHT_HTTP_PORT must be a port number from 1 to 65535, got "${raw}"`);
  }
  return port;
}

export interface LightHttpDeps {
  store: StateStore;
  metrics: MetricsRegistry;
  /** The providers the last loaded configuration polls. */
  enabledServices(): ServiceDefinition[];
  intervalMinutes(): number;
  lastCycle(): CycleSummary | null;
  bootedAt: Date;
  logger: Logger;
}

/** Same cache window as the UI edition's badge, for the same README proxies. */
const BADGE_CACHE = "max-age=60, s-maxage=60";
const METRICS_TYPE = "text/plain; version=0.0.4; charset=utf-8";
const BADGE_PATH = /^\/badge\/([^/]+)\.svg$/;

export function createLightHttpServer(deps: LightHttpDeps): Server {
  return createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      deps.logger.error("light http request crashed", {
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) send(res, 500, "application/json", JSON.stringify({ error: "internal error" }));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", "http://light").pathname;
    const known = path === "/health" || path === "/ready" || path === "/metrics" || path === "/badge.svg" || BADGE_PATH.test(path);
    if (!known) {
      send(res, 404, "application/json", JSON.stringify({ error: "not found" }));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }

    if (path === "/health") {
      send(res, 200, "application/json", JSON.stringify({ ok: true }));
      return;
    }

    if (path === "/ready") {
      const report = readiness({
        cycle: deps.lastCycle(),
        providerCount: deps.enabledServices().length,
        intervalMinutes: deps.intervalMinutes(),
        now: new Date(),
        bootedAt: deps.bootedAt,
      });
      send(res, report.status === "ready" ? 200 : 503, "application/json", JSON.stringify(report));
      return;
    }

    if (path === "/metrics") {
      send(res, 200, METRICS_TYPE, await deps.metrics.render());
      return;
    }

    const services = deps.enabledServices();
    const statusOf = async (id: string): Promise<OverallStatus> =>
      (await deps.store.getState(id)).last?.overallStatus ?? "unknown";

    let code = 200;
    let label = "status";
    let status: OverallStatus;
    const single = BADGE_PATH.exec(path);
    if (single === null) {
      status = worstStatus(await Promise.all(services.map((service) => statusOf(service.id))));
    } else {
      const id = decodeURIComponent(single[1] as string);
      const service = services.find((entry) => entry.id === id);
      // Like the UI edition: an unknown provider still gets a badge, since what
      // sits on the page is an image, and a 404 so a script can tell.
      label = service?.name ?? id;
      status = service === undefined ? "unknown" : await statusOf(service.id);
      if (service === undefined) code = 404;
    }
    res.setHeader("cache-control", BADGE_CACHE);
    send(res, code, "image/svg+xml", renderBadge(label, BADGE_LABELS[status], BADGE_COLORS[status]));
  }
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body) });
  res.end(res.req.method === "HEAD" ? undefined : body);
}
