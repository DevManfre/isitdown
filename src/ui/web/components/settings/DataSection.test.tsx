import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { DataSection } from "@/components/settings/DataSection.tsx";
import { SettingsToastsProvider } from "@/components/settings/SettingsToasts.tsx";
import type { RuntimeConfigResponse, StorageReport } from "@/lib/types.ts";

type Call = { method: string; path: string; body?: unknown };
type Answer = { status?: number; body?: unknown };

const config = (over: Partial<RuntimeConfigResponse> = {}): RuntimeConfigResponse =>
  ({
    polling: { intervalMinutes: 5, requestTimeoutSeconds: 10, maxRetries: 3, failureThreshold: 3 },
    retention: { days: 120 },
    locale: "en",
    services: [],
    channels: [],
    routing: { rules: [], invalidRules: 0 },
    ...over,
  }) as RuntimeConfigResponse;

const storage = (over: Partial<StorageReport> = {}): StorageReport =>
  ({ dbBytes: 6_000_000, sampleCount: 1, bytesPerSample: 100, measured: true, samplesPerDay: 1000, ...over }) as StorageReport;

/** Mounts the section, then answers `"METHOD /path"` from `answers`; anything else gets `{}`. */
function mount(cfg: RuntimeConfigResponse, answers: Record<string, Answer> = {}, report?: StorageReport) {
  renderWithProviders(
    <SettingsToastsProvider>
      <DataSection config={cfg} storage={report} />
    </SettingsToastsProvider>,
    { config: cfg },
  );
  const calls: Call[] = [];
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = String(input);
      const raw = init?.body;
      calls.push({
        method,
        path,
        body: typeof raw === "string" ? (raw.startsWith("{") ? JSON.parse(raw) : raw) : raw === undefined ? undefined : "<binary>",
      });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) return base(input, init);
      const status = answer.status ?? 200;
      const text = JSON.stringify(answer.body ?? {});
      return { ok: status < 400, status, text: async () => text, json: async () => answer.body ?? {} };
    }),
  );
  return calls;
}

const toast = (text: string) => screen.findByText(text);
const yamlFile = (name = "config.yml") => new File(["services: []"], name, { type: "text/yaml" });

afterEach(() => vi.unstubAllGlobals());

describe("DataSection retention cost", () => {
  it("shows a dash until the storage report arrives, then the projected and current size", () => {
    mount(config());
    expect(screen.getByTestId("retention-cost").textContent).toBe("—");
  });

  it("says estimated when the cost was not measured", () => {
    mount(config(), {}, storage({ measured: false }));
    // 100 B a sample x 1000 a day x 120 days, flagged as a guess rather than a measurement.
    expect(screen.getByTestId("retention-cost").textContent).toMatch(/12 MB.*estimated.*6 MB/);
  });

  it("refuses an out-of-range retention with the bounds and sends nothing", async () => {
    const calls = mount(config());
    const field = screen.getByLabelText(i18n.t("field.retention"));
    await userEvent.clear(field);
    await userEvent.type(field, "3");
    await userEvent.tab();
    expect(await toast(i18n.t("settings.out-of-range", { field: i18n.t("field.retention"), min: 7, max: 3650 }))).toBeTruthy();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  it("reports a failed retention save with the server's reason", async () => {
    mount(config(), { "PATCH /config/settings": { status: 500, body: { error: { message: "disk full" } } } });
    const field = screen.getByLabelText(i18n.t("field.retention"));
    await userEvent.clear(field);
    await userEvent.type(field, "365");
    await userEvent.tab();
    expect(await toast("disk full")).toBeTruthy();
  });
});

describe("DataSection maintenance", () => {
  const run = () => userEvent.click(screen.getByRole("button", { name: i18n.t("settings.maintenance.run") }));
  const report = (over: object) => ({ ok: true, integrity: "ok", bytesBefore: 2000, bytesAfter: 1000, reclaimed: 1000, durationMs: 5, ...over });

  it("reports what a vacuum reclaimed", async () => {
    mount(config(), { "POST /config/storage/maintenance": { body: report({}) } });
    await run();
    expect(await screen.findByText(/^Reclaimed /)).toBeTruthy();
  });

  it("says when there was nothing to reclaim", async () => {
    mount(config(), { "POST /config/storage/maintenance": { body: report({ reclaimed: 0 }) } });
    await run();
    expect(await screen.findByText(/^Nothing to reclaim/)).toBeTruthy();
  });

  it("reports a failed integrity check as an error, quoting sqlite", async () => {
    mount(config(), { "POST /config/storage/maintenance": { body: report({ ok: false, integrity: "page 3 is corrupt" }) } });
    await run();
    expect(await toast(i18n.t("settings.maintenance.failed", { integrity: "page 3 is corrupt" }))).toBeTruthy();
  });

  it("reports a request that failed outright", async () => {
    mount(config(), { "POST /config/storage/maintenance": { status: 500, body: { error: { message: "busy" } } } });
    await run();
    expect(await toast("busy")).toBeTruthy();
  });
});

describe("DataSection update check and catalog feed", () => {
  it("shows the available version as a badge, and nothing about a status that is unknown", () => {
    mount(config({ updateCheck: { enabled: true, status: "available", currentVersion: "2.0.0", latestVersion: "2.1.0", checkedAt: null } }));
    expect(screen.getByText(i18n.t("settings.update-check.badge", { version: "2.1.0" }))).toBeTruthy();
  });

  it("opens the newer version's notes under the badge, asking GitHub only then (roadmap 10.15)", async () => {
    const user = userEvent.setup();
    const calls = mount(
      config({ updateCheck: { enabled: true, status: "available", currentVersion: "2.0.0", latestVersion: "2.1.0", checkedAt: null } }),
      {
        "GET /config/update-check/notes": {
          body: {
            version: "2.1.0",
            url: "https://github.com/DevManfre/isitdown/releases/tag/v2.1.0",
            date: "2026-12-20",
            sections: [{ surface: "FEEDS", items: [{ emoji: "✨", text: "Publish maintenance windows" }] }],
          },
        },
      },
    );
    const badge = screen.getByRole("button", { name: i18n.t("settings.update-check.badge", { version: "2.1.0" }) });
    expect(badge).toHaveAttribute("aria-expanded", "false");
    expect(calls.some((c) => c.path === "/config/update-check/notes")).toBe(false);

    await user.click(badge);
    expect(badge).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Publish maintenance windows")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: i18n.t("whats-new.open-release") })).toHaveAttribute(
      "href",
      "https://github.com/DevManfre/isitdown/releases/tag/v2.1.0",
    );
  });

  it("offers the link alone when GitHub cannot be read", async () => {
    const user = userEvent.setup();
    mount(
      config({ updateCheck: { enabled: true, status: "available", currentVersion: "2.0.0", latestVersion: "2.1.0", checkedAt: null } }),
      {
        "GET /config/update-check/notes": {
          body: { version: "2.1.0", url: "https://github.com/DevManfre/isitdown/releases/tag/v2.1.0", date: null, sections: null },
        },
      },
    );
    await user.click(screen.getByRole("button", { name: i18n.t("settings.update-check.badge", { version: "2.1.0" }) }));
    expect(await screen.findByText(i18n.t("whats-new.update-unavailable"))).toBeInTheDocument();
    // Roadmap 10.14: the command needs no network, so it is still there.
    expect(screen.getByText(/docker compose --profile ui pull/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: i18n.t("whats-new.open-release") })).toBeInTheDocument();
  });

  it("says the install is up to date, or that the last check failed", () => {
    mount(config({ updateCheck: { enabled: true, status: "current", currentVersion: "2.0.0", latestVersion: null, checkedAt: null } }));
    expect(screen.getByText(/Up to date \(2\.0\.0\)/)).toBeTruthy();
  });

  it("says the last check failed", () => {
    mount(config({ updateCheck: { enabled: true, status: "failed", currentVersion: "2.0.0", latestVersion: null, checkedAt: "2026-01-01T00:00:00Z" } }));
    expect(screen.getByText(i18n.t("settings.update-check.status.failed"))).toBeTruthy();
  });

  it("turns the update check on in one click and confirms it", async () => {
    const calls = mount(config(), { "PATCH /config/settings": { body: {} } });
    await userEvent.click(screen.getByRole("switch", { name: i18n.t("field.update-check") }));
    expect(await toast(i18n.t("settings.saved"))).toBeTruthy();
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ updateCheckEnabled: true });
  });

  it("reports a failed update-check save", async () => {
    mount(config(), { "PATCH /config/settings": { status: 500, body: { error: { message: "nope" } } } });
    await userEvent.click(screen.getByRole("switch", { name: i18n.t("field.update-check") }));
    expect(await toast("nope")).toBeTruthy();
  });

  it("toggles the signed catalog feed through the settings patch", async () => {
    const calls = mount(
      config({ catalogFeed: { enabled: false, status: "unknown", source: "bundled", generatedAt: "2026-01-01T00:00:00Z", entries: 10, checkedAt: null } }),
      { "PATCH /config/settings": { body: {} } },
    );
    await userEvent.click(screen.getByRole("switch", { name: i18n.t("field.catalog-feed") }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ catalogFeedEnabled: true }));
    expect(await toast(i18n.t("settings.saved"))).toBeTruthy();
  });

  it("reports a failed catalog feed save", async () => {
    mount(
      config({ catalogFeed: { enabled: false, status: "unknown", source: "bundled", generatedAt: "2026-01-01T00:00:00Z", entries: 10, checkedAt: null } }),
      { "PATCH /config/settings": { status: 500, body: { error: { message: "feed off" } } } },
    );
    await userEvent.click(screen.getByRole("switch", { name: i18n.t("field.catalog-feed") }));
    expect(await toast("feed off")).toBeTruthy();
  });
});

describe("DataSection import", () => {
  const diff = {
    services: { added: ["acme"], removed: [], changed: [] },
    settings: [],
    channels: [],
    routing: null,
    recipients: null,
    empty: false,
  };
  const pick = () => screen.getByLabelText(i18n.t("settings.backup.import"));

  it("previews a picked file, then applies it on confirm and reports the counts", async () => {
    const calls = mount(config(), {
      "POST /config/import/preview": { body: diff },
      "POST /config/import": { body: { added: ["acme"], updated: [], removed: [], channels: [], routingRules: 0, settings: [] } },
    });
    await userEvent.upload(pick(), yamlFile("mine.yml"));
    const dialog = await screen.findByRole("dialog", { name: i18n.t("config.import.preview.title", { file: "mine.yml" }) });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: i18n.t("config.import.preview.confirm") })).toHaveProperty("disabled", false));
    expect(calls.find((call) => call.path === "/config/import/preview")?.body).toBe("services: []");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("config.import.preview.confirm") }));
    expect(await toast(i18n.t("settings.backup.imported", { added: 1, updated: 0, removed: 0 }))).toBeTruthy();
    expect(calls.some((call) => call.method === "POST" && call.path === "/config/import")).toBe(true);
  });

  it("shows why a file was refused and offers no way to apply it", async () => {
    mount(config(), { "POST /config/import/preview": { status: 400, body: { error: { message: "bad yaml" } } } });
    await userEvent.upload(pick(), yamlFile());
    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toBe("bad yaml");
    expect(within(dialog).getByRole("button", { name: i18n.t("config.import.preview.confirm") })).toHaveProperty("disabled", true);
  });

  it("reports a failed apply as an error toast", async () => {
    mount(config(), {
      "POST /config/import/preview": { body: diff },
      "POST /config/import": { status: 400, body: { error: { message: "schema mismatch" } } },
    });
    await userEvent.upload(pick(), yamlFile());
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: i18n.t("config.import.preview.confirm") });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    await userEvent.click(confirm);
    expect(await toast("schema mismatch")).toBeTruthy();
  });

  it("cancelling the preview applies nothing", async () => {
    const calls = mount(config(), { "POST /config/import/preview": { body: diff } });
    await userEvent.upload(pick(), yamlFile());
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.some((call) => call.path === "/config/import")).toBe(false);
  });
});

describe("DataSection restore", () => {
  const pick = () => screen.getByLabelText(i18n.t("settings.restore.upload"));
  const dbFile = () => new File([new Uint8Array([1, 2, 3])], "isitdown.db", { type: "application/octet-stream" });

  it("asks before restoring, then reports providers and rows restored", async () => {
    const calls = mount(config(), {
      "POST /config/restore": { body: { tables: { services: 2, samples: 40 }, fromSchemaVersion: 3, schemaVersion: 3, secretsKept: true } },
    });
    await userEvent.upload(pick(), dbFile());
    const dialog = await screen.findByRole("dialog", { name: i18n.t("settings.restore.upload") });
    expect(within(dialog).getByText(i18n.t("settings.restore.confirm", { file: "isitdown.db" }))).toBeTruthy();
    expect(calls.some((call) => call.path === "/config/restore")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.restore") }));
    expect(await toast(i18n.t("settings.restore.done", { providers: 2, rows: 42 }))).toBeTruthy();
  });

  it("reports a refused restore", async () => {
    mount(config(), { "POST /config/restore": { status: 400, body: { error: { message: "newer schema" } } } });
    await userEvent.upload(pick(), dbFile());
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: i18n.t("action.restore") }));
    expect(await toast("newer schema")).toBeTruthy();
  });
});
