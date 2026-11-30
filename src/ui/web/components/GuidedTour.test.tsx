import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { GuidedTour, startGuidedTour } from "./GuidedTour.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const preferences = { theme: "system", uiLocale: "en", notificationLocale: "en", mapView: "off", density: "comfortable", timeZone: "auto", lastSeenAt: null, wizardDone: false, tourSeen: false };

/** jsdom lays nothing out, so an anchor needs a size to count as drawn. */
const anchor = (name: string, rect: Partial<DOMRect> = {}): void => {
  const element = document.createElement("div");
  element.dataset["tour"] = name;
  element.getBoundingClientRect = () => ({ width: 100, height: 40, top: 10, left: 10, right: 110, bottom: 50, x: 10, y: 10, toJSON: () => ({}), ...rect });
  document.body.append(element);
};

describe("GuidedTour — roadmap 4.6", () => {
  it("does not start by itself before the wizard has handed over", () => {
    anchor("rail");
    renderWithProviders(<GuidedTour />, { preferences });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("runs from the review button, one sentence per step, and can be skipped", async () => {
    const user = userEvent.setup();
    anchor("rail");
    anchor("nav-incidents");
    renderWithProviders(<GuidedTour />, { preferences });

    act(() => startGuidedTour());
    expect(await screen.findByText(i18n.t("tour.rail"))).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("tour.skip") }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls.some((call) => String(call[0]) === "/api/preferences" && String((call[1] as RequestInit).body).includes("tourSeen"))).toBe(true);
  });

  it("skips a step whose anchor is not on the page", async () => {
    anchor("rail");
    anchor("nav-incidents");
    const user = userEvent.setup();
    // On the Overview already, so the missing tile is skipped rather than
    // navigated to — leaving the route would unmount this test's only element.
    renderWithProviders(<GuidedTour />, { preferences }, "/overview");
    act(() => startGuidedTour());
    await screen.findByText(i18n.t("tour.rail"));

    await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));

    expect(await screen.findByText(i18n.t("tour.incidents"), {}, { timeout: 2000 })).toBeInTheDocument();
  });

  const ALL = ["rail", "tile", "nav-incidents", "nav-deliveryLog", "nav-settings", "search"];
  const sentinel = () => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;

  it("starts by itself once, after the wizard has handed over", async () => {
    anchor("rail");
    renderWithProviders(<GuidedTour />, { preferences: { ...preferences, wizardDone: true } });
    expect(await screen.findByText(i18n.t("tour.rail"))).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleName(i18n.t("tour.label", { step: 1, total: 6 }));
  });

  it("walks back and forth, and the last step says Done and marks the tour seen", async () => {
    const user = userEvent.setup();
    ALL.forEach((name) => anchor(name));
    renderWithProviders(<GuidedTour />, { preferences }, "/overview");
    act(() => startGuidedTour());
    await screen.findByText(i18n.t("tour.rail"));
    expect(screen.queryByRole("button", { name: i18n.t("action.previous-step") })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));
    expect(await screen.findByText(i18n.t("tour.tile"))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: i18n.t("action.previous-step") }));
    expect(await screen.findByText(i18n.t("tour.rail"))).toBeInTheDocument();

    for (const key of ["tour.tile", "tour.incidents", "tour.delivery-log", "tour.settings", "tour.palette"]) {
      await user.click(screen.getByRole("button", { name: i18n.t("action.continue") }));
      expect(await screen.findByText(i18n.t(key))).toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: i18n.t("tour.done") }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sentinel().some((call) => String((call[1] as RequestInit | undefined)?.body ?? "").includes("tourSeen"))).toBe(true);
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    anchor("rail");
    renderWithProviders(<GuidedTour />, { preferences });
    act(() => startGuidedTour());
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("places the card under an anchor that has no room to its right, and follows a resize", async () => {
    anchor("rail", { left: 900, right: 1000, top: 20, bottom: 60 });
    renderWithProviders(<GuidedTour />, { preferences });
    act(() => startGuidedTour());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.style.top).toBe("72px");
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("ends the tour when the last remaining anchor is missing too", async () => {
    anchor("search");
    renderWithProviders(<GuidedTour />, { preferences }, "/overview");
    act(() => startGuidedTour());
    // Steps with no anchor are skipped one by one until the search step shows.
    expect(await screen.findByText(i18n.t("tour.palette"), {}, { timeout: 5000 })).toBeInTheDocument();
    document.querySelector("[data-tour]")?.remove();
    await vi.waitFor(() => expect(sentinel().some((call) => String((call[1] as RequestInit | undefined)?.body ?? "").includes("tourSeen"))).toBe(true), { timeout: 2000 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sentinel().some((call) => String((call[1] as RequestInit | undefined)?.body ?? "").includes("tourSeen"))).toBe(true);
  }, 15000);
});
