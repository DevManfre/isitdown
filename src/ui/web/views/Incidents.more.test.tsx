import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import type { IncidentRow } from "@/lib/types.ts";
import { Incidents } from "./Incidents.tsx";

const open = (n: number, providerId = "github"): IncidentRow => ({
  providerId,
  incidentId: `o${n}`,
  name: `Outage ${n}`,
  impact: "major",
  status: "investigating",
  startedAt: "2026-08-21T09:00:00Z",
  updatedAt: "2026-08-21T09:30:00Z",
  resolvedAt: null,
});
const resolved = (n: number): IncidentRow => ({
  ...open(n),
  incidentId: `r${n}`,
  name: `Blip ${n}`,
  status: "resolved",
  impact: "minor",
  resolvedAt: "2026-08-21T10:00:00Z",
});

const status = { providers: [providerFixture()], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null };

const served = (rows: IncidentRow[], pageSize = 2) => (path: string) => {
  const query = new URLSearchParams(path.split("?")[1] ?? "");
  const page = Number(query.get("page") ?? 1);
  const items = rows.slice((page - 1) * pageSize, page * pageSize);
  return {
    active: rows.filter((row) => row.resolvedAt === null),
    page: { items, page, pageSize, total: rows.length },
    counts: {
      all: rows.length,
      active: rows.filter((row) => row.resolvedAt === null).length,
      resolved: rows.filter((row) => row.resolvedAt !== null).length,
    },
  };
};

beforeEach(() => {
  localStorage.setItem("isitdown.widget-open.incidents-timeline", "1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const list = () => within(screen.getByRole("region", { name: i18n.t("incidents.list") }));

describe("Incidents navigation", () => {
  // Navigating unmounts the view (the harness routes the target to nothing), so
  // each destination is its own mount.
  const rows = [open(1), open(2, "ghost"), resolved(3)];
  const mount = () =>
    renderWithProviders(<Incidents />, { status, incidents: served(rows, 10), notifications: { notifications: [] } });

  it("opens the detail of the headline incident", async () => {
    mount();
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.incident-details") }));
    await waitFor(() => expect(window.location.hash).toBe("#/incidents/github/o1"));
  });

  it("opens the detail of another open incident from the short list", async () => {
    mount();
    const others = await screen.findAllByRole("button", { name: /Outage 2/ });
    await userEvent.click(others[0] as HTMLElement);
    await waitFor(() => expect(window.location.hash).toBe("#/incidents/ghost/o2"));
  });

  it("opens the detail of a row of the list", async () => {
    mount();
    await userEvent.click(await list().findByRole("button", { name: /Blip 3/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/incidents/github/r3"));
  });
});

describe("Incidents paging and windows", () => {
  it("walks the pager back and by number across a long list", async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 40 }, (_unused, index) => resolved(index + 1));
    renderWithProviders(<Incidents />, { status, incidents: served(rows), notifications: { notifications: [] } });
    await screen.findByText("Blip 1");
    expect(screen.getByText(/more pages/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("pagination.next") }));
    await screen.findByText("Blip 3");
    await user.click(screen.getByRole("button", { name: i18n.t("pagination.previous") }));
    await screen.findByText("Blip 1");
    await user.click(screen.getByRole("button", { name: "20" }));
    expect(await screen.findByText("Blip 39")).toBeInTheDocument();
  });

  it("widens to every day from its pill, and reads a day count the pills lack as the next one up", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Incidents />, {
      status,
      incidents: served([resolved(1)]),
      notifications: { notifications: [] },
    }, "/", "/?days=10");
    const group = await screen.findByRole("radiogroup", { name: i18n.t("incidents.window.label") });
    expect(within(group).getByRole("radio", { name: i18n.t("incidents.window.days", { count: 30 }) })).toBeChecked();
    await user.click(within(group).getByRole("radio", { name: i18n.t("incidents.window.days", { count: 7 }) }));
    await waitFor(() => expect(window.location.hash).toContain("days=7"));
    await user.click(within(group).getByRole("radio", { name: i18n.t("incidents.window.all") }));
    // Every day is the default, so it leaves the address.
    await waitFor(() => expect(window.location.hash).not.toContain("days="));
  });

  it("ignores a state word and a search that the address should not carry", async () => {
    renderWithProviders(<Incidents />, {
      status,
      incidents: served([resolved(1)]),
      notifications: { notifications: [] },
    }, "/", `/?state=bogus&q=${"x".repeat(300)}`);
    expect(await screen.findByText("Blip 1")).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });

  it("names a provider it does not know by its id", async () => {
    renderWithProviders(<Incidents />, {
      status,
      incidents: served([open(1, "ghost")], 10),
      notifications: { notifications: [] },
    });
    expect(await list().findByText("ghost")).toBeInTheDocument();
  });

  it("clamps the page when the list shrinks under it", async () => {
    // The address asks for page-less state, but the server answers a shorter list than the page asked for.
    renderWithProviders(<Incidents />, {
      status,
      incidents: (path: string) => {
        const query = new URLSearchParams(path.split("?")[1] ?? "");
        const page = Number(query.get("page") ?? 1);
        return {
          active: [],
          page: { items: page === 1 ? [resolved(1)] : [], page, pageSize: 2, total: 3 },
          counts: { all: 3, active: 0, resolved: 3 },
        };
      },
      notifications: { notifications: [] },
    });
    await screen.findByText("Blip 1");
    expect(screen.getByRole("navigation", { name: i18n.t("pagination.label") })).toBeInTheDocument();
  });
});
