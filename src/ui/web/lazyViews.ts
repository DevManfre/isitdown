import { lazy, type ComponentType } from "react";

/**
 * Roadmap 8.4. Every view but the Overview arrives as its own chunk, loaded
 * the first time it is shown — or earlier, the moment a link to it is hovered
 * or focused, so the switch itself is still instant.
 *
 * The Overview stays in the entry chunk: it is where `#/` lands, so splitting
 * it would only move its bytes behind a second request on every cold load.
 */
type Loader = () => Promise<ComponentType>;

export function view(load: Loader) {
  let pending: Promise<ComponentType> | undefined;
  // One promise for the hover and the render, so a prefetched chunk is never
  // asked for twice and a failed one can be retried on the next attempt.
  const once = (): Promise<ComponentType> => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  return { Component: lazy(() => once().then((component) => ({ default: component }))), preload: once };
}

export const Providers = view(() => import("./views/Providers.tsx").then((m) => m.Providers));
export const ProviderDetail = view(() => import("./views/ProviderDetail.tsx").then((m) => m.ProviderDetail));
export const Components = view(() => import("./views/Components.tsx").then((m) => m.Components));
export const Incidents = view(() => import("./views/Incidents.tsx").then((m) => m.Incidents));
export const IncidentDetail = view(() => import("./views/IncidentDetail.tsx").then((m) => m.IncidentDetail));
export const History = view(() => import("./views/History.tsx").then((m) => m.History));
export const DeliveryLog = view(() => import("./views/DeliveryLog.tsx").then((m) => m.DeliveryLog));
export const Settings = view(() => import("./views/Settings.tsx").then((m) => m.Settings));
export const Wallboard = view(() => import("./views/Wallboard.tsx").then((m) => m.Wallboard));

/**
 * The first path segment of a hash link (`#/incidents/github/i1` → the
 * incidents views) to what it will need. A detail page's chunk is warmed with
 * its list's, since a link to either is usually one click from the other.
 */
const BY_SEGMENT: Record<string, (() => Promise<ComponentType>)[]> = {
  providers: [Providers.preload, ProviderDetail.preload],
  components: [Components.preload],
  incidents: [Incidents.preload, IncidentDetail.preload],
  history: [History.preload],
  "delivery-log": [DeliveryLog.preload],
  settings: [Settings.preload],
  wallboard: [Wallboard.preload],
};

/** Warms the chunk behind a dashboard link; anything else is ignored. */
export function preloadFor(href: string): void {
  const segment = /^#\/([^/?#]+)/.exec(href)?.[1];
  for (const preload of segment === undefined ? [] : (BY_SEGMENT[segment] ?? [])) {
    // A prefetch that fails costs nothing: the render asks again and its
    // boundary shows the error.
    preload().catch(() => undefined);
  }
}

/**
 * One listener for every link on the page — rail, tab bar, palette results,
 * drill-downs — rather than a handler on each.
 */
export function prefetchOnIntent(root: Document = document): () => void {
  const onIntent = (event: Event): void => {
    const link = (event.target as Element | null)?.closest?.("a[href^='#/']");
    if (link !== null && link !== undefined) preloadFor(link.getAttribute("href") ?? "");
  };
  root.addEventListener("pointerover", onIntent, { passive: true });
  root.addEventListener("focusin", onIntent);
  return () => {
    root.removeEventListener("pointerover", onIntent);
    root.removeEventListener("focusin", onIntent);
  };
}
