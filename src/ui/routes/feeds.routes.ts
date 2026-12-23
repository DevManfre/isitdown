import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { incidentsIcs, incidentsRss, maintenancesIcs, type FeedInput } from "../feeds.ts";
import type { UiRuntimeCore } from "../runtime.ts";
import { readIncidentQuery } from "./incidentQuery.ts";

/**
 * The incident history as an RSS feed and as a calendar — roadmap 4.9.
 *
 * The same rows the incident list pages and the CSV exports, in the one shape a
 * reader or a calendar consumes without an API client. They read the incident
 * search's own filter (`readIncidentQuery`), so a url copied out of the
 * dashboard keeps answering the question it was copied from.
 *
 * Unlike the exports these are served inline: a feed reader that is handed a
 * `content-disposition: attachment` saves the file instead of subscribing to
 * it.
 */

/**
 * How many incidents a feed carries. Fixed rather than a parameter: a reader
 * polls a stored url forever, and a feed that could be widened into the whole
 * retention window would be a second, unpaged incident API.
 */
const FEED_SIZE = 200;

/**
 * How far back a maintenance feed still carries a window by its start. Long
 * enough that last week's window stays on the calendar it was planned in — a
 * subscribed calendar deletes an event the feed stops carrying.
 */
const MAINTENANCE_DAYS = 30;

/** `github,cloudflare` — blank is every enabled provider. */
const providerListSchema = z
  .string()
  .transform((value) => value.split(",").map((id) => id.trim()).filter((id) => id !== ""));

export function feedsRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();

  const feed = (format: "xml" | "ics") => async (req: Request, res: Response) => {
    const { state, filter } = readIncidentQuery(req.query, runtime);
    const rows = await runtime.store.listIncidents({
      ...filter,
      ...(state === "all" ? {} : { state }),
      limit: FEED_SIZE,
    });

    // `req.host` honours the proxy headers Express already trusts, so a feed
    // behind a reverse proxy links back to the address the operator reached the
    // dashboard on rather than to the container's own port.
    const origin = `${req.protocol}://${req.host}`;
    const names = new Map(runtime.listAllServices().map((service) => [service.id, service.name]));
    const input: FeedInput = {
      rows,
      nameFor: (providerId) => names.get(providerId) ?? providerId,
      origin,
      generatedAt: new Date(),
      self: `${origin}${req.originalUrl}`,
    };

    if (format === "xml") {
      res.setHeader("content-type", "application/rss+xml; charset=utf-8");
      res.send(incidentsRss(input));
      return;
    }
    res.setHeader("content-type", "text/calendar; charset=utf-8");
    res.send(incidentsIcs(input));
  };

  router.get("/feeds/incidents.xml", feed("xml"));
  router.get("/feeds/incidents.ics", feed("ics"));

  // Roadmap 7.3: every declared window, the provider's and the operator's own
  // (those are merged into the reading, so they are stored the same way).
  router.get("/feeds/maintenances.ics", async (req, res) => {
    const enabled = runtime.enabledProviderIds();
    // A repeated `?provider=` arrives as an array: unusable, so no narrowing.
    const provider = req.query["provider"];
    const wanted = typeof provider === "string" ? providerListSchema.parse(provider) : undefined;
    const providerIds = wanted === undefined || wanted.length === 0 ? enabled : enabled.filter((id) => wanted.includes(id));
    const rows = await runtime.store.listMaintenances({ providerIds, days: MAINTENANCE_DAYS, limit: FEED_SIZE });

    // Component names live in the last reading; a window names ids only.
    const componentNames = new Map<string, string>();
    for (const providerId of new Set(rows.map((row) => row.providerId))) {
      const { last } = await runtime.store.getState(providerId);
      for (const component of last?.components ?? []) componentNames.set(`${providerId}/${component.id}`, component.name);
    }
    const names = new Map(runtime.listAllServices().map((service) => [service.id, service.name]));

    res.setHeader("content-type", "text/calendar; charset=utf-8");
    res.send(
      maintenancesIcs({
        rows,
        nameFor: (providerId) => names.get(providerId) ?? providerId,
        componentNameFor: (providerId, componentId) => componentNames.get(`${providerId}/${componentId}`),
        origin: `${req.protocol}://${req.host}`,
        generatedAt: new Date(),
      }),
    );
  });

  return router;
}
