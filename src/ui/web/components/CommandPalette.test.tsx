import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { CommandPalette, openCommandPalette } from "./CommandPalette.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

const status = {
  pollIntervalMinutes: 5,
  lastPollAt: null,
  nextPollAt: null,
  providers: [
    { id: "github", name: "GitHub", enabled: true, overallStatus: "operational", activeIncidents: [] },
    { id: "retired", name: "Retired thing", enabled: false, overallStatus: "unknown", activeIncidents: [] },
  ],
};

const open = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByPlaceholderText(i18n.t("palette.placeholder"));
};

describe("CommandPalette", () => {
  it("opens on Ctrl+K and closes on the same keystroke", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });

    expect(screen.queryByPlaceholderText(i18n.t("palette.placeholder"))).not.toBeInTheDocument();
    await open(user);

    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(i18n.t("palette.placeholder"))).not.toBeInTheDocument(),
    );
  });

  it("offers every view the rail does", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    for (const label of ["nav.overview", "nav.providers", "nav.incidents", "nav.history"]) {
      expect(await screen.findByRole("option", { name: i18n.t(label) })).toBeInTheDocument();
    }
  });

  // The fleet the palette jumps around is the one the views list: a disabled
  // provider is not polled and has no drawer worth opening.
  it("lists the enabled providers and leaves a disabled one out", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    expect(await screen.findByRole("option", { name: "GitHub" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Retired thing" })).not.toBeInTheDocument();
  });

  it("finds a provider by the id it was configured with, not only by its name", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "github");

    expect(await screen.findByRole("option", { name: "GitHub" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: i18n.t("nav.overview") })).not.toBeInTheDocument();
  });

  it("says so rather than showing an empty list when nothing matches", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "zzzzz");

    expect(await screen.findByText(i18n.t("palette.empty"))).toBeInTheDocument();
  });

  it("running a poll asks the server and closes the palette", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    await user.click(await screen.findByRole("option", { name: i18n.t("action.poll-now") }));

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.some((call) => String(call[0]).startsWith("/poll"))).toBe(true);
    });
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(i18n.t("palette.placeholder"))).not.toBeInTheDocument(),
    );
  });

  it("opens the Overview in edit mode — roadmap 4.1", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    await user.click(await screen.findByRole("option", { name: i18n.t("palette.customise-overview") }));

    await waitFor(() => expect(window.location.hash).toBe("#/overview?edit=1"));
  });

  it("changing the theme stamps the next mode on the document", async () => {
    localStorage.setItem("isitdown.theme", "light");
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);

    await user.click(await screen.findByRole("option", { name: i18n.t("palette.cycle-theme") }));

    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).not.toBe("light"));
  });

  // With no answer from /status the palette still has to open: it is mounted in
  // the shell, and a failed chrome read must not take a keystroke away.
  it("opens with its views and actions when the status read failed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { errors: { status: 500 } });
    await open(user);

    expect(await screen.findByRole("option", { name: i18n.t("action.poll-now") })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: i18n.t("nav.overview") })).toBeInTheDocument();
  });

  describe("actions — roadmap 4.7", () => {
    const config = {
      services: [{ id: "github", name: "GitHub", adapter: "statuspage", baseUrl: "https://example.test", enabled: true }],
      channels: [
        { id: "telegram", enabled: true, fields: [], locale: "", template: "" },
        { id: "slack", enabled: false, fields: [], locale: "", template: "" },
      ],
    };
    const calls = (): unknown[][] => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;

    it("mutes a provider: action, provider, duration", async () => {
      const user = userEvent.setup();
      renderWithProviders(<CommandPalette />, { status, config });
      await open(user);

      await user.click(await screen.findByRole("option", { name: i18n.t("palette.mute") }));
      await user.click(await screen.findByRole("option", { name: "GitHub" }));
      await user.click(await screen.findByRole("option", { name: i18n.t("mute.for-120") }));

      await waitFor(() => {
        const patch = calls().find((call) => String(call[0]) === "/config/services/github");
        expect(patch).toBeDefined();
        expect(JSON.parse(String((patch?.[1] as RequestInit).body)).mutedUntil).toEqual(expect.any(String));
      });
      expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("toast.service.muted", { name: "GitHub" }));
    });

    it("steps back from a second page on Backspace in an empty input", async () => {
      const user = userEvent.setup();
      renderWithProviders(<CommandPalette />, { status, config });
      await open(user);

      await user.click(await screen.findByRole("option", { name: i18n.t("palette.mute") }));
      // A click on a row takes focus off the input in jsdom; the keyboard path
      // (Enter on the row) leaves it there, which is the case this is about.
      await user.click(screen.getByPlaceholderText(i18n.t("palette.pick-provider")));
      await user.keyboard("{Backspace}");

      expect(await screen.findByRole("option", { name: i18n.t("action.poll-now") })).toBeInTheDocument();
    });

    it("jumps to the latest incident", async () => {
      const incidents = {
        active: [],
        counts: {},
        page: {
          page: 1,
          pageSize: 1,
          total: 1,
          items: [{ providerId: "github", incidentId: "i1", name: "Down", impact: "major", status: "investigating", startedAt: "2026-10-20T10:00:00Z", updatedAt: "2026-10-20T10:00:00Z", resolvedAt: null }],
        },
      };
      const user = userEvent.setup();
      renderWithProviders(<CommandPalette />, { status, config, incidents });
      await open(user);

      await user.click(await screen.findByRole("option", { name: i18n.t("palette.last-incident") }));

      await waitFor(() => expect(window.location.hash).toBe("#/incidents/github/i1"));
    });

    it("writes the typed text as a fleet-wide marker", async () => {
      const user = userEvent.setup();
      renderWithProviders(<CommandPalette />, { status, config });
      await open(user);

      await user.click(await screen.findByRole("option", { name: i18n.t("palette.annotate") }));
      await user.type(screen.getByPlaceholderText(i18n.t("palette.annotate-placeholder")), "deploy 4.2");
      await user.keyboard("{Enter}");

      await waitFor(() => {
        const post = calls().find((call) => String(call[0]) === "/annotations" && (call[1] as RequestInit).method === "POST");
        expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({ label: "deploy 4.2" });
      });
    });

    it("offers only enabled channels for a test notification", async () => {
      const user = userEvent.setup();
      renderWithProviders(<CommandPalette />, { status, config });
      await open(user);

      await user.click(await screen.findByRole("option", { name: i18n.t("palette.send-test") }));

      expect(await screen.findByRole("option", { name: i18n.t("channel.name.telegram") })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: i18n.t("channel.name.slack") })).not.toBeInTheDocument();
    });
  });
});

describe("text search — roadmap 4.15", () => {
  const withComponents = {
    ...status,
    providers: [
      {
        id: "github",
        name: "GitHub",
        enabled: true,
        overallStatus: "operational",
        activeIncidents: [],
        components: [
          { id: "actions", name: "GitHub Actions runners", status: "operational" },
          { id: "pages", name: "Pages", status: "operational" },
        ],
      },
    ],
  };
  const search = {
    query: "database",
    incidents: [
      {
        providerId: "github",
        incidentId: "inc-1",
        name: "Database connections exhausted",
        impact: "major",
        status: "resolved",
        startedAt: "2026-10-01T10:00:00.000Z",
        updatedAt: "2026-10-01T11:00:00.000Z",
        resolvedAt: "2026-10-01T11:00:00.000Z",
      },
    ],
    notes: [
      {
        id: 1,
        providerId: "github",
        incidentId: "inc-1",
        incidentName: "Database connections exhausted",
        body: "Root cause was the database pool.",
        createdAt: "2026-10-01T12:00:00.000Z",
      },
    ],
    annotations: [
      {
        id: 3,
        at: "2026-10-01T09:00:00.000Z",
        label: "Database migration",
        colour: "accent",
        providerId: null,
        createdAt: "2026-10-01T09:00:00.000Z",
      },
    ],
  };
  const heading = (key: string) => screen.queryByText(i18n.t(key), { selector: "[cmdk-group-heading]" });

  it("groups what the server found by where it was written", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status: withComponents, search });
    await open(user);
    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "database");

    await waitFor(() => expect(heading("palette.incidents")).toBeInTheDocument());
    expect(heading("palette.notes")).toBeInTheDocument();
    expect(heading("palette.annotations")).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /Database connections exhausted/ })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /Root cause was the database pool/ })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /Database migration/ })).toBeInTheDocument();
  });

  it("matches component names from the status it already holds, without asking the server", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status: withComponents });
    await open(user);
    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "runners");

    await waitFor(() => expect(heading("palette.components")).toBeInTheDocument());
    expect(await screen.findByRole("option", { name: /GitHub Actions runners/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /^Pages/ })).toBeNull();
  });

  it("does not ask the server about a single character", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CommandPalette />, { status: withComponents, search });
    await open(user);
    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "d");
    await new Promise((resolve) => setTimeout(resolve, 300));

    const asked = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.some((call) =>
      String(call[0]).startsWith("/search"),
    );
    expect(asked).toBe(false);
    expect(heading("palette.incidents")).toBeNull();
  });
});

describe("palette actions — answers and edges", () => {
  const user0 = () => userEvent.setup();
  const calls = (): unknown[][] => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const withMuted = {
    ...status,
    providers: [
      { id: "github", name: "GitHub", enabled: true, overallStatus: "operational", activeIncidents: [], mutedUntil: "2999-01-01T00:00:00.000Z" },
      { id: "aws", name: "AWS", enabled: true, overallStatus: "operational", activeIncidents: [] },
    ],
  };
  const config = {
    services: [{ id: "github", name: "GitHub", adapter: "statuspage", baseUrl: "https://example.test", enabled: true }],
    channels: [{ id: "telegram", enabled: true, fields: [], locale: "", template: "" }],
  };

  it("opens from the header's search button, through the event", async () => {
    renderWithProviders(<CommandPalette />, { status });
    expect(screen.queryByPlaceholderText(i18n.t("palette.placeholder"))).not.toBeInTheDocument();
    act(() => openCommandPalette());
    expect(await screen.findByPlaceholderText(i18n.t("palette.placeholder"))).toBeInTheDocument();
  });

  it("offers to unmute a muted provider and unmutes it in one step", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status: withMuted, config });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.mute") }));
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.unmute-provider", { name: "GitHub" }) }));

    await waitFor(() => {
      const patch = calls().find((call) => String(call[0]) === "/config/services/github");
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ mutedUntil: null });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("toast.service.unmuted", { name: "GitHub" }));
  });

  it("says the mute failed when the server refuses", async () => {
    const user = user0();
    const refusing = (path: string) => {
      if (path.startsWith("/config/services/")) throw new Error("nope");
      return config;
    };
    renderWithProviders(<CommandPalette />, { status, config: refusing });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.mute") }));
    await user.click(await screen.findByRole("option", { name: "GitHub" }));
    await user.click(await screen.findByRole("option", { name: i18n.t("mute.for-30") }));

    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("toast.failed", { error: "nope" }));
  });

  it("opens the adapter diagnosis for the provider picked", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status, config });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.diagnose") }));
    await user.click(await screen.findByRole("option", { name: "GitHub" }));

    await waitFor(() => expect(screen.queryByPlaceholderText(i18n.t("palette.pick-provider"))).not.toBeInTheDocument());
    await waitFor(() => expect(calls().some((call) => String(call[0]).startsWith("/debug/adapters"))).toBe(true));
  });

  it("says there is no incident to jump to when none was ever recorded", async () => {
    const user = user0();
    const incidents = { active: [], counts: {}, page: { page: 1, pageSize: 1, total: 0, items: [] } };
    renderWithProviders(<CommandPalette />, { status, config, incidents });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.last-incident") }));

    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("palette.no-incident"));
  });

  it("reports a failed incident lookup in place", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status, config, errors: { incidents: 500 } });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.last-incident") }));

    expect(await screen.findByRole("status")).toHaveTextContent(/./);
    expect(screen.getByRole("status")).not.toHaveTextContent(i18n.t("palette.no-incident"));
  });

  it("reports a failed marker", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status, config, errors: { annotations: 500 } });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.annotate") }));
    await user.type(screen.getByPlaceholderText(i18n.t("palette.annotate-placeholder")), "deploy");
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("status")).toHaveClass("text-destructive");
  });

  it("confirms a marker that was added", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status, config });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.annotate") }));
    await user.type(screen.getByPlaceholderText(i18n.t("palette.annotate-placeholder")), "deploy");
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("palette.marker-added"));
  });

  it("reports a test notification that went through, one the channel refused, and one that never left", async () => {
    const user = user0();
    let result: unknown = { ok: true };
    const answer = (path: string) => {
      if (path.endsWith("/test")) {
        if (result === "throw") throw new Error("offline");
        return result;
      }
      return config;
    };
    renderWithProviders(<CommandPalette />, { status, config: answer });
    await open(user);

    const send = async () => {
      await user.click(await screen.findByRole("option", { name: i18n.t("palette.send-test") }));
      await user.click(await screen.findByRole("option", { name: i18n.t("channel.name.telegram") }));
    };
    await send();
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("channel.test-ok"));

    result = { ok: false, error: "bad token" };
    await send();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(i18n.t("channel.test-failed", { error: "bad token" })));

    result = "throw";
    await send();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(i18n.t("channel.test-failed", { error: "offline" })));
  });

  it("cannot start a test notification with no channel enabled", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status, config: { ...config, channels: [] } });
    await open(user);

    expect(await screen.findByRole("option", { name: i18n.t("palette.send-test") })).toHaveAttribute("aria-disabled", "true");
  });

  it("lists the dashboards once there is more than one, and jumps to the one picked", async () => {
    const user = user0();
    const dashboards = [
      { id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "2026-08-21T10:00:00.000Z" },
      { id: "ops", name: "Ops", home: false, isDefault: false, updatedAt: "2026-08-21T10:00:00.000Z" },
    ];
    renderWithProviders(<CommandPalette />, { status, dashboards });
    await open(user);

    expect(await screen.findByRole("option", { name: i18n.t("dashboards.home-suffix", { name: "Overview" }) })).toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Ops" }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview/ops"));
  });

  it("does not offer a dashboard choice when there is only one", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await screen.findByRole("option", { name: "GitHub" });
    expect(screen.queryByText(i18n.t("palette.dashboards"), { selector: "[cmdk-group-heading]" })).toBeNull();
  });

  it("goes to the wallboard", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.wallboard") }));
    await waitFor(() => expect(window.location.hash).toBe("#/wallboard"));
  });

  it("opens a provider's history", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await user.click(await screen.findByRole("option", { name: "GitHub" }));
    await waitFor(() => expect(window.location.hash).toBe("#/history"));
  });

  it("goes to a view from the list", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("nav.history") }));
    await waitFor(() => expect(window.location.hash).toBe("#/history"));
  });

  describe.each([
    ["incident", /DB down/, "#/incidents/github/inc-1"],
    ["note", /pool note/, "#/incidents/github/inc-2"],
    ["annotation", /migration marker/, "#/history"],
  ])("a found %s", (_kind, name, hash) => {
    it("opens where it was written", async () => {
      const user = user0();
      const search = {
        query: "database",
        incidents: [{ providerId: "github", incidentId: "inc-1", name: "DB down", impact: "major", status: "resolved", startedAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T11:00:00.000Z", resolvedAt: null }],
        notes: [{ id: 1, providerId: "github", incidentId: "inc-2", incidentName: "x", body: "pool note", createdAt: "2026-10-01T12:00:00.000Z" }],
        annotations: [{ id: 3, at: "2026-10-01T09:00:00.000Z", label: "migration marker", colour: "accent", providerId: null, createdAt: "2026-10-01T09:00:00.000Z" }],
      };
      renderWithProviders(<CommandPalette />, { status, search });
      await open(user);
      await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "database");
      await user.click(await screen.findByRole("option", { name }));
      await waitFor(() => expect(window.location.hash).toBe(hash));
    });
  });

  it("opens a matched component's provider in History", async () => {
    const user = user0();
    const withComponents = {
      ...status,
      providers: [{ id: "github", name: "GitHub", enabled: true, overallStatus: "operational", activeIncidents: [], components: [{ id: "actions", name: "Actions runners", status: "operational" }] }],
    };
    renderWithProviders(<CommandPalette />, { status: withComponents });
    await open(user);
    await user.type(screen.getByPlaceholderText(i18n.t("palette.placeholder")), "runners");
    await user.click(await screen.findByRole("option", { name: /Actions runners/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/history"));
  });

  it.each([
    ["palette.export-month", "/export/monthly.md"],
    ["palette.print-month", "/export/monthly.html"],
  ])("%s leaves for %s", async (key, url) => {
    const user = user0();
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t(key) }));
    expect(assign).toHaveBeenCalledWith(url);
    assign.mockRestore();
  });

  it("opens the keyboard shortcuts map and the fleet order dialog from the actions", async () => {
    const user = user0();
    renderWithProviders(<CommandPalette />, { status });
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("palette.shortcuts") }));
    await waitFor(() => expect(screen.queryByPlaceholderText(i18n.t("palette.placeholder"))).not.toBeInTheDocument());
    await open(user);
    await user.click(await screen.findByRole("option", { name: i18n.t("fleet-order.open") }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview"));
  });
});
