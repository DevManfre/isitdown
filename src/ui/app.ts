import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { apiToken, presentedToken, readTokenPolicy, tokenIsValid } from "./apiToken.ts";
import { authRoutes, passphraseGate, readPassphrase, RECOMMENDED_MIN_LENGTH, sessionKeys } from "./passphrase.ts";
import { compression } from "./compression.ts";
import { demoGuard, demoMode } from "./demoMode.ts";
import { originGuard } from "./originGuard.ts";
import { createRateLimiter, rateLimit, readRateLimits } from "./rateLimit.ts";
import { dashboardPage, securityHeaders } from "./securityHeaders.ts";
import { proxyIdentity, readProxyTrust } from "./trustedProxy.ts";
import { badgeRoutes } from "./routes/badge.routes.ts";
import { configRoutes } from "./routes/config.routes.ts";
import { debugRoutes } from "./routes/debug.routes.ts";
import { homeassistantRoutes } from "./routes/homeassistant.routes.ts";
import { openapiRoutes } from "./routes/openapi.routes.ts";
import { eventsRoutes } from "./routes/events.routes.ts";
import { exportRoutes } from "./routes/export.routes.ts";
import { feedsRoutes } from "./routes/feeds.routes.ts";
import { historyRoutes } from "./routes/history.routes.ts";
import { incidentsRoutes } from "./routes/incidents.routes.ts";
import { aiRoutes } from "./routes/ai.routes.ts";
import { operatorSeriesRoutes } from "./routes/operatorSeries.routes.ts";
import { searchRoutes } from "./routes/search.routes.ts";
import { mapRoutes } from "./routes/map.routes.ts";
import { dashboardsRoutes } from "./routes/dashboards.routes.ts";
import { maintenancesRoutes } from "./routes/maintenances.routes.ts";
import { metricsRoutes } from "./routes/metrics.routes.ts";
import { notificationsRoutes } from "./routes/notifications.routes.ts";
import { preferencesRoutes } from "./routes/preferences.routes.ts";
import { publicRoutes } from "./routes/public.routes.ts";
import { renderRoutes } from "./routes/render.routes.ts";
import { reliabilityRoutes } from "./routes/reliability.routes.ts";
import { coincidenceRoutes } from "./routes/coincidence.routes.ts";
import { pushRoutes } from "./routes/push.routes.ts";
import { actionsRoutes } from "./routes/actions.routes.ts";
import { drillsRoutes } from "./routes/drills.routes.ts";
import { heartbeatRoutes } from "./routes/heartbeat.routes.ts";
import { slaRoutes } from "./routes/sla.routes.ts";
import { trustRoutes } from "./routes/trust.routes.ts";
import { statusRoutes } from "./routes/status.routes.ts";
import type { UiRuntimeCore } from "./runtime.ts";

const PUBLIC_DIR = process.env["WEB_DIR"] ?? new URL("./public/", import.meta.url).pathname;

/**
 * The dashboard's HTTP surface. Every response is JSON except the static
 * dashboard itself, including errors: a browser fetch that gets an HTML error
 * page back reports a parse failure instead of the real problem.
 */
export function createApp(runtime: UiRuntimeCore): Express {
  const app = express();
  app.disable("x-powered-by");
  // Roadmap 9.10: nosniff, no referrer, no powerful features, and a
  // Content-Security-Policy that lets a non-page response load nothing. The
  // three HTML pages set their own policy over it.
  app.use(securityHeaders());
  // Roadmap 8.3: brotli or gzip on every GET worth it, the static bundle
  // included; the event stream and anything already compressed pass as is.
  app.use(compression());
  // Roadmap 9.3: who the trusted proxy says the user is — and, from anywhere
  // else, the identity header removed before any route can read it.
  const proxy = readProxyTrust(runtime.env);
  for (const entry of proxy.unusable) {
    runtime.logger.warn(`TRUSTED_PROXY entry "${entry}" is neither an address nor a CIDR range; it is ignored`);
  }
  if (proxy.deprecatedHeader) {
    runtime.logger.warn("AUDIT_ACTOR_HEADER is deprecated: use IDENTITY_HEADER, read only from TRUSTED_PROXY");
  }
  app.use(proxyIdentity(proxy.trust));
  // Roadmap 9.9: before the token check, so guessing a token costs a write.
  const rateLimits = readRateLimits(runtime.env);
  for (const entry of rateLimits.unusable) {
    runtime.logger.warn(`RATE_LIMITS entry "${entry}" is not kind=perMinute with kind push, outbound or write; it is ignored`);
  }
  if (rateLimits.limits !== null) {
    const limiter = createRateLimiter(rateLimits.limits);
    app.use(rateLimit(limiter, proxy.trust, (kind) => runtime.metrics.recordRateLimited(kind)));
  }
  // Roadmap 10.12: the public demo refuses every write, before a body is read.
  if (demoMode(runtime.env)) app.use(demoGuard());
  // Roadmap 9.2: with `DASHBOARD_PASSPHRASE` set, nothing but the shell and
  // what is public by construction answers without its session or a token.
  // Before the token check, which reads how the request got in.
  const passphrase = readPassphrase(runtime.env);
  const keys = passphrase === "" ? null : sessionKeys(passphrase);
  if (keys !== null) {
    if (passphrase.length < RECOMMENDED_MIN_LENGTH) {
      runtime.logger.warn(`DASHBOARD_PASSPHRASE is shorter than ${RECOMMENDED_MIN_LENGTH} characters; a longer one is much harder to guess`);
    }
    const tokenPolicy = readTokenPolicy(runtime.env);
    app.use(
      passphraseGate({
        keys,
        trust: proxy.trust,
        tokenValid: (req) =>
          tokenIsValid(
            tokenPolicy,
            presentedToken({ authorization: req.get("authorization"), apiToken: req.get("x-api-token") }),
            runtime.apiTokens,
          ),
      }),
    );
  }
  // Then, before the body parsers: a request this instance will not answer
  // should be refused before 512 MB of it has been read (roadmap 4.15). Does
  // nothing at all unless `API_TOKEN` is set.
  app.use(apiToken(runtime.env, runtime.apiTokens, proxy.trust));
  // Refuse a foreign-origin or rebound-host write before any body is parsed.
  app.use(originGuard(runtime.env));
  app.use(express.json({ limit: "64kb" }));
  // The config import (roadmap 4.3) takes a `config.yml` as it stands, so the
  // YAML content types arrive as text rather than as a JSON string.
  app.use(express.text({ limit: "256kb", type: ["text/yaml", "application/x-yaml", "text/plain"] }));
  // A database restore (roadmap 4.4) uploads the whole file. The cap is
  // generous because a year of history on a large fleet legitimately is: the
  // limit that matters is the operator's own disk, and a smaller one here would
  // refuse exactly the backup worth restoring.
  app.use(express.raw({ limit: "512mb", type: ["application/octet-stream", "application/x-sqlite3"] }));

  app.use(authRoutes({ keys, trust: proxy.trust }));
  app.use(statusRoutes(runtime));
  app.use(eventsRoutes(runtime));
  app.use(historyRoutes(runtime));
  app.use(slaRoutes(runtime));
  app.use(reliabilityRoutes(runtime));
  app.use(coincidenceRoutes(runtime));
  app.use(trustRoutes(runtime));
  app.use(pushRoutes(runtime));
  app.use(actionsRoutes(runtime));
  app.use(drillsRoutes(runtime));
  app.use(heartbeatRoutes(runtime));
  app.use(incidentsRoutes(runtime));
  app.use(searchRoutes(runtime));
  app.use(notificationsRoutes(runtime));
  app.use(configRoutes(runtime));
  // After the config router, whose audit middleware records the AI key writes.
  app.use(aiRoutes(runtime));
  app.use(operatorSeriesRoutes(runtime));
  app.use(preferencesRoutes(runtime));
  app.use(exportRoutes(runtime));
  app.use(feedsRoutes(runtime));
  app.use(mapRoutes(runtime));
  app.use(dashboardsRoutes(runtime));
  app.use(maintenancesRoutes(runtime));
  app.use(metricsRoutes(runtime));
  app.use(badgeRoutes(runtime));
  app.use(renderRoutes(runtime));
  app.use(debugRoutes(runtime));
  app.use(homeassistantRoutes(runtime));
  app.use(openapiRoutes());
  // Roadmap 5.1. Registers nothing at all unless `PUBLIC_PAGE=true`.
  app.use(publicRoutes(runtime));

  // The dashboard's page itself, with a fresh CSP nonce (roadmap 9.10); its
  // assets below, as files.
  app.use(dashboardPage(PUBLIC_DIR));
  app.use(express.static(PUBLIC_DIR, { extensions: ["html"] }));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { message: "not found" } });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : String(error);
    // The body parsers refuse a malformed, mistyped or oversized body with a
    // 4xx of their own: that is the client's mistake, not a failure to log.
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: { message } });
      return;
    }
    runtime.logger.error("request failed", { error: message });
    res.status(500).json({ error: { message } });
  });

  return app;
}
