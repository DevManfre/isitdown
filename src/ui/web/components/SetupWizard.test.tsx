import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { SetupWizard } from "./SetupWizard.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

const preferences = (wizardDone: boolean) => ({
  theme: "system",
  uiLocale: "en",
  notificationLocale: "en",
  mapView: "off",
  density: "comfortable",
  timeZone: "auto",
  lastSeenAt: null,
  wizardDone,
  tourSeen: false,
});
const empty = { pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null, providers: [] };
const config = {
  services: [],
  channels: [{ id: "telegram", enabled: false, fields: [{ name: "token", envVar: "T", isSet: false }], locale: "", template: "" }],
};
const catalog = { providers: [{ id: "github", name: "GitHub", adapter: "statuspage", baseUrl: "https://x.test", configured: false }] };

describe("SetupWizard — roadmap 4.5", () => {
  it("stays out of the way once it has been done, or when a channel is already on", () => {
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(true) });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays out of the way when a channel is already enabled", async () => {
    const on = { ...config, channels: [{ ...config.channels[0], enabled: true }] };
    renderWithProviders(<SetupWizard />, { status: empty, config: on, catalog, preferences: preferences(false) });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  // Browser push is enabled out of the box and reaches nobody until a browser
  // subscribes, so it neither counts as set up nor is offered for the test.
  it("ignores browser push when deciding to open, and does not offer it", async () => {
    const user = userEvent.setup();
    const withPush = { ...config, channels: [...config.channels, { id: "webpush", enabled: true, fields: [], locale: "", template: "" }] };
    renderWithProviders(<SetupWizard />, { status: { ...empty, providers: [{ id: "g", name: "G", enabled: true }] }, config: withPush, catalog, preferences: preferences(false) });

    await user.click(await screen.findByRole("button", { name: i18n.t("action.continue") }));
    await screen.findByText(i18n.t("wizard.title.2"));
    expect(screen.queryByRole("button", { name: i18n.t("channel.name.webpush", { defaultValue: "webpush" }) })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("channel.name.telegram") })).toBeInTheDocument();
  });

  it("opens on an installation with no channel and cannot continue with nothing picked on an empty fleet", async () => {
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(false) });

    expect(await screen.findByText(i18n.t("wizard.title.1"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("action.continue") })).toBeDisabled();
  });

  it("adds the picked provider, then holds the last step until a real test delivers", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(false) });

    await user.click(await screen.findByRole("button", { name: "GitHub" }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));
    await screen.findByText(i18n.t("wizard.title.2"));

    const calls = (): unknown[][] => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    await waitFor(() =>
      expect(calls().some((call) => String(call[0]) === "/config/services" && (call[1] as RequestInit).method === "POST")).toBe(true),
    );

    await user.click(screen.getByRole("button", { name: i18n.t("channel.name.telegram") }));
    expect(screen.getByRole("button", { name: i18n.t("wizard.save-continue") })).toBeDisabled();
    await user.type(screen.getByLabelText("token"), "123:abc");
    await user.click(screen.getByRole("button", { name: i18n.t("wizard.save-continue") }));

    await screen.findByText(i18n.t("wizard.title.3"));
    expect(screen.getByRole("button", { name: i18n.t("wizard.arrived") })).toBeDisabled();
  });
});

describe("SetupWizard — the rest of the path", () => {
  const calls = (): unknown[][] => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const wide = {
    providers: [
      { id: "github", name: "GitHub", adapter: "statuspage", baseUrl: "https://x.test", configured: false },
      { id: "aws", name: "Amazon Web Services", adapter: "statuspage", baseUrl: "https://aws.test", configured: false },
      { id: "stripe", name: "Stripe", adapter: "statuspage", baseUrl: "https://stripe.test", configured: true },
    ],
  };
  const fleet = { ...empty, providers: [{ id: "g", name: "G", enabled: true }] };
  const answering = (testResult: unknown) => (path: string) => {
    if (path.endsWith("/test")) {
      if (testResult === "throw") throw new Error("offline");
      return testResult;
    }
    return config;
  };

  /** Walks to step 3, the one with the test button. */
  async function toTest(user: ReturnType<typeof userEvent.setup>, cfg: unknown) {
    renderWithProviders(<SetupWizard />, { status: fleet, config: cfg, catalog, preferences: preferences(false) });
    await user.click(await screen.findByRole("button", { name: i18n.t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("channel.name.telegram") }));
    await user.type(screen.getByLabelText("token"), "123:abc");
    await user.click(screen.getByRole("button", { name: i18n.t("wizard.save-continue") }));
    await screen.findByText(i18n.t("wizard.title.3"));
  }

  it("filters the catalog by what is typed, hides what is already watched, and says when nothing matches", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog: wide, preferences: preferences(false) });

    expect(await screen.findByRole("button", { name: "GitHub" })).toBeInTheDocument();
    // A long name is shown the way an operator writes it.
    expect(screen.getByRole("button", { name: "AWS" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stripe" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(i18n.t("wizard.search")), "git");
    expect(screen.queryByRole("button", { name: "AWS" })).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText(i18n.t("wizard.search")));
    await user.type(screen.getByLabelText(i18n.t("wizard.search")), "zzzz");
    expect(await screen.findByText(i18n.t("palette.empty"))).toBeInTheDocument();
  });

  it("toggles a tile off again, which leaves nothing to continue with", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(false) });
    const tile = await screen.findByRole("button", { name: "GitHub" });
    await user.click(tile);
    expect(tile).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: i18n.t("action.continue") })).toBeEnabled();
    await user.click(tile);
    expect(tile).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: i18n.t("action.continue") })).toBeDisabled();
  });

  it("'Set up later' closes the wizard and counts it as done", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(false) });
    await user.click(await screen.findByRole("button", { name: i18n.t("wizard.later") }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const patch = calls().find((call) => String(call[0]).startsWith("/api/preferences") && (call[1] as RequestInit | undefined)?.method === "PATCH");
    expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ wizardDone: true });
  });

  it("carries on when a provider is already watched, but stops with the reason on any other failure", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog: wide, preferences: preferences(false) });
    const base = globalThis.fetch;
    let message = "service already exists";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === "/config/services" && init?.method === "POST") {
          return { ok: false, status: 409, text: async () => JSON.stringify({ error: { message } }) };
        }
        return base(path, init);
      }),
    );
    await user.click(await screen.findByRole("button", { name: "GitHub" }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));
    expect(await screen.findByText(i18n.t("wizard.title.2"))).toBeInTheDocument();
  });

  it("stays on the providers step and shows the error when adding one fails", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: empty, config, catalog, preferences: preferences(false) });
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === "/config/services" && init?.method === "POST") {
          return { ok: false, status: 500, text: async () => JSON.stringify({ error: { message: "disk full" } }) };
        }
        return base(path, init);
      }),
    );
    await user.click(await screen.findByRole("button", { name: "GitHub" }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/disk full/);
    expect(screen.getByText(i18n.t("wizard.title.1"))).toBeInTheDocument();
  });

  it("shows the reason when saving the channel fails", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SetupWizard />, { status: fleet, config, catalog, preferences: preferences(false) });
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path.includes("/secrets") || (path.startsWith("/config/channels") && init?.method !== undefined && init.method !== "GET")) {
          return { ok: false, status: 500, text: async () => JSON.stringify({ error: { message: "vault locked" } }) };
        }
        return base(path, init);
      }),
    );
    await user.click(await screen.findByRole("button", { name: i18n.t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("channel.name.telegram") }));
    await user.type(screen.getByLabelText("token"), "123:abc");
    await user.click(screen.getByRole("button", { name: i18n.t("wizard.save-continue") }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/vault locked/);
    expect(screen.getByText(i18n.t("wizard.title.2"))).toBeInTheDocument();
  });

  it("lets a channel whose secret is already stored, or optional, go on without typing", async () => {
    const user = userEvent.setup();
    const stored = {
      ...config,
      channels: [
        {
          id: "telegram",
          enabled: false,
          fields: [
            { name: "token", envVar: "T", isSet: true },
            { name: "chat", envVar: "C", isSet: false, optional: true },
          ],
          locale: "",
          template: "",
        },
      ],
    };
    renderWithProviders(<SetupWizard />, { status: fleet, config: stored, catalog, preferences: preferences(false) });
    await user.click(await screen.findByRole("button", { name: i18n.t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("channel.name.telegram") }));

    expect(screen.getByLabelText("token")).toHaveAttribute("placeholder", i18n.t("wizard.secret-set"));
    expect(screen.getByRole("button", { name: i18n.t("wizard.save-continue") })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: i18n.t("wizard.save-continue") }));
    expect(await screen.findByText(i18n.t("wizard.title.3"))).toBeInTheDocument();
    // Nothing was typed, so no secret is written.
    expect(calls().some((call) => String(call[0]).includes("secrets"))).toBe(false);
  });

  it("holds Continue until the test lands, then reaches the summary and finishes", async () => {
    const user = userEvent.setup();
    await toTest(user, answering({ ok: true }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("wizard.test-ok"));
    expect(screen.getByRole("button", { name: i18n.t("wizard.send-again") })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("wizard.arrived") }));
    expect(await screen.findByText(i18n.t("wizard.title.4"))).toBeInTheDocument();
    expect(screen.getByText(sentenceFor("wizard.summary-channel", { channel: i18n.t("channel.name.telegram") }))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("wizard.later") })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("wizard.open-dashboard") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("starts the guided tour from the last step", async () => {
    const user = userEvent.setup();
    const started = vi.fn();
    window.addEventListener("isitdown:start-tour", started);
    await toTest(user, answering({ ok: true }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    await screen.findByRole("status");
    await user.click(screen.getByRole("button", { name: i18n.t("wizard.arrived") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("wizard.take-tour") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(started).toHaveBeenCalledTimes(1);
    window.removeEventListener("isitdown:start-tour", started);
  });

  it("says why a test failed, whether the channel refused it or the request never left", async () => {
    const user = userEvent.setup();
    await toTest(user, answering({ ok: false, error: "bad token" }));
    await user.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("channel.test-failed", { error: "bad token" }));
    expect(screen.getByRole("button", { name: i18n.t("wizard.arrived") })).toBeDisabled();
  });

  it("reports a test that threw", async () => {
    const user = userEvent.setup();
    await toTest(user, answering("throw"));
    await user.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("channel.test-failed", { error: "offline" }));
  });
});

const sentenceFor = (key: string, values: Record<string, unknown>): string => i18n.t(key, values).replace(/<\/?\d+>/g, "");
