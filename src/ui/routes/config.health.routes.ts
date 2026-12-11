import type { Router } from "express";
import { readSettings } from "../dbSettings.ts";
import { describeChannels } from "../dbChannels.ts";
import { doctorReport } from "../doctorReport.ts";
import { readHeartbeatTarget } from "../../core/outboundHeartbeat.ts";
import { abandonedProviders, installChecks } from "../installHealth.ts";
import { readPublicPageSettings } from "../publicPage.ts";
import type { UiRuntimeCore } from "../runtime.ts";

export function configHealthRoutes(runtime: UiRuntimeCore, router: Router): void {
  /**
   * Roadmap 5.15 and 5.16 in one read: the providers that look abandoned and
   * the installation's housekeeping checklist. Apart from `GET /config` because
   * it scans sample history, and because Settings asks for it on its own.
   */
  router.get("/config/health", (_req, res) => {
    const db = runtime.db;
    const now = Date.now();
    // A channel counts once it is on and every credential it needs resolves —
    // an enabled row with an empty environment variable cannot send anything.
    const enabledChannels = describeChannels(db, runtime.env).filter(
      (channel) =>
        channel.enabled &&
        channel.fields.every((field) => field.isSet || field.optional),
    ).length;
    res.json({
      abandoned: abandonedProviders(db, now),
      checks: installChecks(
        db,
        {
          enabledChannels,
          retentionDays: readSettings(db, runtime.logger).retentionDays,
          update: runtime.updateCheck.state().status,
          publicPageEnabled: readPublicPageSettings(runtime.env).enabled,
          apiTokenSet: (runtime.env["API_TOKEN"] ?? "").trim() !== "" || runtime.apiTokens.anyActive(),
        },
        now,
      ),
    });
  });

  /**
   * Roadmap 12.5: what `isitdown doctor` reads beside `/config/health` —
   * version, last cycle, delivery per channel, disk and integrity, heartbeat
   * and backup. Its own route because `quick_check` reads the whole file,
   * which no dashboard view should pay for on every visit.
   */
  router.get("/config/doctor", (_req, res) => {
    const db = runtime.db;
    const update = runtime.updateCheck.state();
    res.json({
      version: update.currentVersion,
      update: { status: update.status, latestVersion: update.latestVersion },
      ...doctorReport({
        db,
        dbPath: runtime.dbPath,
        intervalMinutes: readSettings(db, runtime.logger).pollIntervalMinutes,
        enabledChannels: describeChannels(db, runtime.env)
          .filter((channel) => channel.enabled)
          .map((channel) => channel.id),
        heartbeat: readHeartbeatTarget(runtime.env) !== undefined,
        nowMs: Date.now(),
      }),
    });
  });
}
