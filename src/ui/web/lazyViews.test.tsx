import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { prefetchOnIntent, preloadFor, view } from "./lazyViews.ts";

// Each view module records that it was evaluated — the one trace a chunk being
// fetched leaves in a test. A module is evaluated on its first import only, and
// the mock registry outlives `vi.resetModules`, so every view below is touched
// for the first time by exactly one test.
const loaded = vi.hoisted(() => new Set<string>());
const stub = (name: string) => {
  loaded.add(name);
  return { [name]: () => <p>{name}</p> }; // i18n-ignore
};

vi.mock("./views/Providers.tsx", () => stub("Providers"));
vi.mock("./views/ProviderDetail.tsx", () => stub("ProviderDetail"));
vi.mock("./views/Components.tsx", () => stub("Components"));
vi.mock("./views/Incidents.tsx", () => stub("Incidents"));
vi.mock("./views/IncidentDetail.tsx", () => stub("IncidentDetail"));
vi.mock("./views/History.tsx", () => stub("History"));
vi.mock("./views/DeliveryLog.tsx", () => stub("DeliveryLog"));
vi.mock("./views/Settings.tsx", () => stub("Settings"));
vi.mock("./views/Wallboard.tsx", () => stub("Wallboard"));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("lazy views (roadmap 8.4)", () => {
  it("loads nothing until a view is asked for", async () => {
    await settle();
    expect(loaded.size).toBe(0);
  });

  it("ignores the Overview, unknown routes and links that leave the dashboard", async () => {
    for (const href of ["#/overview", "#/nowhere", "https://example.com/#/settings", ""]) preloadFor(href);
    await settle();
    expect(loaded.size).toBe(0);
  });

  it("warms a list view and its detail page from either one's link", async () => {
    preloadFor("#/incidents/github/i1");
    await settle();
    expect(loaded.has("Incidents")).toBe(true);
    expect(loaded.has("IncidentDetail")).toBe(true);
  });

  it.each([
    ["#/providers", ["Providers", "ProviderDetail"]],
    ["#/components", ["Components"]],
    ["#/delivery-log?channel=slack", ["DeliveryLog"]],
    ["#/wallboard", ["Wallboard"]],
  ])("%s warms %j", async (href, views) => {
    preloadFor(href);
    await settle();
    for (const name of views) expect(loaded.has(name)).toBe(true);
  });

  it("a hover on a link warms its view, a hover elsewhere nothing, and a removed listener stops", async () => {
    document.body.innerHTML = `<a href="#/settings/engine"><span>s</span></a><button>b</button>`;
    const span = document.querySelector("span");
    const button = document.querySelector("button");

    prefetchOnIntent()();
    span?.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await settle();
    expect(loaded.has("Settings")).toBe(false);

    const stop = prefetchOnIntent();
    button?.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await settle();
    expect(loaded.has("Settings")).toBe(false);

    span?.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await settle();
    stop();
    expect(loaded.has("Settings")).toBe(true);
    document.body.innerHTML = "";
  });

  it("focusing a link warms its view too — the keyboard's hover", async () => {
    document.body.innerHTML = `<a href="#/history">h</a>`;
    const stop = prefetchOnIntent();
    document.querySelector("a")?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await settle();
    stop();
    expect(loaded.has("History")).toBe(true);
    document.body.innerHTML = "";
  });

  it("a prefetched view and its render share one load", async () => {
    const Page = () => <p>page</p>; // i18n-ignore
    const load = vi.fn(async () => Page);
    const lazyPage = view(load);

    await lazyPage.preload();
    await lazyPage.preload();
    render(
      <Suspense fallback={null}>
        <lazyPage.Component />
      </Suspense>,
    );

    expect(await screen.findByText("page")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("a chunk that failed to load is asked for again on the next attempt, not remembered as failed", async () => {
    const Page = () => <p>page</p>; // i18n-ignore
    const load = vi.fn<() => Promise<typeof Page>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(Page);
    const lazyPage = view(load);

    await expect(lazyPage.preload()).rejects.toThrow("offline");
    await expect(lazyPage.preload()).resolves.toBe(Page);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
