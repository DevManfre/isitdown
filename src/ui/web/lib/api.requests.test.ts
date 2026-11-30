import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "./api.ts";

interface Seen {
  path: string;
  method: string;
  body: string | undefined;
  type: string | undefined;
}

/** Answers every request with an empty 200 and records what was asked. */
function recordRequests(): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      seen.push({
        path: String(path),
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : String(init.body),
        type: (init?.headers as Record<string, string> | undefined)?.["content-type"],
      });
      return { ok: true, status: 200, text: async () => "" };
    }),
  );
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

const rows: [string, () => Promise<unknown>, string, string, unknown?][] = [
  ["addAnnotation", () => api.addAnnotation({ at: "2026-01-01T00:00:00Z", label: "deploy", colour: "red" }), "POST", "/annotations", { at: "2026-01-01T00:00:00Z", label: "deploy", colour: "red" }],
  ["deleteAnnotation", () => api.deleteAnnotation(4), "DELETE", "/annotations/4"],
  ["getMessagePreview", () => api.getMessagePreview("a b"), "GET", "/notifications/preview?kind=a%20b"],
  ["getLatency", () => api.getLatency("github", "24h" as never), "GET", "/history/latency?provider=github&range=24h"],
  ["search", () => api.search("a&b"), "GET", "/search?q=a%26b"],
  ["addService", () => api.addService({ id: "x" }), "POST", "/config/services", { id: "x" }],
  ["previewComponents", () => api.previewComponents({ u: 1 }), "POST", "/config/services/preview-components", { u: 1 }],
  ["getSnapshots", () => api.getSnapshots(), "GET", "/config/snapshots"],
  ["saveSnapshot", () => api.saveSnapshot("before"), "POST", "/config/snapshots", { name: "before" }],
  ["previewSnapshot", () => api.previewSnapshot(3), "GET", "/config/snapshots/3/preview"],
  ["restoreSnapshot", () => api.restoreSnapshot(3), "POST", "/config/snapshots/3/restore"],
  ["deleteSnapshot", () => api.deleteSnapshot(3), "DELETE", "/config/snapshots/3"],
  ["saveAiCredential", () => api.saveAiCredential("key", "s3"), "PUT", "/config/ai/key", { value: "s3" }],
  ["patchAiSettings", () => api.patchAiSettings({ model: "m" }), "PATCH", "/config/ai", { model: "m" }],
  ["getAiModels", () => api.getAiModels(), "GET", "/config/ai/models"],
  ["clearAiCredential", () => api.clearAiCredential("cli-token"), "DELETE", "/config/ai/cli-token"],
  ["summarizeIncident", () => api.summarizeIncident("git hub", "i/1", "en"), "POST", "/incidents/git%20hub/i%2F1/summary", { locale: "en" }],
  ["addOperatorSeries", () => api.addOperatorSeries({ name: "q" } as never), "POST", "/config/series", { name: "q" }],
  ["deleteOperatorSeries", () => api.deleteOperatorSeries(2), "DELETE", "/config/series/2"],
  ["getApiTokens", () => api.getApiTokens(), "GET", "/config/tokens"],
  ["createApiToken", () => api.createApiToken({ name: "ci", scopes: [] }), "POST", "/config/tokens", { name: "ci", scopes: [] }],
  ["revokeApiToken", () => api.revokeApiToken(9), "DELETE", "/config/tokens/9"],
  ["getSeriesReading", () => api.getSeriesReading(1, "a", "b"), "GET", "/series/1?from=a&to=b"],
  ["createDashboard without a layout", () => api.createDashboard("Ops"), "POST", "/dashboards", { name: "Ops" }],
  ["createDashboard with a layout", () => api.createDashboard("Ops", { version: 1, widgets: [] } as never), "POST", "/dashboards", { name: "Ops", layout: { version: 1, widgets: [] } }],
  ["pollNow", () => api.pollNow(), "POST", "/poll"],
  ["getHistory by days", () => api.getHistory({ days: 30 }), "GET", "/history?days=30"],
  ["getHistory by range", () => api.getHistory({ days: 3, range: { from: "2026-01-01", to: "2026-01-03" } }), "GET", "/history?from=2026-01-01&to=2026-01-03"],
  ["getHistory of one provider", () => api.getHistory({ days: 30 }, "a b"), "GET", "/history?days=30&provider=a%20b"],
  ["getProviderCalendar", () => api.getProviderCalendar("a b"), "GET", "/history/calendar?provider=a%20b"],
  ["getCoincidence", () => api.getCoincidence(30), "GET", "/coincidence?days=30"],
  ["getReliability", () => api.getReliability(30), "GET", "/reliability?days=30"],
  ["getIncidentWords", () => api.getIncidentWords(30), "GET", "/reliability/words?days=30"],
  ["getSla", () => api.getSla(), "GET", "/sla"],
  ["getProviderPush", () => api.getProviderPush(), "GET", "/config/provider-push"],
  ["getTrust", () => api.getTrust(7), "GET", "/trust?days=7"],
  ["getComponentHistory", () => api.getComponentHistory("a b", 7), "GET", "/history/components?days=7&provider=a%20b"],
  ["getIncidentTimeline", () => api.getIncidentTimeline(7), "GET", "/incidents/timeline?days=7"],
  ["getIncident", () => api.getIncident("a b", "i/1"), "GET", "/incidents/a%20b/i%2F1"],
  ["addIncidentNote", () => api.addIncidentNote("g", "i", "hello"), "POST", "/incidents/g/i/notes", { body: "hello" }],
  ["follow an incident", () => api.setIncidentFollowed("g", "i", true), "PUT", "/incidents/g/i/follow"],
  ["unfollow an incident", () => api.setIncidentFollowed("g", "i", false), "DELETE", "/incidents/g/i/follow"],
  ["deleteIncidentNote", () => api.deleteIncidentNote("g", "i", 5), "DELETE", "/incidents/g/i/notes/5"],
  ["getNotifications with its default", () => api.getNotifications(), "GET", "/notifications?limit=20"],
  ["getConfig", () => api.getConfig(), "GET", "/config"],
  ["previewConfigImport", () => api.previewConfigImport("1"), "POST", "/config/import/preview", 1],
  ["getConfigHistory", () => api.getConfigHistory(), "GET", "/config/history?limit=200"],
  ["revertHistoryEntry", () => api.revertHistoryEntry(8), "POST", "/config/history/8/revert"],
  ["getCatalog", () => api.getCatalog(), "GET", "/config/catalog"],
  ["getCatalogProposals", () => api.getCatalogProposals(), "GET", "/config/catalog/proposals"],
  ["dismissCatalogProposal", () => api.dismissCatalogProposal("a b"), "POST", "/config/catalog/proposals/a%20b/dismiss"],
  ["detectAdapter", () => api.detectAdapter("https://x.test"), "POST", "/config/services/detect", { url: "https://x.test" }],
  ["patchService", () => api.patchService("a b", { name: "n" }), "PATCH", "/config/services/a%20b", { name: "n" }],
  ["bulkPatchServices", () => api.bulkPatchServices({ ids: ["a"], addTags: ["t"] }), "PATCH", "/config/services", { ids: ["a"], addTags: ["t"] }],
  ["getServiceImpact", () => api.getServiceImpact("a"), "GET", "/config/services/a/impact"],
  ["removeService", () => api.removeService("a"), "DELETE", "/config/services/a"],
  ["restoreService", () => api.restoreService("a"), "POST", "/config/services/a/restore"],
  ["purgeService", () => api.purgeService("a"), "DELETE", "/config/services/a/permanently"],
  ["testService", () => api.testService("a"), "POST", "/config/services/a/test"],
  ["patchSettings", () => api.patchSettings({ k: 1 }), "PATCH", "/config/settings", { k: 1 }],
  ["getStorage", () => api.getStorage(), "GET", "/config/storage"],
  ["getUsageReport", () => api.getUsageReport(), "GET", "/config/usage-report"],
  ["getInstallHealth", () => api.getInstallHealth(), "GET", "/config/health"],
  ["runStorageMaintenance", () => api.runStorageMaintenance(), "POST", "/config/storage/maintenance"],
  ["getBackupSchedule", () => api.getBackupSchedule(), "GET", "/config/backup/schedule"],
  ["putBackupSchedule", () => api.putBackupSchedule({ keep: 3 }), "PUT", "/config/backup/schedule", { keep: 3 }],
  ["runBackupNow", () => api.runBackupNow(), "POST", "/config/backup/run"],
  ["getAdapterDebug", () => api.getAdapterDebug(), "GET", "/debug/adapters"],
  ["getNotificationReplay", () => api.getNotificationReplay(7), "GET", "/notifications/7/replay"],
  ["getProviderExplanation", () => api.getProviderExplanation("a b"), "GET", "/debug/adapters/a%20b/explain"],
  ["probeAdapter", () => api.probeAdapter("a"), "POST", "/debug/adapters/a/probe"],
  ["previewRead", () => api.previewRead({ u: 1 }), "POST", "/config/services/preview-read", { u: 1 }],
  ["putRouting", () => api.putRouting([]), "PUT", "/config/routing", { rules: [] }],
  ["putRecipients", () => api.putRecipients([]), "PUT", "/config/recipients", { recipients: [] }],
  ["patchChannel", () => api.patchChannel("tg", { enabled: true }), "PATCH", "/config/channels/tg", { enabled: true }],
  ["saveChannelSecrets", () => api.saveChannelSecrets("tg", { token: "s" }), "PUT", "/config/channels/tg/secrets", { fields: { token: "s" } }],
  ["clearChannelSecret", () => api.clearChannelSecret("tg", "to ken"), "DELETE", "/config/channels/tg/secrets/to%20ken"],
  ["testChannel", () => api.testChannel("tg"), "POST", "/config/channels/tg/test"],
  ["getMap", () => api.getMap(), "GET", "/map"],
  ["getHeartbeats", () => api.getHeartbeats(), "GET", "/config/heartbeats"],
  ["getDashboard", () => api.getDashboard("d 1"), "GET", "/dashboards/d%201"],
  ["resetDashboard", () => api.resetDashboard("d"), "DELETE", "/dashboards/d/layout"],
  ["listDashboards", () => api.listDashboards(), "GET", "/dashboards"],
  ["patchDashboard", () => api.patchDashboard("d", { name: "n" }), "PATCH", "/dashboards/d", { name: "n" }],
  ["deleteDashboard", () => api.deleteDashboard("d"), "DELETE", "/dashboards/d"],
  ["restoreDashboard", () => api.restoreDashboard({ id: "d" } as never), "POST", "/dashboards/restore", { id: "d" }],
  ["importDashboard", () => api.importDashboard({ f: 1 }), "POST", "/dashboards/import", { f: 1 }],
  ["patchPreferences", () => api.patchPreferences({ density: "compact" }), "PATCH", "/api/preferences", { density: "compact" }],
  ["addPushDevice", () => api.addPushDevice({ endpoint: "e" } as never), "POST", "/config/push/subscriptions", { endpoint: "e" }],
  ["getPreferences", () => api.getPreferences(), "GET", "/api/preferences"],
  ["getPushKey", () => api.getPushKey(), "GET", "/config/push"],
  ["getPushDevices", () => api.getPushDevices(), "GET", "/config/push/subscriptions"],
  ["removePushDevice", () => api.removePushDevice("a b"), "DELETE", "/config/push/subscriptions/a%20b"],
  ["getAiSettings", () => api.getAiSettings(), "GET", "/config/ai"],
  ["getOperatorSeries", () => api.getOperatorSeries(), "GET", "/config/series"],
];

describe("api request shapes", () => {
  it.each(rows)("%s asks the right method and path", async (_name, call, method, path, body) => {
    const seen = recordRequests();
    await call();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe(method);
    expect(seen[0]?.path).toBe(path);
    expect(seen[0]?.body === undefined ? undefined : JSON.parse(seen[0].body)).toEqual(body);
  });

  it("scopes annotations to a provider, and to a range when there is one", async () => {
    const seen = recordRequests();
    await api.getAnnotations({ days: 30 }, "git hub");
    await api.getAnnotations({ days: 30, range: { from: "2026-01-01", to: "2026-01-09" } });
    expect(seen.map((entry) => entry.path)).toEqual([
      "/annotations?days=30&provider=git%20hub",
      "/annotations?from=2026-01-01&to=2026-01-09",
    ]);
  });

  it("leaves unset query fields out of the incident, maintenance and delivery-log addresses", async () => {
    const seen = recordRequests();
    await api.getIncidents({ provider: "github", page: undefined });
    await api.getIncidents();
    await api.getMaintenances({ provider: "github", days: undefined });
    await api.getMaintenances();
    await api.getDeliveryLog();
    await api.getDeliveryLog({ state: "all", channel: "", page: 2, pageSize: 10 });
    await api.getDeliveryLog({ state: "failed", channel: "slack" });
    expect(seen.map((entry) => entry.path)).toEqual([
      "/incidents?provider=github",
      "/incidents",
      "/maintenances?provider=github",
      "/maintenances",
      "/notifications/log",
      "/notifications/log?page=2&pageSize=10",
      "/notifications/log?state=failed&channel=slack",
    ]);
  });

  it("links a dashboard's export by its escaped id, without fetching it", () => {
    const seen = recordRequests();
    expect(api.dashboardExportHref("a b")).toBe("/dashboards/a%20b/export");
    expect(seen).toHaveLength(0);
  });

  it("sends a config import as text, in the type it names", async () => {
    const seen = recordRequests();
    await api.importConfig("services: []");
    expect(seen[0]).toMatchObject({ method: "POST", path: "/config/import", body: "services: []", type: "text/yaml" });
  });
});

describe("restoreBackup", () => {
  const file = (): File => new File([new Uint8Array([1, 2, 3])], "isitdown.db");

  it("uploads the file's own bytes and returns the report", async () => {
    const calls: { path: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        calls.push({ path, init });
        return { ok: true, status: 200, json: async () => ({ restored: true }) };
      }),
    );
    await expect(api.restoreBackup(file())).resolves.toEqual({ restored: true });
    expect(calls[0]?.path).toBe("/config/restore");
    expect(calls[0]?.init?.method).toBe("POST");
  });

  it("says what the server said when it refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "not one of ours" } }) })),
    );
    await expect(api.restoreBackup(file())).rejects.toThrow("not one of ours");
  });

  it("falls back to the status when the refusal has no readable body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 413,
        json: async () => {
          throw new Error("no body");
        },
      })),
    );
    await expect(api.restoreBackup(file())).rejects.toThrow("HTTP 413");
  });
});
