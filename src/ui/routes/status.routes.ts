import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { readiness } from "../../core/readiness.ts";
import { buildStatusBody } from "../statusBody.ts";
import type { UiRuntimeCore } from "../runtime.ts";

/**
 * The endpoints the dashboard's status grid lives on.
 *
 * `/status` is a pure read of stored state: the grid refreshes every 30 seconds,
 * so it must never reach upstream. Only `/poll` starts a cycle, and it does so
 * through the scheduler, which means the notification path stays
 * diff engine → dispatcher exactly as a scheduled cycle would.
 */
/** `POST /poll`'s optional body (roadmap 12.1). */
const pollBody = z.object({ provider: z.string().min(1).optional() }).strict();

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
    const body = await buildStatusBody(runtime);
    const serverNow = body.serverNow;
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

  router.post("/poll", async (req, res) => {
    // Roadmap 12.1: `{ provider }` reads that one alone (`isitdown poll github`);
    // no body is the whole fleet, as it always was.
    const parsed = pollBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: { message: "the body is either empty or { provider: <id> }" } });
      return;
    }
    const only = parsed.data.provider;
    if (only !== undefined && !runtime.listAllServices().some((service) => service.id === only)) {
      res.status(404).json({ error: { message: `no provider called ${only}` } });
      return;
    }
    const result = only === undefined ? await runtime.scheduler.triggerNow() : await runtime.scheduler.triggerFor(only);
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
