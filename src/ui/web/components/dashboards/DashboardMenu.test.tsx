import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { FLEET_ORDER_EVENT } from "@/components/FleetOrderDialog.tsx";
import { CUSTOMISE_EVENT, DashboardMenu } from "./DashboardMenu.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const status = (count: number) => ({
  providers: Array.from({ length: count }, (_, i) => providerFixture({ id: `p${i}`, name: `P${i}` })),
  pollIntervalMinutes: 5,
  lastPollAt: null,
  nextPollAt: null,
});

const openMenu = async () => {
  const trigger = await screen.findByRole("button", { name: i18n.t("dashboards.menu", { name: "Overview" }) });
  await userEvent.click(trigger);
};

// The calm hero (dashboard-design-direction) no longer carries Customise and
// Arrange, so the title's "···" menu is their visible way in.
describe("DashboardMenu", () => {
  it("asks the Overview to open its editor from Customise", async () => {
    const heard = vi.fn();
    window.addEventListener(CUSTOMISE_EVENT, heard);
    renderWithProviders(<DashboardMenu />, { status: status(2) }, "/overview");
    await openMenu();
    const item = await screen.findByRole("menuitem", { name: i18n.t("dashboard.customise") });
    await waitFor(() => expect(item).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(item);
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(CUSTOMISE_EVENT, heard);
  });

  it("does not offer Customise while the layout cannot be read", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2), errors: { dashboard: 500 } }, "/overview");
    await openMenu();
    await waitFor(async () =>
      expect(await screen.findByRole("menuitem", { name: i18n.t("dashboard.customise") })).toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("asks the fleet order dialog to open from Arrange", async () => {
    const heard = vi.fn();
    window.addEventListener(FLEET_ORDER_EVENT, heard);
    renderWithProviders(<DashboardMenu />, { status: status(2) }, "/overview");
    await openMenu();
    await userEvent.click(await screen.findByRole("menuitem", { name: i18n.t("fleet-order.open") }));
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(FLEET_ORDER_EVENT, heard);
  });

  it("disables Arrange while there is nothing to order", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(1) }, "/overview");
    await openMenu();
    expect(await screen.findByRole("menuitem", { name: i18n.t("fleet-order.open") })).toHaveAttribute("aria-disabled", "true");
  });
});

describe("DashboardMenu — the named dashboards", () => {
  const entry = (id: string, name: string, home = false) => ({ id, name, home, isDefault: id === "default", updatedAt: "2026-08-21T10:00:00.000Z" });
  const two = [entry("default", "Overview", true), entry("ops", "Ops")];
  const heardCommands = () => {
    const heard: unknown[] = [];
    const listener = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener("isitdown:dashboard-command", listener);
    return { heard, stop: () => window.removeEventListener("isitdown:dashboard-command", listener) };
  };
  const openFor = async (name: string) => {
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("dashboards.menu", { name }) }));
  };

  it("names the open dashboard once there are several, with a home pill on the home one", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2), dashboards: two }, "/overview");
    await openFor("Overview");
    expect(screen.getByText(i18n.t("dashboards.home"))).toBeInTheDocument();
    expect(screen.getByText("Overview", { selector: "span.truncate" })).toBeInTheDocument();
  });

  it("follows the dashboard named in the address, which is not the home", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2), dashboards: two }, "/overview/:dashboardId", "/overview/ops");
    await openFor("Ops");
    expect(screen.queryByText(i18n.t("dashboards.home"))).toBeNull();
    const item = await screen.findByRole("menuitem", { name: new RegExp(i18n.t("dashboards.action.make-home")) });
    expect(item).not.toHaveAttribute("aria-disabled", "true");
  });

  it("renders no menu when the dashboards list cannot be read", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2), errors: { dashboards: 500 } }, "/overview");
    // Nothing is known about the default's name, so the menu stays out of the way.
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /Overview/ })).toBeNull();
  });

  it("with a single dashboard, leaves the name out and cannot delete the last one", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2) }, "/overview");
    await openMenu();
    expect(screen.queryByText(i18n.t("dashboards.home"))).toBeNull();
    const del = await screen.findByRole("menuitem", { name: new RegExp(i18n.t("dashboards.action.delete")) });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(i18n.t("dashboards.is-last"))).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: new RegExp(i18n.t("dashboards.action.make-home")) })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(i18n.t("dashboards.already-home"))).toBeInTheDocument();
  });

  it.each([
    ["dashboards.action.new", { kind: "create", from: "ops" }],
    ["dashboards.action.import", { kind: "import" }],
    ["dashboards.action.rename", { kind: "rename", id: "ops" }],
    ["dashboards.action.duplicate", { kind: "duplicate", id: "ops" }],
    ["dashboards.action.make-home", { kind: "home", id: "ops" }],
    ["dashboards.action.delete", { kind: "delete", id: "ops" }],
  ])("%s asks the shell for %j", async (key, command) => {
    const { heard, stop } = heardCommands();
    renderWithProviders(<DashboardMenu />, { status: status(2), dashboards: two }, "/overview/:dashboardId", "/overview/ops");
    await openFor("Ops");
    await userEvent.click(await screen.findByRole("menuitem", { name: new RegExp(i18n.t(key)) }));
    expect(heard).toEqual([command]);
    stop();
  });

  it("links Export to the dashboard's own file", async () => {
    renderWithProviders(<DashboardMenu />, { status: status(2), dashboards: two }, "/overview/:dashboardId", "/overview/ops");
    await openFor("Ops");
    const link = await screen.findByRole("menuitem", { name: i18n.t("dashboards.action.export") });
    expect(link.getAttribute("href")).toContain("ops");
    expect(link).toHaveAttribute("download");
  });

  it("at the dashboard ceiling, says so and stops offering new, import and duplicate", async () => {
    const many = Array.from({ length: 20 }, (_, i) => entry(i === 0 ? "default" : `d${i}`, i === 0 ? "Overview" : `D${i}`, i === 0));
    renderWithProviders(<DashboardMenu />, { status: status(2), dashboards: many }, "/overview");
    await openFor("Overview");
    expect(await screen.findByText(i18n.t("dashboards.full", { max: 20 }))).toBeInTheDocument();
    for (const key of ["dashboards.action.new", "dashboards.action.import", "dashboards.action.duplicate"]) {
      expect(screen.getByRole("menuitem", { name: new RegExp(i18n.t(key)) })).toHaveAttribute("aria-disabled", "true");
    }
  });
});
