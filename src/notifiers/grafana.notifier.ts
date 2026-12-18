import { z } from "zod";
import type { Notifier } from "../core/notifier.interface.ts";
import type { NotificationPayload } from "../core/types.ts";
import { httpFailure, REQUEST_TIMEOUT_MS } from "./errors.ts";
import { renderParts } from "./formatting.ts";
import { isResolution } from "./incidentKey.ts";
import { httpUrlSetting } from "./settings.ts";

const settingsSchema = z.object({
  /** The Grafana server: `https://grafana.example.com`. */
  url: httpUrlSetting("url", "grafana"),
  /** A service account token with the Annotations writer permission. */
  token: z.string().min(1, "token is required for the grafana channel"),
  /**
   * A dashboard's uid, to pin the annotations to that one dashboard. Empty
   * means an organization annotation, which any dashboard can show through an
   * annotation query on the `isitdown` tag.
   */
  dashboardUid: z.string().optional().default(""),
});

/**
 * Grafana annotations — roadmap 7.2.
 *
 * Writes on a graph rather than to a person: a vendor's outage lands above the
 * operator's own error-rate panel. An incident opens a point annotation and
 * hands its id back as the message reference, so the incident's updates
 * rewrite that annotation's text, and its resolution sets `timeEnd` — which
 * turns the point into a region spanning the outage. Every other change is a
 * point annotation of its own.
 *
 * Tagged `isitdown`, `provider:<id>`, `status:<status>` and `kind:<kind>`, so
 * a dashboard can filter on any of them.
 */
export function createGrafanaNotifier(settings: Record<string, string>): Notifier {
  const { url, token, dashboardUid } = settingsSchema.parse(settings);
  const root = `${url.replace(/\/+$/, "")}/api/annotations`;
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };

  /** Whatever went wrong, in Grafana's own words and never with the token. */
  async function fail(response: Response, verb: string): Promise<never> {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw httpFailure("grafana", verb, response.status, body.message);
  }

  return {
    id: "grafana",

    async send(payload: NotificationPayload): Promise<string | void> {
      const { change } = payload;
      const at = Date.parse(change.at);
      // A resolution with no annotation to close — the opening was missed, or
      // its edit was refused — still draws the outage when the provider said
      // when it began, rather than a lone point at its end.
      const started = Date.parse(change.incident?.createdAt ?? "");
      const region = payload.digest === undefined && isResolution(change) && started < at;
      const response = await fetch(root, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...(dashboardUid === "" ? {} : { dashboardUID: dashboardUid }),
          time: region ? started : at,
          ...(region ? { timeEnd: at } : {}),
          tags: tagsOf(payload),
          text: textOf(payload),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) await fail(response, "failed");

      // No id is not a failure — the annotation exists — it only leaves nothing to edit.
      const body = (await response.json().catch(() => ({}))) as { id?: number | string };
      return body.id === undefined || body.id === "" ? undefined : String(body.id);
    },

    async update(payload: NotificationPayload, ref: string): Promise<void> {
      const { change } = payload;
      const response = await fetch(`${root}/${encodeURIComponent(ref)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          ...(isResolution(change) ? { timeEnd: Date.parse(change.at) } : {}),
          tags: tagsOf(payload),
          text: textOf(payload),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) await fail(response, "edit failed");
    },
  };
}

function tagsOf(payload: NotificationPayload): string[] {
  const { change } = payload;
  return ["isitdown", `provider:${change.providerId}`, `status:${change.currentStatus}`, `kind:${change.kind}`];
}

/** The heading, the detail under it, the status page last; Grafana shows it in the hover card. */
function textOf(payload: NotificationPayload): string {
  const { heading, detail, url } = renderParts(payload);
  return [heading, ...(detail === "" ? [] : [detail]), url].join("\n");
}
