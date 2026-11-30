import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { AiSettingsResponse } from "@/lib/types.ts";
import { AiSection } from "./AiSection.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

afterEach(() => vi.unstubAllGlobals());

const settings = (over: Partial<AiSettingsResponse> = {}): AiSettingsResponse => ({
  provider: "off",
  model: "",
  baseUrl: "",
  defaults: { anthropic: "claude-opus-5-5", openai: "", "claude-cli": "" },
  key: { envVar: "AI_API_KEY", set: false, saved: false },
  cliToken: { envVar: "CLAUDE_CODE_OAUTH_TOKEN", set: false, saved: false },
  claudeCli: false,
  ...over,
});

/** Every write the section made, as method, path and body. */
const writes = (): string[] =>
  (vi.mocked(fetch).mock.calls as unknown as [string, RequestInit | undefined][])
    .filter(([, init]) => init?.method !== undefined && init.method !== "GET")
    .map(([path, init]) => `${init?.method} ${path} ${typeof init?.body === "string" ? init.body : ""}`.trim());

describe("Settings → AI implementation (roadmap 6.10)", () => {
  it("off shows only the provider row and the note about subscriptions", async () => {
    renderWithProviders(<AiSection />, { ai: settings() });
    expect(await screen.findByLabelText(i18n.t("ai.provider.label"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("ai.subscriptions.note"))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("ai.model.label"))).toBeNull();
    expect(screen.queryByText(i18n.t("ai.key.label"))).toBeNull();
  });

  it("anthropic asks for a key and offers its models in a menu, default first", async () => {
    renderWithProviders(<AiSection />, {
      ai: settings({ provider: "anthropic" }),
      aiModels: { models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" }] },
    });
    const menu = await screen.findByRole("combobox", { name: i18n.t("ai.model.label") });
    expect(menu).toHaveTextContent(i18n.t("ai.model.default", { model: "claude-opus-5-5" }));
    await userEvent.click(menu);
    await userEvent.click(await screen.findByRole("option", { name: "Claude Haiku 5.5" }));
    await waitFor(() => expect(writes()).toContain('PATCH /config/ai {"model":"claude-haiku-5-5"}'));

    expect(screen.queryByText(i18n.t("ai.base-url.label"))).toBeNull();
    await userEvent.type(screen.getByLabelText(i18n.t("ai.key.label")), "sk-test");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    await waitFor(() => expect(writes()).toContain('PUT /config/ai/key {"value":"sk-test"}'));
    expect(screen.getByLabelText(i18n.t("ai.key.label"))).toHaveValue("");
  });

  it("a saved model the list no longer offers stays chosen, and a list failure says why", async () => {
    renderWithProviders(<AiSection />, {
      ai: settings({ provider: "openai", model: "old-model" }),
      aiModels: { models: [], error: "http://ollama:11434/v1/models answered HTTP 502" },
    });
    expect(await screen.findByRole("combobox", { name: i18n.t("ai.model.label") })).toHaveTextContent("old-model");
    expect(screen.getByRole("alert")).toHaveTextContent("HTTP 502");
    expect(screen.getByRole("button", { name: i18n.t("action.retry") })).toBeInTheDocument();
  });

  it("openai-compatible shows the base url and commits text fields on blur", async () => {
    renderWithProviders(<AiSection />, { ai: settings({ provider: "openai" }) });
    const url = await screen.findByLabelText(i18n.t("ai.base-url.label"));
    expect(screen.getByText(i18n.t("ai.model.hint-required"))).toBeInTheDocument();
    expect(await screen.findByText(i18n.t("ai.model.none"))).toBeInTheDocument();
    await userEvent.type(url, "http://ollama:11434/v1");
    expect(writes()).toEqual([]);
    await userEvent.click(document.body);
    await waitFor(() => expect(writes()).toContain('PATCH /config/ai {"baseUrl":"http://ollama:11434/v1"}'));
  });

  it("local CLI says plainly when claude is not on the server, and takes a setup-token", async () => {
    renderWithProviders(<AiSection />, { ai: settings({ provider: "claude-cli", claudeCli: false }) });
    expect(await screen.findByText(i18n.t("ai.cli.missing"))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("ai.key.label"))).toBeNull();
    await userEvent.type(screen.getByLabelText(i18n.t("ai.cli-token.label")), "sk-ant-oat-x");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    await waitFor(() => expect(writes()).toContain('PUT /config/ai/cli-token {"value":"sk-ant-oat-x"}'));
  });

  it("a key the container supplied is reported but offers no clear", async () => {
    renderWithProviders(<AiSection />, {
      ai: settings({ provider: "anthropic", key: { envVar: "AI_API_KEY", set: true, saved: false } }),
    });
    expect(await screen.findByText(i18n.t("ai.key.from-env"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("action.clear") })).toBeNull();
  });

  it("a server that cannot answer says so instead of an empty card", async () => {
    renderWithProviders(<AiSection />, { errors: { ai: 500 } });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

const mount = (fixtures: Parameters<typeof renderWithProviders>[1]) =>
  renderWithProviders(
    <SettingsToastsProvider>
      <AiSection />
    </SettingsToastsProvider>,
    fixtures,
  );

/** Writes answer `status`; reads fall through to the fixtures. */
const failWrites = (message: string): void => {
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === undefined || init.method === "GET") return base(input, init);
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message } }) };
    }),
  );
};

describe("Settings → AI implementation: choices, refusals and credentials", () => {
  it("switches provider with one patch and confirms it", async () => {
    mount({ ai: settings() });
    await userEvent.click(await screen.findByRole("combobox", { name: i18n.t("ai.provider.label") }));
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("ai.provider.anthropic") }));
    await waitFor(() => expect(writes()).toContain('PATCH /config/ai {"provider":"anthropic"}'));
    expect(await screen.findByText(i18n.t("settings.saved"))).toBeInTheDocument();
  });

  it("reports a refused provider change", async () => {
    mount({ ai: settings() });
    const menu = await screen.findByRole("combobox", { name: i18n.t("ai.provider.label") });
    failWrites("no such provider");
    await userEvent.click(menu);
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("ai.provider.openai") }));
    expect(await screen.findByText(i18n.t("toast.failed", { error: "no such provider" }))).toBeInTheDocument();
  });

  it("says claude was found on the server when it is", async () => {
    mount({ ai: settings({ provider: "claude-cli", claudeCli: true }), aiModels: { models: [{ id: "sonnet", label: "Sonnet" }] } });
    expect(await screen.findByText(i18n.t("ai.cli.found"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("ai.cli.found-short"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("ai.model.hint-cli"))).toBeInTheDocument();
  });

  it("choosing 'default' stores an empty model", async () => {
    mount({ ai: settings({ provider: "anthropic", model: "claude-haiku-5-5" }), aiModels: { models: [{ id: "claude-haiku-5-5", label: "Haiku" }] } });
    await userEvent.click(await screen.findByRole("combobox", { name: i18n.t("ai.model.label") }));
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("ai.model.default", { model: "claude-opus-5-5" }) }));
    await waitFor(() => expect(writes()).toContain('PATCH /config/ai {"model":""}'));
  });

  it("shows a placeholder, not a default, when openai has no model chosen yet", async () => {
    mount({ ai: settings({ provider: "openai" }), aiModels: { models: [{ id: "llama3", label: "llama3" }] } });
    const menu = await screen.findByRole("combobox", { name: i18n.t("ai.model.label") });
    expect(menu).toHaveTextContent(i18n.t("ai.model.choose"));
    await userEvent.click(menu);
    expect(screen.queryByRole("option", { name: /default/i })).toBeNull();
  });

  it("explains a model list that could not be fetched at all, and retries on the button", async () => {
    mount({ ai: settings({ provider: "anthropic" }), errors: { aiModels: 500 } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("HTTP 500");
    const before = vi.mocked(fetch).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.retry") }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(before));
  });

  it("commits a base URL on Enter, writes nothing when it is unchanged, and restores it when refused", async () => {
    mount({ ai: settings({ provider: "openai", baseUrl: "http://a/v1" }) });
    const url = await screen.findByLabelText(i18n.t("ai.base-url.label"));
    await waitFor(() => expect(url).toHaveValue("http://a/v1"));
    await userEvent.click(url);
    await userEvent.tab();
    expect(writes()).toEqual([]);

    failWrites("not reachable");
    await userEvent.clear(url);
    await userEvent.type(url, "http://b/v1{Enter}");
    expect(await screen.findByText(i18n.t("toast.failed", { error: "not reachable" }))).toBeInTheDocument();
    await waitFor(() => expect(url).toHaveValue("http://a/v1"));
  });

  it("offers Clear only for a saved key, holds it behind Undo, and then deletes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount({ ai: settings({ provider: "anthropic", key: { envVar: "AI_API_KEY", set: true, saved: true } }) });
      expect(await screen.findByText(i18n.t("ai.key.set"))).toBeInTheDocument();
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: i18n.t("action.clear") }));
      expect(await screen.findByText(i18n.t("ai.key.cleared"))).toBeInTheDocument();
      expect(writes()).toEqual([]);
      await vi.advanceTimersByTimeAsync(7000);
      await waitFor(() => expect(writes()).toContain("DELETE /config/ai/key"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a key that could not be cleared", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount({ ai: settings({ provider: "claude-cli", cliToken: { envVar: "T", set: true, saved: true } }) });
      const clear = await screen.findByRole("button", { name: i18n.t("action.clear") });
      failWrites("locked");
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(clear);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await screen.findByText(i18n.t("toast.failed", { error: "locked" }))).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a refused key, keeps what was typed, and ignores a blank submit", async () => {
    mount({ ai: settings({ provider: "anthropic" }) });
    const key = await screen.findByLabelText(i18n.t("ai.key.label"));
    expect(screen.getByText(i18n.t("ai.key.missing"))).toBeInTheDocument();
    await userEvent.type(key, "   {Enter}");
    expect(writes()).toEqual([]);
    failWrites("key rejected");
    await userEvent.clear(key);
    await userEvent.type(key, "sk-bad{Enter}");
    expect(await screen.findByText(i18n.t("toast.failed", { error: "key rejected" }))).toBeInTheDocument();
    expect(key).toHaveValue("sk-bad");
  });
});
