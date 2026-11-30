import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { History } from "./History.tsx";

const provider = (providerId: string, uptime90: number) => ({
  providerId,
  buckets: [{ day: "2026-08-20", status: "operational" }],
  dailySeries: [{ day: "2026-08-20", uptime: uptime90 }],
  previousUptime: 99,
  uptime7: uptime90,
  uptime30: uptime90,
  uptime90,
  sampleCount: 100,
  incidentCount: 1,
  downtimeMinutes: 10,
  detectionDelay: null,
});

const summary = {
  aggregateUptime: 99.42,
  dailyUptime: [{ day: "2026-08-20", uptime: 98.2 }],
  aggregateDelta: 1.4,
  months: [{ month: "2026-08", uptime: 99.4 }],
  providers: [provider("github", 99.9), provider("mystery", 80)],
};
const fixtures = {
  history: summary,
  status: { providers: [providerFixture()], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null },
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("History windows from the address", () => {
  it("snaps a day count the toggle has no pill for to the nearest one at least as wide", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?days=10");
    expect(await screen.findByRole("radio", { name: i18n.t("column.range", { days: 30 }) })).toBeChecked();
  });

  it("ignores a day count that is not a number", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?days=lots");
    expect(await screen.findByRole("radio", { name: i18n.t("column.range", { days: 90 }) })).toBeChecked();
  });

  it("asks the server for the widest fixed window when a picked range spans more than 90 days", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?since=2026-01-01&until=2026-10-01");
    await screen.findByText(i18n.t("history.range-custom-active", { from: "2026-01-01", to: "2026-10-01" }));
    await waitFor(() => {
      const urls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map((call) => String(call[0]));
      expect(urls.some((url) => url.startsWith("/reliability") && url.includes("days=90"))).toBe(true);
    });
  });

  it("rewrites the address when either end of the picked range is edited", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?since=2026-10-01&until=2026-10-07");
    const from = (await screen.findByLabelText(i18n.t("history.range-from"))) as HTMLInputElement;
    fireEvent.change(from, { target: { value: "2026-10-02" } });
    await waitFor(() => expect(window.location.hash).toContain("since=2026-10-02"));
    // The new window reloads the page body, so the field is found again.
    const to = (await screen.findByLabelText(i18n.t("history.range-to"))) as HTMLInputElement;
    fireEvent.change(to, { target: { value: "2026-10-06" } });
    await waitFor(() => expect(window.location.hash).toContain("until=2026-10-06"));
  });
});

describe("History tabs without data", () => {
  it("says there is nothing to show when no provider was read, and keeps off the latency tab", async () => {
    renderWithProviders(<History />, { ...fixtures, history: { ...summary, providers: [] } }, "/", "/?tab=latency");
    expect(await screen.findByText(i18n.t("empty.no-data"))).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: i18n.t("history.tab.trend") })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: i18n.t("history.tab.latency") })).toBeNull();
  });

  it("ignores a tab word it has no tab for", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?tab=nonsense");
    expect(await screen.findByRole("tab", { name: i18n.t("history.tab.trend") })).toHaveAttribute("aria-selected", "true");
  });
});

describe("History drawer from a link", () => {
  it("opens on the provider the address names, under its id when status does not know it, and closes it", async () => {
    renderWithProviders(<History />, fixtures, "/", "/?provider=mystery&from=overview");
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("mystery")).toBeInTheDocument();
    await userEvent.click(within(drawer).getByRole("button", { name: i18n.t("action.close") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.hash).not.toContain("provider=");
    expect(window.location.hash).not.toContain("from=");
  });
});

describe("History download", () => {
  it("hands over the summary on screen as a JSON file", async () => {
    const createObjectURL = vi.fn(() => "blob:history");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    try {
      renderWithProviders(<History />, fixtures);
      await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.download") }));
      await userEvent.click(await screen.findByRole("menuitem", { name: i18n.t("history.download", { days: 90 }) }));
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
      expect(JSON.parse(await blob.text()).aggregateUptime).toBe(99.42);
      expect(click).toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:history");
    } finally {
      click.mockRestore();
    }
  });
});
