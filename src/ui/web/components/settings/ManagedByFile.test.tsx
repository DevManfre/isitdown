import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { ManagedConfig } from "@/lib/types.ts";
import { Settings } from "@/views/Settings.tsx";

const t = i18n.t.bind(i18n);
afterEach(() => vi.unstubAllGlobals());

const managed: ManagedConfig = {
  source: "/app/config/config.yml",
  services: ["github"],
  channels: ["telegram"],
  settings: ["pollIntervalMinutes"],
  routing: true,
  recipients: false,
  appliedAt: "2026-12-22T08:00:00.000Z",
  checkedAt: "2026-12-22T08:00:00.000Z",
  error: null,
};
const service = (id: string, name: string) => ({
  id, name, adapter: "statuspage", baseUrl: `https://${id}.example`, enabled: true, components: [], scopeToComponents: false,
});
const config = (over: Partial<ManagedConfig> | null = {}) => ({
  polling: { intervalMinutes: 5, requestTimeoutSeconds: 10, maxRetries: 3, failureThreshold: 3 },
  retention: { days: 90 },
  locale: "en",
  services: [service("github", "GitHub"), service("nas", "NAS")],
  channels: [{ id: "telegram", enabled: true, fields: [{ name: "botToken", envVar: "BOT", isSet: true }], locale: "", template: "" }],
  routing: { rules: [{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["telegram"] }], invalidRules: 0 },
  removed: [],
  managed: over === null ? null : { ...managed, ...over },
});

/** Mounts one Settings category, then records every write and answers it with `answer`. */
async function open(category: string, over: Partial<ManagedConfig> | null = {}, answer: { status: number; body: unknown } = { status: 200, body: {} }) {
  renderWithProviders(<Settings />, { config: config(over) } as never, `/settings/${category}`);
  const base = globalThis.fetch;
  const writes: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "GET") return base(input, init);
    writes.push({ path: String(input), method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return { ok: answer.status < 400, status: answer.status, text: async () => JSON.stringify(answer.body) };
  }));
  return writes;
}

describe("a configuration that follows a file", () => {
  it("says nothing without one", async () => {
    await open("services", null);
    await screen.findByText("GitHub");
    expect(screen.queryByText(t("managed.title"))).toBeNull();
    expect(screen.queryByText(t("managed.mark"))).toBeNull();
  });

  it("locks the provider the file declares and leaves the other alone", async () => {
    await open("services");
    expect(await screen.findByRole("switch", { name: /^GitHub/ })).toBeDisabled();
    expect(screen.getByRole("switch", { name: /^NAS/ })).toBeEnabled();
    expect(screen.getAllByText(t("managed.mark"))).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: /GitHub/ }));
    expect(await screen.findByText(t("managed.service"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("action.duplicate") })).toBeEnabled();
    expect(screen.queryByRole("button", { name: t("action.edit") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("action.remove") })).toBeNull();
  });

  it("locks a setting the file carries and saves its neighbours without it", async () => {
    const writes = await open("engine");
    expect(await screen.findByLabelText(t("field.interval"))).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: t("action.increase", { field: t("field.timeout") }) }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({ requestTimeoutSeconds: 11, maxRetries: 3 });
  });

  it("locks the channel but not its credential, and shows the rules without editing them", async () => {
    await open("notifications");
    expect(await screen.findByRole("switch", { name: /Telegram/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /Telegram/ }));
    expect(screen.getByLabelText("botToken")).toBeEnabled();
    expect(screen.getByLabelText(t("channel.template"))).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: t("action.view") }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: t("routing.add") })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: t("routing.paste") })).toBeNull();
    expect(within(dialog).getByRole("button", { name: t("action.remove") })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: t("routing.copy") })).toBeEnabled();
  });

  it("turns the import off and says why", async () => {
    await open("data");
    expect(await screen.findByLabelText(t("settings.backup.import"))).toBeDisabled();
    expect(screen.getByText(t("managed.import-off"))).toBeInTheDocument();
  });

  it("reads the file again on request and says what changed", async () => {
    const writes = await open("data", {}, { status: 200, body: { changes: 3 } });
    await userEvent.click(await screen.findByRole("button", { name: t("managed.read-again") }));
    expect(await screen.findByText(t("managed.applied", { count: 3 }))).toBeInTheDocument();
    expect(writes).toEqual([{ path: "/config/reconcile", method: "POST", body: undefined }]);
  });

  it("announces a file that could not be applied, with the reason", async () => {
    await open("data", { error: "services.3.baseUrl: Invalid URL" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(t("managed.failed"));
    expect(alert).toHaveTextContent("services.3.baseUrl: Invalid URL");
  });
});
