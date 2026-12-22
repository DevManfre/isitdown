import { Color, Icon, getPreferenceValues } from "@raycast/api";
import { z } from "zod";

/**
 * The slice of IsItDown's `GET /status` this extension reads. Unknown fields
 * are ignored (zod objects strip them by default) so the dashboard can grow
 * the payload without breaking the extension. No code is shared with the
 * server: this mirrors the documented JSON only.
 */
const overallStatusSchema = z.enum(["operational", "degraded", "partial_outage", "major_outage", "unknown"]);
export type OverallStatus = z.infer<typeof overallStatusSchema>;

const providerSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  overallStatus: overallStatusSchema,
  fetchedAt: z.string().nullable(),
});
export type Provider = z.infer<typeof providerSchema>;

const statusResponseSchema = z.object({
  providers: z.array(providerSchema),
  serverNow: z.string(),
  lastPollAt: z.string().nullable().optional(),
});
export type StatusResponse = z.infer<typeof statusResponseSchema>;

/** Worst first. `unknown` sits below a real fault and above operational, like the dashboard's headline. */
const SEVERITY: OverallStatus[] = ["major_outage", "partial_outage", "degraded", "unknown", "operational"];
export const severity = (status: OverallStatus): number => SEVERITY.indexOf(status);

export const LABEL: Record<OverallStatus, string> = {
  operational: "Operational",
  degraded: "Degraded",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  unknown: "No data yet",
};

/** Colour plus a distinct shape, and the words travel as accessory text/tooltip: never colour alone. */
export const ICON: Record<OverallStatus, { source: Icon; tintColor: Color }> = {
  operational: { source: Icon.CheckCircle, tintColor: Color.Green },
  degraded: { source: Icon.ExclamationMark, tintColor: Color.Yellow },
  partial_outage: { source: Icon.Warning, tintColor: Color.Orange },
  major_outage: { source: Icon.XMarkCircle, tintColor: Color.Red },
  unknown: { source: Icon.QuestionMarkCircle, tintColor: Color.SecondaryText },
};

export function worst(providers: Provider[]): OverallStatus {
  const live = providers.filter((p) => p.enabled);
  if (live.length === 0) return "unknown";
  return live.reduce<OverallStatus>(
    (acc, p) => (severity(p.overallStatus) < severity(acc) ? p.overallStatus : acc),
    "operational",
  );
}

export function baseUrl(): string {
  const { url } = getPreferenceValues<Preferences>();
  return (url.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

/** The dashboard routes by hash: `#/providers/<id>`. */
export const providerLink = (id: string): string => `${baseUrl()}/#/providers/${encodeURIComponent(id)}`;

export async function fetchStatus(): Promise<StatusResponse> {
  const { token } = getPreferenceValues<Preferences>();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token && token.trim() !== "") headers.Authorization = `Bearer ${token.trim()}`;
  let res: Response;
  try {
    res = await fetch(`${baseUrl()}/status`, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new Error(`Cannot reach ${baseUrl()}`);
  }
  if (res.status === 401 || res.status === 403) throw new Error("The instance rejected the API token");
  if (!res.ok) throw new Error(`The instance answered HTTP ${res.status}`);
  const parsed = statusResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new Error("Unexpected /status response: is this an IsItDown UI edition?");
  return parsed.data;
}
