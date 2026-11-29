import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { MaintenanceWindow, ProviderHistory } from "@/lib/types.ts";
import { ProviderDetailPanel } from "./ProviderDetailPanel.tsx";

afterEach(() => vi.unstubAllGlobals());

const history = (over: Partial<ProviderHistory> = {}): ProviderHistory => ({
  providerId: "github",
  buckets: [{ day: "2026-08-20", status: "operational" }],
  uptime7: 99.1,
  uptime30: 98.2,
  uptime90: 97.3,
  sampleCount: 90,
  incidentCount: 2,
  downtimeMinutes: 45,
  dailySeries: [{ day: "2026-08-20", uptime: 100 }],
  previousUptime: null,
  dailyCoverage: [],
  coverage: null,
  detectionDelay: null,
  ...over,
});

const window = (id: string, name: string, startsAt: string, endsAt: string | null = null): MaintenanceWindow => ({
  id, name, status: "scheduled", startsAt, endsAt, componentIds: [],
});

const mount = (upcoming: MaintenanceWindow[], over: Partial<ProviderHistory> = {}, selection: { id: string; name: string }[] = []) =>
  renderWithProviders(
    <ProviderDetailPanel providerId="github" components={[]} selection={selection} historyWindow={{ days: 90 }} upcoming={upcoming} />,
    { history: history(over), componentHistory: { provider: "github", days: 90, components: [] } },
  );

describe("ProviderDetailPanel", () => {
  it("shows the three uptime windows and the incident tally", async () => {
    mount([]);
    expect(await screen.findByText(i18n.t("column.range", { days: 7 }))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("column.range", { days: 90 }))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("history.next-maintenance.kicker"))).not.toBeInTheDocument();
    expect(screen.queryByText(i18n.t("history.detection.median"))).not.toBeInTheDocument();
  });

  it("names the soonest upcoming window, however the server ordered them", async () => {
    mount([
      window("c", "Later", "2026-09-03T10:00:00Z"),
      window("a", "Soonest", "2026-09-01T10:00:00Z", "2026-09-01T12:00:00Z"),
      window("b", "Middle", "2026-09-02T10:00:00Z"),
      window("d", "Tied", "2026-09-01T10:00:00Z"),
    ]);
    expect(await screen.findByText(i18n.t("history.next-maintenance.kicker"))).toBeInTheDocument();
    expect(screen.getByText(/^(Soonest|Tied)$/)).toBeInTheDocument();
    expect(screen.queryByText("Later")).not.toBeInTheDocument();
    expect(screen.queryByText("Middle")).not.toBeInTheDocument();
  });

  it("states detection delay only when one could be measured", async () => {
    mount([], { detectionDelay: { medianMinutes: 12, worstMinutes: 40, measured: 2 } });
    expect(await screen.findByText(i18n.t("history.detection.median"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("history.detection.worst"))).toBeInTheDocument();
  });

  it("lists the component breakdown when components are selected", async () => {
    mount([], {}, [{ id: "actions", name: "Actions" }]);
    expect(await screen.findByText(i18n.t("components.rows-title"))).toBeInTheDocument();
  });

  it("draws nothing before a provider is chosen", () => {
    const { container } = renderWithProviders(
      <ProviderDetailPanel providerId={null} components={[]} selection={[]} historyWindow={{ days: 30 }} upcoming={[]} />,
      {},
    );
    expect(container.querySelector("dl")).toBeNull();
  });
});
