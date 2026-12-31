import { Router, type Request, type Response } from "express";
import { toCsv } from "../csv.ts";
import { exportGatusYaml } from "../exportNeighbour.ts";
import { renderMonthlyReport } from "../monthlyReport.ts";
import { renderMonthlyReportHtml } from "../monthlyReportHtml.ts";
import { admissionOf, buildReportCard, quarterOf, quarterRange, renderReportCard } from "../reportCard.ts";
import { monthMinutes } from "../sla.ts";
import { buildSlaEvidence, renderSlaEvidence } from "../slaEvidence.ts";
import type { UiRuntimeCore } from "../runtime.ts";
import { ALLOWED_DAYS, parseDays } from "./historyWindow.ts";
import { readIncidentQuery } from "./incidentQuery.ts";
import { DEPRECATED_EXPORTS } from "../deprecations.ts";
import { pageCsp } from "../securityHeaders.ts";

/**
 * CSV and JSON exports of what the dashboard already shows (roadmap 4.6).
 *
 * Everything the UI edition knows lives in one SQLite file, which makes
 * "report last quarter's uptime to someone who does not have the dashboard" a
 * question the dashboard cannot answer. These four endpoints answer it with the
 * same queries the views run — the incident export reads the incident search's
 * own filter (`readIncidentQuery`) and the history export the same aggregation
 * the charts are drawn from — so an export can never disagree with the screen
 * it was taken from.
 *
 * The rows are served as a download rather than rendered, because a browser
 * that displays a CSV inline is a browser the operator then has to save from by
 * hand.
 */

/**
 * Rows one export may carry. A ten-year retention over a large fleet is
 * unbounded, and a response that has to be buffered to be counted should not be
 * either. Hitting it is reported rather than silently trimmed — a truncated
 * uptime report that looks complete is worse than no report.
 */
const MAX_ROWS = 20_000;
const TRUNCATED_HEADER = "X-IsItDown-Truncated";

export function exportRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();

  const incidents = (format: "csv" | "json") => async (req: Request, res: Response) => {
    const { provider, state, query, days, filter } = readIncidentQuery(req.query, runtime);
    const rows = await runtime.store.listIncidents({
      ...filter,
      ...(state === "all" ? {} : { state }),
      limit: MAX_ROWS,
    });
    const truncated = rows.length === MAX_ROWS;
    if (truncated) res.setHeader(TRUNCATED_HEADER, "true");

    const name = `incidents${provider === null ? "" : `-${provider}`}`;
    if (format === "csv") {
      send(res, "csv", name, "text/csv; charset=utf-8", incidentsCsv(rows));
      return;
    }
    send(
      res,
      "json",
      name,
      "application/json; charset=utf-8",
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          filter: { provider, state, query: query === "" ? null : query, days: days === 0 ? null : days },
          count: rows.length,
          truncated,
          incidents: rows,
        },
        null,
        2,
      )}\n`,
    );
  };

  const history = (format: "csv" | "json") => async (req: Request, res: Response) => {
    const days = parseDays(req.query["days"] ?? undefined);
    if (days === null) {
      res.status(400).json({ error: { message: `days must be one of ${ALLOWED_DAYS.join(", ")}` } });
      return;
    }

    const { intervalMinutes } = (await runtime.configSource.load()).polling;
    const provider = req.query["provider"];
    const scoped = typeof provider === "string" && provider !== "" ? provider : null;

    if (scoped !== null && !runtime.listAllServices().some((service) => service.id === scoped)) {
      res.status(404).json({ error: { message: `unknown provider: ${scoped}` } });
      return;
    }

    // One provider or the whole fleet, from the same two calls `/history`
    // serves the charts with: a disabled provider leaves the fleet export the
    // way it leaves the table, and is still exportable by name.
    const histories =
      scoped === null
        ? (await runtime.history.getSummary(days, intervalMinutes, runtime.enabledProviderIds())).providers
        : [await runtime.history.getProviderHistory(scoped, days, intervalMinutes)];

    const name = `history-${days}d${scoped === null ? "" : `-${scoped}`}`;
    if (format === "csv") {
      send(res, "csv", name, "text/csv; charset=utf-8", historyCsv(histories));
      return;
    }
    send(
      res,
      "json",
      name,
      "application/json; charset=utf-8",
      `${JSON.stringify({ generatedAt: new Date().toISOString(), days, providers: histories }, null, 2)}\n`,
    );
  };

  /**
   * Provider trust cards, and every episode behind them — roadmap 8.1.
   *
   * The one export whose *provenance* matters as much as its numbers, because
   * this is the one that gets quoted at a provider. So the document carries
   * what it excluded and why, how coarse its clock was, and the fact that it
   * looked from exactly one place: a median admission delay with no error bar
   * and no exclusion count reads like a measurement, and it is an observation
   * from one container on one network.
   *
   * Cards below the ten-episode floor are exported as the floor sees them — a
   * count and nothing else — rather than dropped. Someone reading the file has
   * to be able to tell "we have not seen enough" from "this pair does not exist".
   */
  const trust = (format: "csv" | "json") => async (req: Request, res: Response): Promise<void> => {
    const days = parseDays(req.query["days"]) || 90;
    const pairs = runtime.trustPairs();
    const rows = pairs.map((pair) => ({
      pair,
      card: runtime.trust.card(pair, days),
      episodes: runtime.trust.episodes(pair, days),
    }));

    if (format === "csv") {
      send(res, "csv", "trust", "text/csv; charset=utf-8", trustCsv(rows));
      return;
    }
    send(
      res,
      "json",
      "trust",
      "application/json; charset=utf-8",
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          days,
          vantagePoint:
            "one probe, one network, one location — a route broken between this container and the provider reads here as the provider being wrong",
          pairs: rows,
        },
        null,
        2,
      )}\n`,
    );
  };

  /**
   * The month written up — roadmap 4.7. The exports above hand over rows;
   * this hands over the paragraph somebody was going to write from them.
   *
   * `month` defaults to the current one rather than the last complete one: the
   * common ask is "how are we doing this month", and a month still running is
   * flagged inside the document rather than refused.
   */
  const monthly = (format: "md" | "html") => async (req: Request, res: Response): Promise<void> => {
    const month = readMonth(req, res);
    if (month === null) return;

    const { intervalMinutes } = (await runtime.configSource.load()).polling;
    // The fleet as the dashboard shows it: a disabled provider is left out
    // here for the same reason it is left out of the history page, and its
    // samples stay in the store either way.
    const report = await runtime.history.getMonthlyReport(month, intervalMinutes, runtime.enabledProviderIds());
    const names = new Map(runtime.listAllServices().map((service) => [service.id, service.name]));

    if (format === "md") {
      send(res, "md", `uptime-${month}`, "text/markdown; charset=utf-8", renderMonthlyReport(report, names));
      return;
    }
    // Roadmap 6.6: the same month as a page that prints to PDF. Served inline
    // rather than as an attachment — the point is to open it and print it, and
    // a browser saving it to disk first is one step in the way.
    const html = renderMonthlyReportHtml(report, names, new Date().toISOString());
    res.setHeader("content-type", "text/html; charset=utf-8");
    // Roadmap 9.10: its own styles by hash, nothing else, never framed.
    res.setHeader("content-security-policy", pageCsp(html, false));
    res.send(html);
  };

  /**
   * One provider's month as evidence for an SLA credit — roadmap 6.5. Any
   * month, not just the running one: a claim is filed once the month has
   * closed, which is exactly when the budget card has moved on to the next.
   */
  const slaEvidence = (format: "md" | "json") => async (req: Request, res: Response): Promise<void> => {
    const month = readMonth(req, res);
    if (month === null) return;
    const providerId = req.query["provider"];
    const service = runtime.listAllServices().find((entry) => entry.id === providerId);
    if (service === undefined) {
      res.status(404).json({ error: { message: `unknown provider: ${String(providerId ?? "")}` } });
      return;
    }
    if (service.slaTarget === undefined) {
      res.status(409).json({ error: { message: `${service.id} has no SLA target — set one to export evidence against it` } });
      return;
    }

    const { intervalMinutes } = (await runtime.configSource.load()).polling;
    const report = await runtime.history.getMonthlyReport(month, intervalMinutes, [service.id]);
    const measured = report.providers[0];
    if (measured === undefined) {
      res.status(404).json({ error: { message: `unknown provider: ${service.id}` } });
      return;
    }
    const start = new Date(`${month}-01T00:00:00.000Z`);
    const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const samples = await runtime.store.getSamplesBetween(service.id, start.toISOString(), next.toISOString());

    const evidence = buildSlaEvidence({
      providerId: service.id,
      providerName: service.name,
      statusPage: service.baseUrl,
      target: service.slaTarget,
      month,
      from: report.from,
      to: report.to,
      partial: report.partial,
      monthMinutes: monthMinutes(start),
      intervalMinutes,
      report: measured,
      samples,
      incidents: report.incidents,
      generatedAt: new Date().toISOString(),
    });

    const name = `sla-evidence-${service.id}-${month}`;
    if (format === "md") {
      send(res, "md", name, "text/markdown; charset=utf-8", renderSlaEvidence(evidence));
      return;
    }
    send(res, "json", name, "application/json; charset=utf-8", `${JSON.stringify(evidence, null, 2)}\n`);
  };

  /**
   * The quarterly vendor report card — roadmap 6.8: one grade per axis per
   * provider, built from the same range report the monthly one reads and the
   * same episodes the trust card reads, so no figure on it can disagree with
   * the screen it came from.
   */
  const reportCard = (format: "md" | "json") => async (req: Request, res: Response): Promise<void> => {
    const today = new Date().toISOString().slice(0, 10);
    const asked = req.query["quarter"];
    const quarter = typeof asked === "string" && asked !== "" ? asked : quarterOf(today);
    const range = quarterRange(quarter);
    if (range === null || range.from > today) {
      res.status(400).json({ error: { message: `quarter must be YYYY-Qn and already started, e.g. ${quarterOf(today)}` } });
      return;
    }
    const to = range.to > today ? today : range.to;

    const { intervalMinutes } = (await runtime.configSource.load()).polling;
    const report = await runtime.history.getRangeReport(range.from, to, intervalMinutes, runtime.enabledProviderIds());
    const names = new Map(runtime.listAllServices().map((service) => [service.id, service.name]));
    const pairs = runtime.trustPairs();
    // Episodes are listed back from now, so the window reaches the quarter's start.
    const sinceStart = Math.ceil((Date.now() - Date.parse(`${range.from}T00:00:00.000Z`)) / 86_400_000) + 1;

    const card = buildReportCard({
      quarter,
      from: range.from,
      to,
      partial: range.to >= today,
      generatedAt: new Date().toISOString(),
      providers: report.providers.map((provider) => {
        // The whole-page pair speaks for the provider when there is one; a
        // component pair is the next best reading of the same page.
        const pair =
          pairs.find((entry) => entry.pageId === provider.providerId && entry.componentId === "") ??
          pairs.find((entry) => entry.pageId === provider.providerId);
        return {
          providerId: provider.providerId,
          name: names.get(provider.providerId) ?? provider.providerId,
          uptime: provider.uptime,
          admission: pair === undefined ? null : admissionOf(runtime.trust.episodes(pair, sinceStart), range.from, to),
        };
      }),
      incidents: report.incidents,
    });

    const name = `report-card-${quarter}`;
    if (format === "md") {
      send(res, "md", name, "text/markdown; charset=utf-8", renderReportCard(card));
      return;
    }
    send(res, "json", name, "application/json; charset=utf-8", `${JSON.stringify(card, null, 2)}\n`);
  };

  /**
   * The fleet as a Gatus `config.yaml` endpoint list (roadmap 17.4) — one file
   * a neighbour reads natively, built the same way `/config/export` builds a
   * Light `config.yml`: a pure translation over the same database, nothing
   * Express-specific inside it. See `exportNeighbour.ts` for what does and does
   * not have a Gatus equivalent, and why.
   */
  const gatus = (_req: Request, res: Response): void => {
    send(res, "yaml", "gatus", "text/yaml; charset=utf-8", exportGatusYaml(runtime.db, runtime.logger));
  };

  // Two paths per resource rather than one with a `format` parameter: the
  // extension in the url is what makes the downloaded file open in the right
  // application, and Express 5 no longer accepts an inline pattern to constrain
  // the parameter to the two formats that exist.
  // Roadmap 16.3: the twins nothing in the dashboard links to answer as
  // before, with RFC 9745 headers and one log line, until 3.0 removes them.
  const deprecated = (path: string) => runtime.deprecations.mark(path, DEPRECATED_EXPORTS[path] ?? "");
  router.get("/export/incidents.csv", incidents("csv"));
  router.get("/export/incidents.json", incidents("json"));
  router.get("/export/history.csv", history("csv"));
  router.get("/export/history.json", deprecated("/export/history.json"), history("json"));
  router.get("/export/trust.csv", deprecated("/export/trust.csv"), trust("csv"));
  router.get("/export/trust.json", deprecated("/export/trust.json"), trust("json"));
  router.get("/export/monthly.md", monthly("md"));
  router.get("/export/monthly.html", monthly("html"));
  router.get("/export/sla-evidence.md", slaEvidence("md"));
  router.get("/export/sla-evidence.json", deprecated("/export/sla-evidence.json"), slaEvidence("json"));
  router.get("/export/report-card.md", reportCard("md"));
  router.get("/export/report-card.json", deprecated("/export/report-card.json"), reportCard("json"));
  router.get("/export/gatus.yaml", gatus);

  return router;
}

/**
 * `month` as `YYYY-MM`, defaulting to the current one. The current rather than
 * the last complete month: the common ask is "how are we doing this month", and
 * a month still running is flagged inside the document rather than refused.
 * Answers the 400 itself and returns `null` when the value is malformed.
 */
function readMonth(req: Request, res: Response): string | null {
  const asked = req.query["month"];
  const month = typeof asked === "string" && asked !== "" ? asked : new Date().toISOString().slice(0, 7);
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month;
  res.status(400).json({ error: { message: `month must be YYYY-MM, e.g. ${new Date().toISOString().slice(0, 7)}` } });
  return null;
}

/** `isitdown-incidents-2026-09-09.csv`: dated, so two exports never collide in a downloads folder. */
function send(
  res: Response,
  format: "csv" | "json" | "md" | "yaml",
  name: string,
  contentType: string,
  body: string,
): void {
  const day = new Date().toISOString().slice(0, 10);
  res.setHeader("content-type", contentType);
  res.setHeader("content-disposition", `attachment; filename="isitdown-${name}-${day}.${format}"`);
  res.send(body);
}

function incidentsCsv(rows: Awaited<ReturnType<UiRuntimeCore["store"]["listIncidents"]>>): string {
  return toCsv(
    ["provider_id", "incident_id", "name", "impact", "status", "started_at", "updated_at", "resolved_at"],
    rows.map((row) => [
      row.providerId,
      row.incidentId,
      row.name,
      row.impact,
      row.status,
      row.startedAt,
      row.updatedAt,
      row.resolvedAt,
    ]),
  );
}

/**
 * One row per provider per day: the status the day is coloured by beside the
 * uptime the bar is drawn from. Both, because a worst-status cannot say how
 * much of the day was up and a percentage cannot say what went wrong.
 */
function historyCsv(
  histories: Awaited<ReturnType<UiRuntimeCore["history"]["getProviderHistory"]>>[],
): string {
  return toCsv(
    ["provider_id", "day", "worst_status", "uptime_pct"],
    histories.flatMap((history) => {
      const uptimeByDay = new Map(history.dailySeries.map((entry) => [entry.day, entry.uptime]));
      return history.buckets.map((bucket) => [
        history.providerId,
        bucket.day,
        bucket.status,
        uptimeByDay.get(bucket.day) ?? null,
      ]);
    }),
  );
}

/**
 * One row per episode, with the pair repeated on each — a flat file somebody
 * opens in a spreadsheet, where a nested card would have to be unpacked by
 * hand. `excluded` carries the reason rather than a boolean, because "this was
 * declared maintenance" and "our own container was blind" are different answers
 * to the same objection.
 */
function trustCsv(
  rows: {
    pair: { probeId: string; pageId: string; componentId: string };
    episodes: {
      probeDownAt: string;
      probeUpAt: string;
      pageAdmittedAt: string | null;
      outcome: string;
      excluded: string | null;
      delayMinutes: number | null;
      observedMinutes: number;
      admittedMinutes: number;
      resolutionMinutes: number;
    }[];
  }[],
): string {
  return toCsv(
    [
      "probe_id",
      "page_id",
      "component_id",
      "probe_down_at",
      "probe_up_at",
      "page_admitted_at",
      "outcome",
      "excluded",
      "delay_minutes",
      "observed_minutes",
      "admitted_minutes",
      "resolution_minutes",
    ],
    rows.flatMap((row) =>
      row.episodes.map((episode) => [
        row.pair.probeId,
        row.pair.pageId,
        row.pair.componentId,
        episode.probeDownAt,
        episode.probeUpAt,
        episode.pageAdmittedAt,
        episode.outcome,
        episode.excluded,
        episode.delayMinutes,
        episode.observedMinutes,
        episode.admittedMinutes,
        episode.resolutionMinutes,
      ]),
    ),
  );
}
