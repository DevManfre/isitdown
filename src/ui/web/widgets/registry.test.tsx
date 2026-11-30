import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import type { OverallStatus } from "@/lib/types.ts";
import { DashboardGrid } from "@/components/DashboardGrid.tsx";
import type { DashboardLayout, WidgetConfig } from "../../dashboardLayout.ts";

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values);
const base = { groups: [], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null };
const history = { aggregateUptime: 99.5, dailyUptime: [], months: [], providers: [] };
/** Nothing to wait for when the answer is "draws nothing": let the status read land, then look. */
const settled = () => waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url).includes("/status"))).toBe(true)).then(() => new Promise((resolve) => setTimeout(resolve, 50)));
const only = { groups: [], providers: ["gone"] };

function show(widget: WidgetConfig, fixtures: Record<string, unknown> = {}) {
  const layout: DashboardLayout = { version: 1, widgets: [widget] };
  return renderWithProviders(<DashboardGrid layout={layout} />, { history, status: { ...base, providers: [providerFixture()] }, ...fixtures });
}

const bad = (id: string, overallStatus: OverallStatus = "major_outage") => providerFixture({ id, name: id.toUpperCase(), overallStatus });
const service = (id: string, dependsOn?: string[]) => ({ id, name: id, adapter: "statuspage", baseUrl: "https://x", enabled: true, ...(dependsOn ? { dependsOn } : {}) });

describe("fleet widgets of the registry", () => {
  it.each(["fleet-rings", "stack-band", "fleet-list"] as const)("%s says so when its filter matches no provider", async (type) => {
    show({ id: "w", type, width: "full", props: { filter: only } });
    expect(await screen.findByText(t("dashboard.empty-slice"))).toBeInTheDocument();
  });

  it("the shared-failure card names the upstream two failing providers depend on", async () => {
    show(
      { id: "w", type: "shared-failure", width: "full", props: {} },
      {
        status: { ...base, providers: [bad("a"), bad("b"), providerFixture({ id: "cause", name: "Cause" })] },
        config: { services: [service("a", ["cause"]), service("b", ["cause"]), service("cause")], channels: [] },
      },
    );
    expect(await screen.findByText(t("shared-failure.title", { cause: "Cause" }))).toBeInTheDocument();
  });

  it("the shared-failure card names an upstream the fleet no longer lists by its id", async () => {
    show(
      { id: "w", type: "shared-failure", width: "full", props: {} },
      {
        status: { ...base, providers: [bad("a"), bad("b")] },
        config: { services: [service("a", ["ghost"]), service("b", ["ghost"])], channels: [] },
      },
    );
    expect(await screen.findByText(t("shared-failure.title", { cause: "ghost" }))).toBeInTheDocument();
  });

  it("the shared-failure card draws nothing when only one provider is down", async () => {
    show(
      { id: "w", type: "shared-failure", width: "full", props: {} },
      { status: { ...base, providers: [bad("a")] }, config: { services: [service("a", ["cause"])], channels: [] } },
    );
    await settled();
    expect(screen.queryByText(t("shared-failure.kicker"))).toBeNull();
  });

  it("a large fleet's list folds its rows into groups, a small one lists each provider", async () => {
    const many = Array.from({ length: 16 }, (_, i) => providerFixture({ id: `p${i}`, name: `Provider ${i}` }));
    const { unmount } = show({ id: "w", type: "fleet-list", width: "full", props: { filter: { groups: [], providers: [] } } }, { status: { ...base, providers: many } });
    expect(await screen.findByText(t("status.operational"))).toBeInTheDocument();
    expect(screen.queryByText("Provider 3")).toBeNull();
    unmount();
    show({ id: "w", type: "fleet-list", width: "full", props: { filter: { groups: [], providers: [] } } }, { status: { ...base, providers: many.slice(0, 3) } });
    expect(await screen.findByText("Provider 2")).toBeInTheDocument();
  });

  it("a large fleet draws no rings, its hero carries the figure", async () => {
    const many = Array.from({ length: 16 }, (_, i) => providerFixture({ id: `p${i}`, name: `Provider ${i}` }));
    show({ id: "w", type: "fleet-rings", width: "full", props: { filter: { groups: [], providers: [] } } }, { status: { ...base, providers: many } });
    await settled();
    expect(document.querySelectorAll("[data-slot=widget-cell] svg")).toHaveLength(0);
  });
});
