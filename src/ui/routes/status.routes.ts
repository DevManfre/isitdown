import { effectiveMutedUntil } from "../../core/mute.ts";
import { authorityOf } from "../../core/authority.ts";
import { getAdapter } from "../../adapters/index.ts";
import { createHash } from "node:crypto";
import { Router } from "express";
import { deriveGroups } from "../../core/groups.ts";
import { isActive } from "../../core/maintenance.ts";
import { staleReading } from "../../core/freshness.ts";
import { openSuspicion } from "../../core/suspicion.ts";
import { readiness } from "../readiness.ts";
import { readSettings } from "../dbSettings.ts";
import { applyOrder } from "../fleetOrder.ts";
import type { UiRuntimeCore } from "../runtime.ts";

/**
 * The endpoints the dashboard's status grid lives on.
 *
 * `/status` is a pure read of stored state: the grid refreshes every 30 seconds,
 * so it must never reach upstream. Only `/poll` starts a cycle, and it does so
 * through the scheduler, which means the notification path stays
 * diff engine → dispatcher exactly as a scheduled cycle would.
 */
export function statusRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();
  // The routes are mounted while the runtime is built, before the server
  // listens: as close to "started answering" as anything here can say.
  const bootedAt = new Date();

  /**
   * Liveness, and only that: the process answers. It must never fail because a
   * provider is unreachable — a restart is not the answer to someone else's
   * outage — which is what `/ready` below is for (roadmap 6.9).
   */
  router.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      providers: runtime.providerCount(),
      // `null` until the first cycle has run — roadmap 8.10: `/ready` no longer
      // waits for it, so this is where "has it polled yet" is read.
      lastCycleAt: runtime.lastCycleAt(),
      backfilling: runtime.backfill.running(),
    });
  });

  /**
   * Readiness: whether polling is actually working. `503` when the last cycle
   * is more than three intervals old (or none has run three intervals after
   * boot), or when every provider failed in it — the reading the container's
   * healthcheck asks for, since an instance whose cycle has been failing all
   * day was reporting healthy on `/health` alone.
   */
  router.get("/ready", async (_req, res) => {
    const { polling } = await runtime.configSource.load();
    const report = readiness({
      cycle: runtime.lastCycleSummary(),
      providerCount: runtime.providerCount(),
      intervalMinutes: polling.intervalMinutes,
      now: new Date(),
      bootedAt,
    });
    res.status(report.status === "ready" ? 200 : 503).json(report);
  });

  router.get("/status", async (_req, res) => {
    const config = await runtime.configSource.load();
    const services = runtime.listAllServices();
    // Computed once and reused below for the response's own `serverNow` field,
    // so the active/upcoming split and the timestamp it was split against can
    // never disagree.
    const serverNow = new Date().toISOString();

    // Roadmap 8.1: the uptime alone, not each provider's whole history — the
    // tile shows one number, and the rest was most of what this route cost.
    const uptimes = await runtime.history.getUptimes(
      services.map((service) => service.id),
      90,
    );

    const providers = await Promise.all(
      services.map(async (service) => {
        const state = await runtime.store.getState(service.id);
        return {
          id: service.id,
          name: service.name,
          adapter: service.adapter,
          baseUrl: service.baseUrl,
          enabled: service.enabled,
          overallStatus: state.last?.overallStatus ?? "unknown",
          activeIncidents: state.last?.activeIncidents ?? [],
          components: state.last?.components ?? [],
          componentSelection: service.components,
          scopeToComponents: service.scopeToComponents,
          favorite: service.favorite === true,
          fetchedAt: state.last?.fetchedAt ?? null,
          failureCount: state.failureCount,
          // Only ever a live mute: `listServices` drops one that has expired,
          // so the dashboard never has to work out whether it still counts.
          // Planned mutes too (roadmap 5.2): a schedule running now is a mute
          // like any other, and the dashboard shows it as one.
          mutedUntil: effectiveMutedUntil(service, serverNow),
          // Roadmap 5.1/5.4: where to start when it is down, and its labels.
          runbook: service.runbook ?? null,
          tags: service.tags ?? [],
          // Roadmap 9.1. Resolved rather than echoed, so the dashboard shows
          // what this provider's authority actually *is* — including for the
          // majority of rows that have never said, which is where a raw null
          // would tell the operator nothing.
          authority: authorityOf(service, getAdapter(service.adapter)),
          // Roadmap 3.7: what breaks with this provider, and who answers for
          // it — the same words every message about it carries.
          impact: service.impact ?? null,
          owner: service.owner ?? null,
          // Roadmap 1.3. Beside `overallStatus`, never folded into it: the
          // dashboard decides how loudly to show a reading the provider has not
          // declared, and every count built on the declared word stays as it was.
          suspected: openSuspicion(state),
          // Roadmap 1.8. The reading may be the adapter's last good one rather
          // than the page's current word; said beside it, never instead of it.
          // Judged as of the last read, so a provider nobody is polling any
          // more does not age into a suspicion by the clock alone.
          stale: state.last === null ? null : staleReading(state.freshness, state.last.fetchedAt),
          uptime90: uptimes.get(service.id) ?? 0,
          maintenance: {
            active: (state.last?.maintenances ?? []).filter((window) =>
              isActive(window, serverNow),
            ),
            upcoming: (state.last?.maintenances ?? []).filter(
              (window) => window.startsAt > serverNow,
            ),
          },
        };
      }),
    );

    // Roadmap 2.6. Derived here rather than in the browser for the same reason
    // every other figure is: a composite the dashboard computed itself could
    // disagree with the providers printed under it.
    const byId = new Map(
      providers.map((provider) => [provider.id, provider.overallStatus]),
    );
    const groups = deriveGroups(services, (id) => byId.get(id) ?? "unknown");
    // Roadmap 4.24. Ordered here, once, so every surface that lists the fleet
    // — the Overview's widgets, the wallboard, the palette — agrees with the
    // order the operator arranged without each one re-sorting it.
    const { fleetOrder, groupOrder } = readSettings(runtime.db, runtime.logger);

    const body = {
      providers: applyOrder(providers, fleetOrder),
      groups: applyOrder(groups, groupOrder),
      pollIntervalMinutes: config.polling.intervalMinutes,
      lastPollAt: runtime.lastCycleAt(),
      // The scheduler's armed deadline, never `lastPollAt + interval`: the two
      // disagree by the jitter of the arming draw and by any interval change
      // made since, and the countdown reads "0s" for every second of the gap.
      nextPollAt: runtime.scheduler.nextRunAt(),
      // The clock `nextPollAt` is stamped on. The dashboard measures its own
      // offset from this rather than assuming the browser and the container
      // agree — they drift apart across a host suspend, and a browser running
      // even minutes ahead reads every deadline as already expired.
      serverNow,
      // Roadmap 8.10: the 90-day history is being rebuilt from the providers'
      // feeds after boot, so the bars are still filling in.
      backfilling: runtime.backfill.running(),
    };
    // Roadmap 8.3: the ETag hashes everything but `serverNow`, which differs
    // on every read and would make every read a fresh 200. Express answers
    // `If-None-Match` with a 304 itself once the header is set. On a 304 the
    // browser hands back its cached body, stale `serverNow` included, so the
    // clock also travels as a header, which a 304 refreshes.
    const { serverNow: _clock, ...stable } = body;
    const text = JSON.stringify(stable);
    const hash = createHash("sha1").update(text).digest("base64").slice(0, 27);
    res.set("ETag", `W/"${Buffer.byteLength(text).toString(16)}-${hash}"`);
    res.set("X-Server-Now", serverNow);
    res.json(body);
  });

  router.post("/poll", async (_req, res) => {
    const result = await runtime.scheduler.triggerNow();
    res.json({
      providers: result.results.length,
      failed: result.results.filter((entry) => !entry.ok).length,
      changes: result.changes.length,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  });

  return router;
}
