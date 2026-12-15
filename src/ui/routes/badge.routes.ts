import { effectiveMutedUntil } from "../../core/mute.ts";
import { Router } from "express";
import { readSettings } from "../dbSettings.ts";
import { listServices } from "../dbServices.ts";
import type { UiRuntimeCore } from "../runtime.ts";
import type { OverallStatus } from "../../core/types.ts";
import { BADGE_COLORS, BADGE_LABELS, renderBadge, worstStatus } from "../../core/badge.ts";

/**
 * Two read-only endpoints aimed outward rather than at the dashboard (roadmap
 * 4.8 and 4.11): an SVG badge for a README, and one summary JSON in the shape
 * the homelab dashboards (`homepage`, Dashy) already know how to draw.
 *
 * Both are pure reads of stored state — no provider is contacted, nothing is
 * recorded — so a README rendered by every visitor to a repository, or a home
 * page polling every ten seconds, costs a SQLite read and nothing upstream.
 */

export function badgeRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();
  const db = runtime.db;

  /**
   * `/badge/github.svg`, plus `/badge.svg` for the whole fleet.
   *
   * A badge is embedded in a README that is cached hard by GitHub's camo proxy,
   * so the response asks for a short cache rather than none: long enough that a
   * popular README does not become a load generator, short enough that a badge
   * is not still green an hour into an outage.
   */
  const sendBadge = (res: Parameters<Parameters<Router["get"]>[1]>[1], label: string, status: OverallStatus): void => {
    res
      .type("image/svg+xml")
      .set("cache-control", "max-age=60, s-maxage=60")
      .send(renderBadge(label, BADGE_LABELS[status], BADGE_COLORS[status]));
  };

  router.get("/badge.svg", async (_req, res) => {
    const services = listServices(db).filter((service) => service.enabled);
    const statuses = await Promise.all(
      services.map(async (service) => (await runtime.store.getState(service.id)).last?.overallStatus ?? "unknown"),
    );
    sendBadge(res, "status", worstStatus(statuses));
  });

  router.get("/badge/:providerId.svg", async (req, res) => {
    const service = listServices(db).find((entry) => entry.id === req.params.providerId);
    if (service === undefined) {
      // A badge, not a JSON error: whatever went wrong, what is on the page is
      // an image, and "unknown provider" is more use there than a broken image
      // icon. 404 so a script can still tell.
      res.status(404);
      sendBadge(res, req.params.providerId, "unknown");
      return;
    }
    const state = await runtime.store.getState(service.id);
    sendBadge(res, service.name, state.last?.overallStatus ?? "unknown");
  });

  /**
   * One summary object for a homelab home page's custom-API widget.
   *
   * The shape is deliberately flat and small — counts and one worst-status
   * word, no nested history — because those widgets render a handful of
   * key/value pairs and poll often.
   *
   * It is a public API (roadmap 7.7): Homepage, Homarr, Glance and Dashy
   * configs name these fields. A field may be added; one renamed or removed
   * bumps `version`, which those configs can then check.
   */
  router.get("/widget", async (_req, res) => {
    const services = listServices(db).filter((service) => service.enabled);
    const states = await Promise.all(
      services.map(async (service) => ({
        service,
        state: await runtime.store.getState(service.id),
      })),
    );

    const statuses = states.map(({ state }) => state.last?.overallStatus ?? "unknown");
    const incidents = states.reduce((total, { state }) => total + (state.last?.activeIncidents.length ?? 0), 0);
    const { retentionDays } = readSettings(db, runtime.logger);

    res.json({
      version: 1,
      status: worstStatus(statuses),
      providers: services.length,
      operational: statuses.filter((status) => status === "operational").length,
      degraded: statuses.filter((status) => status === "degraded").length,
      down: statuses.filter((status) => status === "partial_outage" || status === "major_outage").length,
      unknown: statuses.filter((status) => status === "unknown").length,
      muted: services.filter((service) => effectiveMutedUntil(service, new Date().toISOString()) !== null).length,
      incidents,
      lastPollAt: runtime.lastCycleAt(),
      retentionDays,
    });
  });

  return router;
}
