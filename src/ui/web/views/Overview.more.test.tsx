import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { CUSTOMISE_EVENT } from "@/components/dashboards/DashboardMenu.tsx";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { Overview } from "./Overview.tsx";

const status = {
  providers: [providerFixture()],
  pollIntervalMinutes: 5,
  lastPollAt: null,
  nextPollAt: null,
};
const history = {
  aggregateUptime: 99.5,
  months: [],
  providers: [{ providerId: "github", buckets: [{ day: "2026-08-20", status: "operational" }] }],
};
const emptyLayout = {
  id: "default",
  name: "Overview",
  isDefault: false,
  updatedAt: "2026-08-21T10:00:00.000Z",
  layout: { version: 1 as const, widgets: [] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Overview dashboard states", () => {
  it("offers to open the home dashboard when a bookmarked one was deleted", async () => {
    renderWithProviders(<Overview />, { status, history, errors: { dashboard: 404 } });
    expect(await screen.findByText(i18n.t("dashboards.missing.title"))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("dashboards.missing.open-home") }));
    await waitFor(() => expect(window.location.hash).not.toContain("dashboards"));
  });

  it("says the layout could not be read, and asks again on retry", async () => {
    renderWithProviders(<Overview />, { status, history, errors: { dashboard: 500 } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(i18n.t("dashboard.load-failed", { error: "HTTP 500" }));
    const before = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length;
    await userEvent.click(within(alert).getByRole("button", { name: i18n.t("action.retry") }));
    await waitFor(() =>
      expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("invites the operator to customise a dashboard with nothing on it", async () => {
    renderWithProviders(<Overview />, { status, history, dashboard: emptyLayout });
    expect(await screen.findByText(i18n.t("dashboard.empty.title"))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("dashboard.customise") }));
    await waitFor(() => expect(window.location.hash).toContain("edit=1"));
  });

  it("names a dashboard that is one of several when it is empty", async () => {
    renderWithProviders(<Overview />, {
      status,
      history,
      dashboard: { ...emptyLayout, name: "Ops" },
      dashboards: [
        { id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "a" },
        { id: "ops", name: "Ops", home: false, isDefault: false, updatedAt: "b" },
      ],
    });
    expect(await screen.findByText(i18n.t("dashboards.empty.title", { name: "Ops" }))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("dashboards.empty.body"))).toBeInTheDocument();
  });

  it("opens the editor when the menu asks for Customise", async () => {
    renderWithProviders(<Overview />, { status, history });
    await screen.findAllByText("GitHub");
    // The request is ignored until the dashboard has loaded.
    await waitFor(() => {
      act(() => {
        window.dispatchEvent(new Event(CUSTOMISE_EVENT));
      });
      expect(window.location.hash).toContain("edit=1");
    });
  });

  it("jumps to another dashboard from the picker the narrow layout shows", async () => {
    renderWithProviders(<Overview />, {
      status,
      history,
      dashboards: [
        { id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "a" },
        { id: "ops", name: "Ops", home: false, isDefault: false, updatedAt: "b" },
      ],
    });
    await screen.findAllByText("GitHub");
    const picker = await screen.findByRole("combobox", { name: i18n.t("dashboards.switcher") });
    expect(picker).toHaveTextContent(i18n.t("dashboards.home-suffix", { name: "Overview" }));
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole("option", { name: "Ops" }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview/ops"));
  });

  it("sends the history link to the 90-day history", async () => {
    renderWithProviders(<Overview />, { status, history });
    await userEvent.click(await screen.findByRole("button", { name: new RegExp(i18n.t("action.history-90d")) }));
    await waitFor(() => expect(window.location.hash).toBe("#/history"));
  });

  it("leaves edit mode on Cancel without announcing a save", async () => {
    renderWithProviders(<Overview />, { status, history }, "/", "/?edit=1");
    const bar = await screen.findByRole("region", { name: i18n.t("dashboard.bar.label") });
    await userEvent.click(within(bar).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(window.location.hash).not.toContain("edit=1"));
    // Cancelling is not a save, so no confirmation appears.
    expect(screen.queryByText(i18n.t("dashboard.saved"))).toBeNull();
  });
});
