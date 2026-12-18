import { createHash } from "node:crypto";
import { z } from "zod";
import type { Notifier } from "../core/notifier.interface.ts";
import type { NotificationPayload } from "../core/types.ts";
import { httpFailure, REQUEST_TIMEOUT_MS } from "./errors.ts";
import { fitText, renderParts } from "./formatting.ts";
import { incidentKey, isResolution } from "./incidentKey.ts";

/** What the v1 Events API accepts. */
const TITLE_MAX_CHARS = 100;
const TEXT_MAX_CHARS = 4000;
const AGGREGATION_KEY_MAX_CHARS = 100;

const settingsSchema = z.object({
  /** An API key (not an application key): events need nothing more. */
  apiKey: z.string().min(1, "apiKey is required for the datadog channel"),
  /**
   * The account's site — `datadoghq.com` (US1), `datadoghq.eu`,
   * `us3.datadoghq.com`, `us5.datadoghq.com`, `ap1.datadoghq.com`,
   * `ddog-gov.com`. Empty means US1. A bare host name, so the key can only
   * ever be sent to `api.<site>`.
   */
  site: z
    .string()
    .optional()
    .default("")
    .refine((value) => value === "" || /^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/.test(value), {
      message: "site must be a Datadog site such as datadoghq.eu for the datadog channel",
    }),
});

/**
 * Datadog events — roadmap 7.2.
 *
 * Writes on a graph rather than to a person: the event stream shows up as an
 * overlay on any timeseries. Every change of one incident shares an
 * `aggregation_key`, so its opening, updates and resolution group into one
 * event in Datadog; the resolution is a `success` event, which is what closes
 * the group's colour.
 */
export function createDatadogNotifier(settings: Record<string, string>): Notifier {
  const { apiKey, site } = settingsSchema.parse(settings);
  const endpoint = `https://api.${site === "" ? "datadoghq.com" : site}/api/v1/events`;

  return {
    id: "datadog",

    async send(payload: NotificationPayload): Promise<void> {
      const { heading, detail, url } = renderParts(payload);
      const { change } = payload;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "dd-api-key": apiKey },
        body: JSON.stringify({
          title: fitText(heading, TITLE_MAX_CHARS),
          text: fitText([...(detail === "" ? [] : [detail]), url].join("\n"), TEXT_MAX_CHARS),
          aggregation_key: aggregationKey(incidentKey(change)),
          alert_type: alertType(payload),
          date_happened: Math.floor(Date.parse(change.at) / 1000),
          source_type_name: "isitdown",
          tags: ["source:isitdown", `provider:${change.providerId}`, `status:${change.currentStatus}`, `kind:${change.kind}`],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.ok) return;
      const body = (await response.json().catch(() => ({}))) as { errors?: string[] };
      throw httpFailure("datadog", "failed", response.status, (body.errors ?? []).filter(Boolean).join("; "));
    },
  };
}

/**
 * The shared key, as is when it fits; past Datadog's cap a hash of it, since a
 * cut key could make two incidents of one provider share a group.
 */
function aggregationKey(key: string): string {
  if (key.length <= AGGREGATION_KEY_MAX_CHARS) return key;
  return `isitdown/${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

/** Datadog's four colours, read off the same severity every channel uses. */
function alertType(payload: NotificationPayload): "error" | "warning" | "info" | "success" {
  const { change } = payload;
  // A digest stands in for several changes; see pagerduty.notifier.ts.
  if (payload.digest === undefined && isResolution(change)) return "success";
  if (change.currentStatus === "major_outage") return "error";
  if (change.currentStatus === "partial_outage" || change.currentStatus === "degraded") return "warning";
  return "info";
}
