import type {
  ApiScope,
  ApiTokenList,
  CreatedApiToken,
  OperatorSeries,
  NewOperatorSeries,
  SeriesReading,
  AiSettingsResponse,
  AiModelList,
  IncidentSummary,
  AdapterDebugResponse,
  Annotation,
  AdapterDetection,
  AdapterProbeResult,
  ProviderExplanation,
  NotificationReplay,
  CatalogProposal,
  CatalogProvider,
  ComponentHistoryResponse,
  ComponentPreview,
  ConfigDiff,
  ConfigImportReport,
  ConfigSnapshot,
  HistoryEntry,
  DbRestoreReport,
  IncidentNote,
  BackupSchedule,
  DbMaintenanceReport,
  DeliveryLogResponse,
  DeliveryState,
  DescribedChannel,
  IncidentDetail,
  IncidentsResponse,
  SearchResponse,
  LatencyRange,
  TimelineResponse,
  LatencyResponse,
  IncidentState,
  MaintenancesResponse,
  MapResponse,
  OverallStatus,
  Preferences,
  MessagePreview,
  FireDrill,
  FireDrillState,
  ProviderCalendar,
  CoincidenceReport,
  DashboardResponse,
  DashboardSummary,
  RemovedDashboard,
  HeartbeatsResponse,
  Recipient,
  ReliabilityReport,
  IncidentWords,
  SlaResponse,
  ProviderPushConfig,
  TrustResponse,
  ProviderHistory,
  HistorySummary,
  RoutingResponse,
  RoutingRule,
  RuntimeConfigResponse,
  SentRecord,
  ServiceImpact,
  StatusResponse,
  StorageReport,
  UsageReport,
  BundledReleaseNotes,
  UpdateNotes,
  InstallHealth,
} from "./types.ts";
import type { PushSubscriptionBody } from "./push.ts";
import type { DashboardLayout } from "../../dashboardLayout.ts";

/**
 * One thin wrapper per endpoint. Every failure surfaces the server's own
 * `error.message`, so a view can render what actually went wrong instead of
 * "request failed".
 *
 * Paths are absolute (`/status`, not `./status`): the React app serves nested
 * routes like `/incidents/github/xyz`, where a relative `./status` would
 * resolve against the wrong base.
 */
async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  contentType?: string,
): Promise<T> {
  return (await exchange<T>(method, path, body, contentType)).payload;
}

/** `request`, keeping the response's headers beside its body. */
async function exchange<T>(
  method: string,
  path: string,
  body?: unknown,
  contentType?: string,
): Promise<{ payload: T; headers: Headers | undefined }> {
  const response = await fetch(path, {
    method,
    ...(body === undefined
      ? {}
      : contentType === undefined
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : // The config import sends the file's own bytes (roadmap 4.3), so the
          // body is text and the type says which text it is.
          { headers: { "content-type": contentType }, body: String(body) }),
  });
  const text = await response.text();
  // A non-JSON body (an empty string, an upstream proxy's HTML error page, a
  // body-size-limit rejection) must not escape as a raw SyntaxError: that
  // would break the promise above. Treat it the same as an empty body —
  // nothing usable to read the server's own message from.
  let payload: unknown;
  if (text !== "") {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = undefined;
    }
  }
  if (!response.ok) {
    const message = (payload as { error?: { message?: string } })?.error
      ?.message;
    throw new ApiError(message ?? `HTTP ${response.status}`, response.status, payload);
  }
  return { payload: payload as T, headers: response.headers };
}

/**
 * A failed request, keeping what the server answered beside its message — for
 * the one caller that reads a failure body rather than only showing it (a
 * dashboard save's 409 carries the copy that won).
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: unknown,
  ) {
    super(message);
  }
}

/**
 * Roadmap 8.3: `/status` answers a repeat with a 304, and the browser then
 * hands back the body it cached — `serverNow` as old as that body. The
 * header is refreshed by the 304 itself, so it is the clock to measure skew
 * against.
 */
export const getStatus = async (): Promise<StatusResponse> => {
  const { payload, headers } = await exchange<StatusResponse>("GET", "/status");
  // `?.`: the dashboard's tests stand in for `fetch` with bare objects that
  // carry no headers at all.
  const clock = headers?.get("x-server-now") ?? null;
  return clock === null || payload === undefined ? payload : { ...payload, serverNow: clock };
};
export const pollNow = () =>
  request<{
    providers: number;
    failed: number;
    changes: number;
    startedAt: string;
    finishedAt: string;
  }>("POST", "/poll");

/**
 * The window a history request asks for: one of the fixed spans, or an
 * arbitrary range (roadmap 5.5). `days` is the span either way, so everything
 * that labels a window — "last 30 days", the download names — reads one field.
 */
export interface HistoryWindow {
  days: number;
  range?: { from: string; to: string } | undefined;
}

/**
 * Returns `HistorySummary` when `provider` is omitted, `ProviderHistory`
 * otherwise. There is no literal tag to switch on; a caller discriminates by
 * shape instead — `providerId` is unique to `ProviderHistory`, `months` and
 * `providers` unique to `HistorySummary`.
 */
export const getHistory = (
  window: HistoryWindow,
  provider?: string,
): Promise<HistorySummary | ProviderHistory> => {
  // A range and a fixed window are the same question asked two ways, so they
  // are one call: `from`/`to` when the operator picked dates, `days` otherwise.
  const span =
    window.range === undefined
      ? `days=${window.days}`
      : `from=${window.range.from}&to=${window.range.to}`;
  return provider === undefined
    ? request<HistorySummary>("GET", `/history?${span}`)
    : request<ProviderHistory>(
        "GET",
        `/history?${span}&provider=${encodeURIComponent(provider)}`,
      );
};

/**
 * The operator's own markers over the same window — roadmap 12.1.
 *
 * A second request rather than a field on the history payload: markers change
 * when somebody writes one, history changes when the poller runs, and folding
 * them together would make every added marker re-fetch ninety days of buckets.
 */
export const getAnnotations = (window: HistoryWindow, provider?: string) => {
  const span =
    window.range === undefined
      ? `days=${window.days}`
      : `from=${window.range.from}&to=${window.range.to}`;
  const scope =
    provider === undefined ? "" : `&provider=${encodeURIComponent(provider)}`;
  return request<{ annotations: Annotation[] }>(
    "GET",
    `/annotations?${span}${scope}`,
  );
};

export const addAnnotation = (input: {
  at: string;
  label: string;
  colour: string;
  providerId?: string | undefined;
}) => request<Annotation>("POST", "/annotations", input);

export const deleteAnnotation = (id: number) =>
  request<void>("DELETE", `/annotations/${id}`);

/** A year of day cells for one provider — roadmap 5.20. The window is the server's. */
export const getProviderCalendar = (provider: string) =>
  request<ProviderCalendar>(
    "GET",
    `/history/calendar?provider=${encodeURIComponent(provider)}`,
  );

/** What every configured channel would say — roadmap 14.1. Sends nothing. */
export const getMessagePreview = (kind: string) =>
  request<MessagePreview>(
    "GET",
    `/notifications/preview?kind=${encodeURIComponent(kind)}`,
  );

/** The running fire drill, or else the last one — roadmap 15.10. */
export const getFireDrill = () => request<FireDrillState>("GET", "/drills/current");

/** Starts a fire drill: real, marked messages go out now. */
export const startFireDrill = (providerId: string, minutes: number) =>
  request<{ drill: FireDrill }>("POST", "/drills", { providerId, minutes });

/** Ends a running drill now, sending its all-clear. */
export const endFireDrill = (id: number) => request<{ drill: FireDrill }>("POST", `/drills/${id}/end`);

/** Per-provider MTTR and MTBF, and incidents by weekday and hour — roadmap 12.2, 12.3. */
export const getCoincidence = (days: number) =>
  request<CoincidenceReport>("GET", `/coincidence?days=${days}`);
export const getReliability = (days: number) =>
  request<ReliabilityReport>("GET", `/reliability?days=${days}`);

export const getIncidentWords = (days: number) =>
  request<IncidentWords>("GET", `/reliability/words?days=${days}`);

/** Monthly targets and what the month has spent of them — roadmap 4.13. */
export const getSla = () => request<SlaResponse>("GET", "/sla");

/** Status-page accuracy per cross-checked pair — roadmap 8.1. */
export const getProviderPush = () => request<ProviderPushConfig>("GET", "/config/provider-push");

export const getTrust = (days: number) =>
  request<TrustResponse>("GET", `/trust?days=${days}`);

export const getLatency = (provider: string, range: LatencyRange) =>
  request<LatencyResponse>(
    "GET",
    `/history/latency?provider=${encodeURIComponent(provider)}&range=${range}`,
  );

export const getComponentHistory = (provider: string, days: number) =>
  request<ComponentHistoryResponse>(
    "GET",
    `/history/components?days=${days}&provider=${encodeURIComponent(provider)}`,
  );

export interface IncidentListQuery {
  provider?: string | undefined;
  state?: IncidentState | undefined;
  /** Free text over incident names; the server searches, not the browser. */
  q?: string | undefined;
  /** Only incidents that started within this many days. Absent = every one. */
  days?: number | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

/**
 * An object rather than four positional arguments: the server defaults every
 * one of them, so a call site that only moves the page must not have to restate
 * the rest in the right order.
 */
export const getIncidents = (query: IncidentListQuery = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return request<IncidentsResponse>(
    "GET",
    `/incidents${search === "" ? "" : `?${search}`}`,
  );
};

/** The palette's text search (roadmap 4.15): the server matches, not the browser. */
export const search = (q: string) =>
  request<SearchResponse>("GET", `/search?q=${encodeURIComponent(q)}`);

export const getIncidentTimeline = (days: number) =>
  request<TimelineResponse>("GET", `/incidents/timeline?days=${days}`);

export const getIncident = (providerId: string, incidentId: string) =>
  request<IncidentDetail>(
    "GET",
    `/incidents/${encodeURIComponent(providerId)}/${encodeURIComponent(incidentId)}`,
  );

/**
 * An operator's note on one incident (roadmap 5.3) — the one thing about an
 * incident nothing here can observe.
 */
export const addIncidentNote = (
  providerId: string,
  incidentId: string,
  body: string,
) =>
  request<IncidentNote>(
    "POST",
    `/incidents/${encodeURIComponent(providerId)}/${encodeURIComponent(incidentId)}/notes`,
    { body },
  );

/** Follow an open incident, or stop — roadmap 3.6. */
export const setIncidentFollowed = (providerId: string, incidentId: string, followed: boolean) =>
  request<{ followed: boolean }>(
    followed ? "PUT" : "DELETE",
    `/incidents/${encodeURIComponent(providerId)}/${encodeURIComponent(incidentId)}/follow`,
  );
export const deleteIncidentNote = (
  providerId: string,
  incidentId: string,
  id: number,
) =>
  request<void>(
    "DELETE",
    `/incidents/${encodeURIComponent(providerId)}/${encodeURIComponent(incidentId)}/notes/${id}`,
  );

export interface MaintenanceListQuery {
  provider?: string | undefined;
  days?: number | undefined;
  limit?: number | undefined;
  includeUpcoming?: boolean | undefined;
}

export const getMaintenances = (query: MaintenanceListQuery = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return request<MaintenancesResponse>(
    "GET",
    `/maintenances${search === "" ? "" : `?${search}`}`,
  );
};

export const getNotifications = (limit = 20) =>
  request<{ notifications: SentRecord[] }>(
    "GET",
    `/notifications?limit=${limit}`,
  );

export interface DeliveryLogQuery {
  state?: DeliveryState | undefined;
  channel?: string | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export const getDeliveryLog = (query: DeliveryLogQuery = {}) => {
  const params = new URLSearchParams();
  if (query.state !== undefined && query.state !== "all")
    params.set("state", query.state);
  if (query.channel !== undefined && query.channel !== "")
    params.set("channel", query.channel);
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined)
    params.set("pageSize", String(query.pageSize));
  const search = params.toString();
  return request<DeliveryLogResponse>(
    "GET",
    `/notifications/log${search === "" ? "" : `?${search}`}`,
  );
};

export const getConfig = () => request<RuntimeConfigResponse>("GET", "/config");
export const addService = (service: unknown) =>
  request<unknown>("POST", "/config/services", service);
export const previewComponents = (body: unknown) =>
  request<{ supported: boolean; components: ComponentPreview[] }>(
    "POST",
    "/config/services/preview-components",
    body,
  );
/**
 * Reads a `config.yml` back into the dashboard (roadmap 4.3). Sent as text
 * rather than wrapped in JSON: what the operator picked is the file itself.
 */
export const importConfig = (yaml: string) =>
  request<ConfigImportReport>("POST", "/config/import", yaml, "text/yaml");
/** What importing the file would change, without importing it (roadmap 5.9). */
export const previewConfigImport = (yaml: string) =>
  request<ConfigDiff>("POST", "/config/import/preview", yaml, "text/yaml");
/** Reads the followed `config.yml` again now (roadmap 7.14). */
export const reconcileConfig = () => request<{ changes: number }>("POST", "/config/reconcile");
/** Named configuration snapshots (roadmap 5.8). */
export const getSnapshots = () =>
  request<{ snapshots: ConfigSnapshot[] }>("GET", "/config/snapshots");
export const saveSnapshot = (name: string) =>
  request<ConfigSnapshot>("POST", "/config/snapshots", { name });
export const previewSnapshot = (id: number) =>
  request<ConfigDiff>("GET", `/config/snapshots/${id}/preview`);
export const restoreSnapshot = (id: number) =>
  request<{ report: ConfigImportReport; safety: ConfigSnapshot }>(
    "POST",
    `/config/snapshots/${id}/restore`,
  );
export const deleteSnapshot = (id: number) =>
  request<undefined>("DELETE", `/config/snapshots/${id}`);
/** The configuration history and its one-value restore (roadmap 5.7). */
export const getConfigHistory = () =>
  request<{ entries: HistoryEntry[] }>("GET", "/config/history?limit=200");
export const revertHistoryEntry = (id: number) =>
  request<{ reverted: HistoryEntry }>("POST", `/config/history/${id}/revert`);
/**
 * Puts a whole database back (roadmap 4.4). The file's own bytes, as
 * `application/octet-stream` — the validation that matters is the server's, and
 * the browser has no business deciding whether a `.db` is one of ours.
 */
export const restoreBackup = async (file: File): Promise<DbRestoreReport> => {
  const response = await fetch("/config/restore", {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: await file.arrayBuffer(),
  });
  const payload = (await response.json().catch(() => undefined)) as
    { error?: { message?: string } } | DbRestoreReport | undefined;
  if (!response.ok) {
    throw new Error(
      (payload as { error?: { message?: string } })?.error?.message ??
        `HTTP ${response.status}`,
    );
  }
  return payload as DbRestoreReport;
};

/** The bundled provider menu, with the ids already watched marked (roadmap 5.11). */
export const getCatalog = () =>
  request<{ providers: CatalogProvider[] }>("GET", "/config/catalog");

/** Configured providers whose catalog entry moved (roadmap 2.2). */
export const getCatalogProposals = () =>
  request<{ proposals: CatalogProposal[] }>("GET", "/config/catalog/proposals");

export const dismissCatalogProposal = (serviceId: string) =>
  request<undefined>("POST", `/config/catalog/proposals/${encodeURIComponent(serviceId)}/dismiss`);
/** Which adapter reads a pasted url, and the base url that adapter wants. */
export const detectAdapter = (url: string) =>
  request<AdapterDetection>("POST", "/config/services/detect", { url });
export const patchService = (id: string, patch: unknown) =>
  request<unknown>(
    "PATCH",
    `/config/services/${encodeURIComponent(id)}`,
    patch,
  );
/** Several providers at once, all or nothing (roadmap 5.5). */
export const bulkPatchServices = (body: {
  ids: string[];
  patch?: Record<string, unknown>;
  addTags?: string[];
  removeTags?: string[];
}) => request<unknown>("PATCH", "/config/services", body);
/** Read before the remove, so the confirmation can name what the cascade takes. */
export const getServiceImpact = (id: string) =>
  request<ServiceImpact>(
    "GET",
    `/config/services/${encodeURIComponent(id)}/impact`,
  );
/** A soft delete: the provider leaves the dashboard, its history waits out the window. */
export const removeService = (id: string) =>
  request<{ removed: string; removedAt: string; restoreUntil: string }>(
    "DELETE",
    `/config/services/${encodeURIComponent(id)}`,
  );
/** Undo, for as long as the window lasts. */
export const restoreService = (id: string) =>
  request<unknown>(
    "POST",
    `/config/services/${encodeURIComponent(id)}/restore`,
  );
/** The destructive half, on its own path so nothing reaches it by accident. */
export const purgeService = (id: string) =>
  request<unknown>(
    "DELETE",
    `/config/services/${encodeURIComponent(id)}/permanently`,
  );
export const testService = (id: string) =>
  request<{ ok: boolean; overallStatus?: OverallStatus; error?: string }>(
    "POST",
    `/config/services/${encodeURIComponent(id)}/test`,
  );
export const patchSettings = (patch: unknown) =>
  request<unknown>("PATCH", "/config/settings", patch);
export const getStorage = () =>
  request<StorageReport>("GET", "/config/storage");
/** The opt-in "what I use" report — roadmap 16.3. Read only when the operator asks. */
export const getUsageReport = () =>
  request<UsageReport>("GET", "/config/usage-report");

/** Roadmap 10.15: "What's new", from the changelog shipped with the build. */
export const getReleaseNotes = () =>
  request<BundledReleaseNotes>("GET", "/config/release-notes");

/** Roadmap 10.15: the newer version's notes, from its GitHub release. */
export const getUpdateNotes = () =>
  request<UpdateNotes>("GET", "/config/update-check/notes");
/** Forgotten providers and the housekeeping checklist — roadmap 5.15, 5.16. */
export const getInstallHealth = () =>
  request<InstallHealth>("GET", "/config/health");
/** Integrity check then vacuum, on demand — roadmap 6.13. */
export const runStorageMaintenance = () =>
  request<DbMaintenanceReport>("POST", "/config/storage/maintenance");
/** Scheduled backups — roadmap 10.1. */
export const getBackupSchedule = () => request<BackupSchedule>("GET", "/config/backup/schedule");
export const putBackupSchedule = (patch: { cron?: string; keep?: number }) =>
  request<BackupSchedule>("PUT", "/config/backup/schedule", patch);
export const runBackupNow = () => request<BackupSchedule>("POST", "/config/backup/run");
/** The adapter debug panel's two halves — roadmap 5.18. */
export const getAdapterDebug = () =>
  request<AdapterDebugResponse>("GET", "/debug/adapters");
/** Why an alert was sent — roadmap 5.12. Replays saved readings; sends and records nothing. */
export const getNotificationReplay = (id: number) =>
  request<NotificationReplay>("GET", `/notifications/${id}/replay`);
/** Why a provider shows the status it shows — roadmap 5.11. Reads nothing new. */
export const getProviderExplanation = (id: string) =>
  request<ProviderExplanation>("GET", `/debug/adapters/${encodeURIComponent(id)}/explain`);
/** One read, right now. Records nothing and notifies nothing, like the connection test. */
export const probeAdapter = (id: string) =>
  request<AdapterProbeResult>(
    "POST",
    `/debug/adapters/${encodeURIComponent(id)}/probe`,
  );
/**
 * One read of a provider that is not saved yet, from the form's own values
 * (roadmap 5.10). Records nothing and notifies nothing.
 */
export const previewRead = (body: unknown) =>
  request<AdapterProbeResult>("POST", "/config/services/preview-read", body);
/** Every edit, add, delete and reorder saves the whole ordered list — see RoutingRules.tsx. */
export const putRouting = (rules: RoutingRule[]) =>
  request<RoutingResponse>("PUT", "/config/routing", { rules });
export const putRecipients = (recipients: Recipient[]) =>
  request<{ recipients: Recipient[] }>("PUT", "/config/recipients", { recipients });
export const patchChannel = (id: string, patch: unknown) =>
  request<unknown>(
    "PATCH",
    `/config/channels/${encodeURIComponent(id)}`,
    patch,
  );
/**
 * Write-only, like the route behind it: a credential goes out, and what comes
 * back is the channel's usual name-and-isSet shape, never the value.
 */
export const saveChannelSecrets = (
  id: string,
  fields: Record<string, string>,
) =>
  request<DescribedChannel>(
    "PUT",
    `/config/channels/${encodeURIComponent(id)}/secrets`,
    { fields },
  );
export const clearChannelSecret = (id: string, field: string) =>
  request<DescribedChannel>(
    "DELETE",
    `/config/channels/${encodeURIComponent(id)}/secrets/${encodeURIComponent(field)}`,
  );
export const testChannel = (id: string) =>
  request<{ ok: boolean; error?: string }>(
    "POST",
    `/config/channels/${encodeURIComponent(id)}/test`,
  );

export const getMap = () => request<MapResponse>("GET", "/map");

export const getHeartbeats = () => request<HeartbeatsResponse>("GET", "/config/heartbeats");

/** The composable Overview's layout — roadmap 4.1. */
export const getDashboard = (id: string) =>
  request<DashboardResponse>("GET", `/dashboards/${encodeURIComponent(id)}`);
export type DashboardSave =
  | { kind: "saved"; dashboard: DashboardResponse }
  | { kind: "conflict"; current: DashboardResponse };
/** A save based on a stale copy is an answer, not an error: the edit bar offers both sides. */
export async function putDashboard(id: string, layout: DashboardLayout, updatedAt: string): Promise<DashboardSave> {
  try {
    const dashboard = await request<DashboardResponse>("PUT", `/dashboards/${encodeURIComponent(id)}`, {
      layout,
      updatedAt,
    });
    return { kind: "saved", dashboard };
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return { kind: "conflict", current: (error.payload as { current: DashboardResponse }).current };
    }
    throw error;
  }
}
export const resetDashboard = (id: string) =>
  request<DashboardResponse>("DELETE", `/dashboards/${encodeURIComponent(id)}/layout`);

/** Named dashboards — roadmap 4.2. */
export const listDashboards = () => request<DashboardSummary[]>("GET", "/dashboards");
export const createDashboard = (name: string, layout?: DashboardLayout) =>
  request<DashboardResponse>("POST", "/dashboards", layout === undefined ? { name } : { name, layout });
export const patchDashboard = (id: string, change: { name?: string; home?: true }) =>
  request<DashboardResponse>("PATCH", `/dashboards/${encodeURIComponent(id)}`, change);
export const deleteDashboard = (id: string) =>
  request<RemovedDashboard>("DELETE", `/dashboards/${encodeURIComponent(id)}`);
export const restoreDashboard = (removed: RemovedDashboard) =>
  request<DashboardResponse>("POST", "/dashboards/restore", removed);
/** The file itself goes to the server as parsed JSON; the server says what is wrong with it. */
export const importDashboard = (file: unknown) => request<DashboardResponse>("POST", "/dashboards/import", file);
/** The export file's own content, for the clipboard (roadmap 14.11). */
export const getDashboardExport = (id: string) => request<unknown>("GET", dashboardExportHref(id));
/** A plain link, not a fetch: the response is an attachment and the browser saves it. */
export const dashboardExportHref = (id: string) => `/dashboards/${encodeURIComponent(id)}/export`;

export const getPreferences = () =>
  request<Preferences>("GET", "/api/preferences");
export const patchPreferences = (patch: Partial<Preferences>) =>
  request<Preferences>("PATCH", "/api/preferences", patch);

export const getPushKey = () =>
  request<{ publicKey: string }>("GET", "/config/push");
export const getPushDevices = () =>
  request<{ devices: { id: string; label: string; createdAt: string }[] }>(
    "GET",
    "/config/push/subscriptions",
  );
export const addPushDevice = (body: PushSubscriptionBody) =>
  request<unknown>("POST", "/config/push/subscriptions", body);
export const removePushDevice = (id: string) =>
  request<unknown>(
    "DELETE",
    `/config/push/subscriptions/${encodeURIComponent(id)}`,
  );

/** Settings → AI implementation — roadmap 6.10. The key goes out and never comes back. */
export const getAiSettings = () => request<AiSettingsResponse>("GET", "/config/ai");
export const patchAiSettings = (patch: Partial<Pick<AiSettingsResponse, "provider" | "model" | "baseUrl">>) =>
  request<AiSettingsResponse>("PATCH", "/config/ai", patch);
export const getAiModels = () => request<AiModelList>("GET", "/config/ai/models");
export type AiCredentialId = "key" | "cli-token";
export const saveAiCredential = (id: AiCredentialId, value: string) =>
  request<AiSettingsResponse>("PUT", `/config/ai/${id}`, { value });
export const clearAiCredential = (id: AiCredentialId) => request<AiSettingsResponse>("DELETE", `/config/ai/${id}`);
/** Written on request by the operator's chosen model, never stored. */
export const summarizeIncident = (providerId: string, incidentId: string, locale: string) =>
  request<IncidentSummary>(
    "POST",
    `/incidents/${encodeURIComponent(providerId)}/${encodeURIComponent(incidentId)}/summary`,
    { locale },
  );

/** The operator's own metrics — roadmap 6.11. */
export const getOperatorSeries = () => request<{ series: OperatorSeries[] }>("GET", "/config/series");
export const addOperatorSeries = (series: NewOperatorSeries) => request<OperatorSeries>("POST", "/config/series", series);
export const deleteOperatorSeries = (id: number) => request<undefined>("DELETE", `/config/series/${id}`);

/** API tokens — roadmap 9.11. The created token comes back once, in the create response. */
export const getApiTokens = () => request<ApiTokenList>("GET", "/config/tokens");
export const createApiToken = (body: { name: string; scopes: ApiScope[] }) =>
  request<CreatedApiToken>("POST", "/config/tokens", body);
export const revokeApiToken = (id: number) => request<undefined>("DELETE", `/config/tokens/${id}`);
export const getSeriesReading = (id: number, from: string, to: string) =>
  request<SeriesReading>("GET", `/series/${id}?${new URLSearchParams({ from, to }).toString()}`);

/** Roadmap 9.2: whether this dashboard asks for its passphrase, and whether this browser has given it. */
export interface SessionState {
  required: boolean;
  authenticated: boolean;
}
export const getSession = () => request<SessionState>("GET", "/auth/session");
export const login = (passphrase: string) => request<void>("POST", "/auth/login", { passphrase });
export const logout = () => request<void>("POST", "/auth/logout");

/** A 401 that means "show the passphrase screen", as opposed to a token refused. */
export function isPassphraseRequired(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  return (error.payload as { error?: { code?: unknown } } | undefined)?.error?.code === "passphrase_required";
}
