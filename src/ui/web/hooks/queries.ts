import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type Query,
} from "@tanstack/react-query";
import * as api from "@/lib/api.ts";
import type { HistoryWindow } from "@/lib/api.ts";
import {
  LIVE_REFRESH_MS,
  msUntilNextPoll,
  REFRESH_MS,
  statusRefetchDelay,
} from "@/lib/statusRefetch.ts";
import type { BackupSchedule, DashboardResponse, LatencyRange, RemovedDashboard, StatusResponse } from "@/lib/types.ts";
import { DEFAULT_LAYOUT, type DashboardLayout } from "../../dashboardLayout.ts";
import { useBusy } from "./useBusy.tsx";
import { useLive } from "./useLive.tsx";

/**
 * `["status"]` refetches on the countdown rather than on the flat idle rhythm:
 * it is the one query whose payload says when it will next change, and the
 * header's countdown has nothing to show between the deadline passing and the
 * next read landing. Every other query below keeps the flat interval.
 *
 * It is also the one query the busy gate must not cover. `useBusy` is there so
 * a refetch cannot overwrite a form under the operator — and every form reads
 * `["config"]`. `["status"]` feeds read-only chrome, so holding it protects
 * nothing and strands the countdown at "0s" for as long as a field keeps
 * focus: a dashboard that looks stopped while the server polls on time.
 */
const statusRefetchInterval = (query: Query<StatusResponse>): number =>
  statusRefetchDelay(
    msUntilNextPoll(query.state.data, query.state.dataUpdatedAt, Date.now()),
  );

/**
 * How often a query asks on its own: never while the operator is mid-edit, a
 * slow fallback while the event stream is pushing (`LiveProvider` invalidates
 * on each cycle, so the timer is only there in case the stream dies quietly),
 * and the idle rhythm otherwise.
 */
const idleInterval = (busy: boolean, live: boolean): number | false =>
  busy ? false : live ? LIVE_REFRESH_MS : REFRESH_MS;

export function useStatus() {
  const live = useLive();
  return useQuery({
    queryKey: ["status"],
    queryFn: api.getStatus,
    // The deadline-driven rhythm exists to close the gap between a cycle
    // finishing and the dashboard hearing about it. A connected stream closes
    // it properly, so the timer steps back to being a safety net.
    refetchInterval: live ? LIVE_REFRESH_MS : statusRefetchInterval,
  });
}

/**
 * Same cache entry as {@link useStatus} (`["status"]`), but never throws.
 *
 * `Rail`, `Header` and `PollIndicator` render as siblings of the current
 * view's `<Outlet/>` in `App.tsx`, not as its descendants — so a plain
 * `useStatus()` there would throw under the app's global `throwOnError`
 * predicate right alongside the view, and that throw escapes past the
 * nested error boundary meant to catch a failed *view*, taking the whole
 * shell down with it (including the rail, which should stay standing while
 * a view shows its own error). Chrome components read status through this
 * hook instead, so only the view itself can trip that boundary; the chrome
 * degrades to `data === undefined` exactly like a still-loading query,
 * which every chrome consumer already renders gracefully (no badge, no
 * countdown) — see `app.js`'s `badgeFor()` in the vanilla dashboard for the
 * same graceful-degradation contract this mirrors.
 */
export function useStatusChrome() {
  const live = useLive();
  return useQuery({
    queryKey: ["status"],
    queryFn: api.getStatus,
    refetchInterval: live ? LIVE_REFRESH_MS : statusRefetchInterval,
    throwOnError: false,
  });
}

export function useConfig() {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["config"],
    queryFn: api.getConfig,
    refetchInterval: idleInterval(busy, live),
  });
}

/**
 * Same cache entry as {@link useConfig} (`["config"]`), but never throws.
 *
 * Same reason as {@link useStatusChrome}: `Rail` reads config directly for
 * its own chrome (the notifier-channel list), as a sibling of the current
 * view's `<Outlet/>` in `App.tsx`. A throw from `useConfig()` there would
 * escape past the view's error boundary and take the whole shell down.
 * Degrading to `data === undefined` lets `Rail` fall back to its existing
 * `config?.channels ?? []`, matching vanilla's own `state.config?.channels
 * ?? []` — an empty notifier section, not a broken one.
 */
export function useConfigChrome() {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["config"],
    queryFn: api.getConfig,
    refetchInterval: idleInterval(busy, live),
    throwOnError: false,
  });
}

/**
 * Every query below polls on the same busy-gated interval as `useStatus` and
 * `useConfig`, so the view an operator is actually looking at keeps up with the
 * server's own polling instead of freezing at whatever it loaded with.
 *
 * Vanilla got this for free: its 30s tick re-rendered the current view, which
 * re-fetched that view's data. The React port wired `refetchInterval` onto the
 * status and config queries only, so an operator sitting on Incidents watched
 * the rail badge tick to "1 open incident" while the list beside it stayed
 * empty indefinitely.
 *
 * The interval is per-query rather than an invalidation of these keys whenever
 * `["status"]` moves, for three reasons: it is the one mechanism already in the
 * file, so there is a single rule to reason about; it covers data that changes
 * without the status fingerprint changing at all (a notification row is written
 * by the notifier, and history buckets grow on every poll, whether or not any
 * provider's status moved); and it honours `useBusy`, which a cache
 * invalidation fired from a status change would bypass and refetch out from
 * under an operator mid-edit.
 *
 * TanStack only polls *mounted* queries, and `refetchIntervalInBackground`
 * stays at its default `false`, so this costs nothing for a view nobody is
 * looking at or a tab nobody has in front of them.
 */
export const useHistory = (window: HistoryWindow) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    // The range is part of the key, not just the span: two different ranges can
    // be the same number of days and are not the same answer.
    queryKey: ["history", window.days, window.range ?? null, null],
    queryFn: () => api.getHistory(window),
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * One provider's own history, for the History view's detail drawer. Never
 * throws — and the asymmetry with {@link useHistory} above is the point.
 *
 * Same shape of reasoning as {@link useStatusChrome} and
 * {@link useComponentHistory}, one endpoint up. This query mounts in the same
 * React tree as the summary that drew the page, so under the client's default
 * `throwOnError` (`queryClient.ts`: throw when there is nothing to show yet) a
 * 500 on the *first* open of one drawer throws during render, reaches
 * routes.tsx's `errorElement`, and replaces the trend chart, the month columns
 * and the whole provider list with `ViewError` — a page destroyed by a detail
 * nobody had looked at a moment earlier.
 *
 * `useHistory` must keep throwing: an initial-load failure of the page's own
 * data is exactly what that boundary exists for. A drawer's detail is not the
 * page's data. That distinction is a property of these two queries, not of the
 * call sites that happen to use them today, so it lives here rather than as a
 * `throwOnError` override in `ProviderHistoryDrawer.tsx` — and `provider` is
 * off `useHistory` entirely, so there is no second, throwing way to ask for one
 * provider's history.
 *
 * `enabled` is what makes "no provider, no request" a property of the hook too:
 * the drawer mounts closed, with `provider === null`, and must not fetch for a
 * provider nobody opened.
 */
export const useProviderHistory = (
  provider: string | null,
  window: HistoryWindow,
) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["history", window.days, window.range ?? null, provider],
    queryFn: () => api.getHistory(window, provider ?? undefined),
    throwOnError: false,
    enabled: provider !== null,
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * A year of day cells for one provider — roadmap 5.20. Mounts with the drawer
 * like `useProviderHistory`, so nothing is fetched for a provider nobody
 * opened, and never throws for the same reason: a missing calendar must not
 * take down the drawer that opened it.
 *
 * No `refetchInterval`: a day cell only changes as the day it covers is polled,
 * and the same cycle already refreshes the bar row above it through the shared
 * `["history"]` invalidation.
 */
export const useProviderCalendar = (provider: string | null) =>
  useQuery({
    queryKey: ["history", "calendar", provider],
    queryFn: () => api.getProviderCalendar(provider ?? ""),
    throwOnError: false,
    enabled: provider !== null,
  });

/**
 * Monthly targets and error budgets — roadmap 4.13.
 *
 * Never throws: a provider page whose budget card cannot load should lose the
 * card, not the page. No `refetchInterval` either — a budget moves by a minute
 * per poll at worst, and the cycle's own `["history"]` invalidation already
 * brings it back.
 */
export const useSla = () =>
  useQuery({ queryKey: ["sla"], queryFn: api.getSla, throwOnError: false });

/**
 * Status-page accuracy — roadmap 8.1. Never throws, for the same reason the
 * budget query does not: the provider's own history has already rendered, and
 * a card about how honest the vendor's page is must not take the page down
 * with it when it fails to load.
 */
/**
 * Provider push subscription — roadmap 1.2. Never throws, like the other cards
 * on the provider page: a helper for subscribing a webhook must not take the
 * provider's history down with it.
 */
export const useProviderPush = () =>
  useQuery({
    queryKey: ["provider-push"],
    queryFn: api.getProviderPush,
    throwOnError: false,
  });

export const useTrust = (days: number) =>
  useQuery({
    queryKey: ["trust", days],
    queryFn: () => api.getTrust(days),
    throwOnError: false,
  });

/**
 * Never throws. Vanilla's own reasoning (`history.js:70-82`): "the provider's
 * own uptime figures already rendered; a missing component breakdown is not
 * worth surfacing as a page-level error." `History`'s per-provider row (and
 * its month columns and export button) must survive a component-history
 * fetch failure for one provider intact — that isolation is a property of
 * this query, not of the one call site that happens to use it today, so it
 * lives here rather than as a `throwOnError` override in `History.tsx`.
 */
export const useComponentHistory = (provider: string, days: number) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["history", "components", provider, days],
    queryFn: () => api.getComponentHistory(provider, days),
    throwOnError: false,
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * One page of the incident list. `keepPreviousData` is what makes the pager
 * usable: without it, every page change unmounts the rows for the length of a
 * request and the list flashes its empty state between pages.
 */
/**
 * The palette's text search (roadmap 4.15). Off below two characters, matching
 * the server, which answers a shorter one with three empty lists; the previous
 * answer stays on screen while the next keystroke's is in flight, so the groups
 * do not flash away between letters.
 */
export const useSearch = (text: string) =>
  useQuery({
    queryKey: ["search", text],
    queryFn: () => api.search(text),
    enabled: text.length >= 2,
    placeholderData: keepPreviousData,
  });

/** Every incident of a window, for the Gantt (roadmap 4.12): one request, not a paged list. */
export const useIncidentTimeline = (days: number) =>
  useQuery({
    queryKey: ["incident-timeline", days],
    queryFn: () => api.getIncidentTimeline(days),
    placeholderData: keepPreviousData,
  });

export const useIncidents = (query: api.IncidentListQuery = {}) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: [
      "incidents",
      query.provider ?? null,
      query.state ?? "all",
      query.q ?? "",
      query.days ?? null,
      query.page ?? 1,
      query.pageSize ?? null,
    ],
    queryFn: () => api.getIncidents(query),
    placeholderData: keepPreviousData,
    refetchInterval: idleInterval(busy, live),
  });
};

export const useIncident = (providerId: string, incidentId: string) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["incident", providerId, incidentId],
    queryFn: () => api.getIncident(providerId, incidentId),
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * What each channel would say about one invented transition — roadmap 14.1.
 *
 * `enabled` rather than always on: nothing here is worth a request on a
 * Settings page nobody has opened the dialog on. No polling either — the answer
 * changes when the operator changes a channel, not on a timer.
 */
export const useMessagePreview = (kind: string, enabled: boolean) =>
  useQuery({
    queryKey: ["message-preview", kind],
    queryFn: () => api.getMessagePreview(kind),
    enabled,
  });

/**
 * The fire drill — roadmap 15.10. Re-read every 15 s while one runs, so the
 * "who it reached" counts and the countdown's end follow the sends; not at all
 * otherwise, since nothing changes a finished drill.
 */
export const useFireDrill = () =>
  useQuery({
    queryKey: ["fire-drill"],
    queryFn: api.getFireDrill,
    // Never thrown: the banner reads this on every view, and a drill endpoint
    // that fails must not take the view down with it. The Settings row shows
    // its own error.
    throwOnError: false,
    // Every minute otherwise: a drill started from another tab, or through the
    // API, still raises the banner on this one.
    refetchInterval: (query) =>
      query.state.data?.drill != null && query.state.data.drill.endedAt === null ? 15_000 : 60_000,
  });

/** Start and end a drill; both refresh the drill and the delivery log. */
export function useFireDrillActions() {
  const client = useQueryClient();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["fire-drill"] }),
      client.invalidateQueries({ queryKey: ["notifications"] }),
      client.invalidateQueries({ queryKey: ["delivery-log"] }),
    ]);
  return {
    start: useMutation({
      mutationFn: ({ providerId, minutes }: { providerId: string; minutes: number }) =>
        api.startFireDrill(providerId, minutes),
      onSettled: refresh,
    }),
    end: useMutation({ mutationFn: (id: number) => api.endFireDrill(id), onSettled: refresh }),
  };
}

/**
 * Supplier reliability and the weekday-hour grid — roadmap 12.2 and 12.3.
 *
 * One query for both, because the server answers both from one walk of the
 * incident table and the two are drawn on the same screen.
 */
/** Which providers break together — roadmap 2.10. */
export const useCoincidence = (days: number) =>
  useQuery({
    queryKey: ["coincidence", days],
    queryFn: () => api.getCoincidence(days),
  });

/**
 * Response-time percentiles for one provider (roadmap 4.14). The previous
 * provider's chart stays up while the next one loads, so switching the picker
 * does not flash the card back to a skeleton.
 */
export const useLatency = (provider: string, range: LatencyRange) =>
  useQuery({
    queryKey: ["latency", provider, range],
    queryFn: () => api.getLatency(provider, range),
    placeholderData: keepPreviousData,
  });

export const useReliability = (days: number) =>
  useQuery({
    queryKey: ["reliability", days],
    queryFn: () => api.getReliability(days),
  });

export const useIncidentWords = (days: number) =>
  useQuery({
    queryKey: ["reliability-words", days],
    queryFn: () => api.getIncidentWords(days),
  });

/**
 * The operator's own timeline markers over a window — roadmap 12.1.
 *
 * Its own query rather than a field on `useHistory`: a marker changes when
 * somebody writes one, history changes when the poller runs, and sharing a key
 * would make every added marker re-fetch ninety days of buckets. No polling for
 * the same reason — nothing but this browser writes them.
 */
export const useAnnotations = (window: HistoryWindow) =>
  useQuery({
    queryKey: ["annotations", window.days, window.range ?? null],
    queryFn: () => api.getAnnotations(window),
  });

/** Writing and removing one. Both invalidate every window, since a marker written
 * on one window is on the others too. */
export function useAnnotationEdits() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["annotations"] });
  return {
    add: useMutation({
      mutationFn: (input: Parameters<typeof api.addAnnotation>[0]) =>
        api.addAnnotation(input),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api.deleteAnnotation(id),
      onSuccess: refresh,
    }),
  };
}

/**
 * Adding and removing an operator's notes on one incident (roadmap 5.3). Both
 * invalidate that incident's own query, which is where the notes are served
 * from — there is no second endpoint to keep in step.
 */
export function useIncidentNotes(providerId: string, incidentId: string) {
  const client = useQueryClient();
  const refresh = () =>
    client.invalidateQueries({
      queryKey: ["incident", providerId, incidentId],
    });
  return {
    add: useMutation({
      mutationFn: (body: string) =>
        api.addIncidentNote(providerId, incidentId, body),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) =>
        api.deleteIncidentNote(providerId, incidentId, id),
      onSuccess: refresh,
    }),
  };
}

/** Following one incident (roadmap 3.6); refreshes that incident's own query. */
export function useIncidentFollow(providerId: string, incidentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (followed: boolean) => api.setIncidentFollowed(providerId, incidentId, followed),
    onSuccess: () => client.invalidateQueries({ queryKey: ["incident", providerId, incidentId] }),
  });
}

/** Newest first by `startsAt`, scoped to enabled providers server-side. */
export const useMaintenances = (query: api.MaintenanceListQuery = {}) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: [
      "maintenances",
      query.provider ?? null,
      query.days ?? null,
      query.limit ?? null,
      query.includeUpcoming ?? null,
    ],
    queryFn: () => api.getMaintenances(query),
    refetchInterval: idleInterval(busy, live),
  });
};

export const useNotifications = (limit = 20) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["notifications", limit],
    queryFn: () => api.getNotifications(limit),
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * The delivery log's page. Keyed on every part of the query, so changing the
 * filter or the page re-requests rather than re-slicing what is loaded — the
 * server is the only thing that can see past the page.
 */
export const useDeliveryLog = (query: api.DeliveryLogQuery = {}) => {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: [
      "delivery-log",
      query.state ?? "all",
      query.channel ?? "",
      query.page ?? 1,
      query.pageSize ?? null,
    ],
    queryFn: () => api.getDeliveryLog(query),
    refetchInterval: idleInterval(busy, live),
  });
};

/**
 * The Overview's geographic card.
 *
 * `enabled` is the stored `mapView` preference being anything but `off`: the
 * card is not merely hidden when the operator has not asked for it, the request
 * is never issued. Never throws, for the same reason the chrome hooks do not —
 * a failed map must show its own error inside the card, not replace the
 * Overview with one.
 */
/** When each heartbeat last pinged — the heartbeats widget's clock. */
export function useHeartbeats() {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["heartbeats"],
    queryFn: api.getHeartbeats,
    refetchInterval: idleInterval(busy, live),
  });
}

/**
 * The Overview's widget layout — roadmap 4.1. Never throws: a dashboard whose
 * layout cannot be fetched still draws, as the default. The placeholder is the
 * same default the server answers for an install nobody customised, so the
 * first paint is the right one and there is no second skeleton.
 */
export function useDashboard(id: string | undefined) {
  const busy = useBusy();
  const live = useLive();
  // `undefined` is "home, not known yet": the query waits for the list rather
  // than guessing `default`, which an operator may have deleted.
  return useQuery({
    queryKey: ["dashboard", id],
    queryFn: () => api.getDashboard(id as string),
    enabled: id !== undefined,
    placeholderData: { id: id ?? "", name: "", layout: DEFAULT_LAYOUT, isDefault: true, updatedAt: "" },
    refetchInterval: idleInterval(busy, live),
    throwOnError: false,
  });
}

/** Every named dashboard, in the rail's order — roadmap 4.2. */
export function useDashboards() {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["dashboards"],
    queryFn: api.listDashboards,
    refetchInterval: idleInterval(busy, live),
    throwOnError: false,
  });
}

/**
 * Create, rename, make home, delete, undo and import — roadmap 4.2. Each one
 * refreshes the list, and the ones that answer a dashboard also put it in its
 * own cache, so the page they navigate to draws without a second fetch.
 */
export function useDashboardAdmin() {
  const client = useQueryClient();
  const settle = (dashboard?: DashboardResponse) => {
    if (dashboard !== undefined) client.setQueryData(["dashboard", dashboard.id], dashboard);
    void client.invalidateQueries({ queryKey: ["dashboards"] });
  };
  return {
    create: useMutation({
      mutationFn: ({ name, layout }: { name: string; layout?: DashboardLayout | undefined }) =>
        api.createDashboard(name, layout),
      onSuccess: settle,
    }),
    rename: useMutation({
      mutationFn: ({ id, name }: { id: string; name: string }) => api.patchDashboard(id, { name }),
      onSuccess: settle,
    }),
    makeHome: useMutation({
      mutationFn: (id: string) => api.patchDashboard(id, { home: true }),
      // Home moved off another dashboard too, whose cached copy now says otherwise.
      onSuccess: (dashboard) => {
        void client.invalidateQueries({ queryKey: ["dashboard"] });
        settle(dashboard);
      },
    }),
    remove: useMutation({
      mutationFn: api.deleteDashboard,
      onSuccess: (removed) => {
        client.removeQueries({ queryKey: ["dashboard", removed.id] });
        void client.invalidateQueries({ queryKey: ["dashboard"] });
        settle();
      },
    }),
    restore: useMutation({
      mutationFn: (removed: RemovedDashboard) => api.restoreDashboard(removed),
      onSuccess: (dashboard) => {
        void client.invalidateQueries({ queryKey: ["dashboard"] });
        settle(dashboard);
      },
    }),
    import: useMutation({ mutationFn: api.importDashboard, onSuccess: settle }),
  };
}

/**
 * Save and reset for the Overview's layout. Both write the answer straight into
 * the `["dashboard", id]` cache, so leaving edit mode shows the saved layout on
 * the very next render instead of flashing the old one until a refetch lands.
 */
export function useDashboardMutations(id: string) {
  const client = useQueryClient();
  const keep = (dashboard: DashboardResponse) => client.setQueryData(["dashboard", id], dashboard);
  return {
    save: useMutation({
      mutationFn: ({ layout, updatedAt }: { layout: DashboardLayout; updatedAt: string }) =>
        api.putDashboard(id, layout, updatedAt),
      onSuccess: (result) => {
        if (result.kind === "saved") keep(result.dashboard);
      },
    }),
    reset: useMutation({ mutationFn: () => api.resetDashboard(id), onSuccess: keep }),
  };
}

export function useMap(enabled: boolean) {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["map"],
    queryFn: api.getMap,
    enabled,
    refetchInterval: idleInterval(busy, live),
    throwOnError: false,
  });
}

/**
 * The stored preferences, read once at startup by `usePreferenceSync` so a
 * fresh browser starts where the operator left off (design spec §7.4).
 *
 * Never throws. `usePreferenceSync` is mounted in the app shell, above every
 * view's error boundary, so under the client's throwing default a server that
 * is not answering yet would take down the whole dashboard rather than one
 * view. Vanilla said the same thing in a comment: "defaults are fine if the
 * server is not answering yet" (app.js's `start()`).
 */
export const usePreferences = () =>
  useQuery({
    queryKey: ["preferences"],
    queryFn: api.getPreferences,
    throwOnError: false,
  });

/**
 * What removing a provider would delete, read while the confirmation is open.
 *
 * `enabled` is the dialog being open: closed, the request is never issued —
 * there is no point counting rows for a button nobody pressed. Never throws,
 * and the dialog stays usable without it: a confirmation that a count query
 * can block is a worse footgun than the one it documents.
 */
export const useServiceImpact = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: ["service-impact", id],
    queryFn: () => api.getServiceImpact(id),
    enabled,
    throwOnError: false,
  });

/** Everything a write can invalidate. A config write moves the status grid too. */
const WRITE_KEYS = [
  ["status"],
  ["config"],
  ["history"],
  // A declared dependency turns a proposed pair into a declared one.
  ["coincidence"],
  ["incidents"],
  ["incident"],
  ["notifications"],
  ["maintenances"],
  // A poll interval or a provider added changes how many samples a day the
  // retention cost is projected from.
  ["storage"],
  // A provider switched back on, a channel tested or retention changed each
  // move a line of the installation checklist (roadmap 5.15, 5.16).
  ["install-health"],
  // Accepting a catalog proposal is a service edit (roadmap 2.2).
  ["catalog-proposals"],
];

function useInvalidateAll() {
  const client = useQueryClient();
  return async () => {
    await Promise.all(
      WRITE_KEYS.map((key) => client.invalidateQueries({ queryKey: key })),
    );
  };
}

export function usePollNow() {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: api.pollNow, onSuccess: invalidate });
}

export function useServiceMutations() {
  const invalidate = useInvalidateAll();
  return {
    add: useMutation({ mutationFn: api.addService, onSuccess: invalidate }),
    patch: useMutation({
      mutationFn: ({ id, patch }: { id: string; patch: unknown }) =>
        api.patchService(id, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: api.removeService,
      onSuccess: invalidate,
    }),
    restore: useMutation({
      mutationFn: api.restoreService,
      onSuccess: invalidate,
    }),
    purge: useMutation({ mutationFn: api.purgeService, onSuccess: invalidate }),
    bulk: useMutation({ mutationFn: api.bulkPatchServices, onSuccess: invalidate }),
    test: useMutation({ mutationFn: api.testService }),
  };
}

/**
 * The retention cost report. Read once per view rather than on the shared
 * polling interval: it measures the database on the server, and the number an
 * operator is reading only moves as history accumulates over days.
 */
export function useStorage() {
  return useQuery({ queryKey: ["storage"], queryFn: api.getStorage });
}

/**
 * Roadmap 5.15 and 5.16: the providers that look forgotten and the
 * installation's housekeeping checklist. Refetched after any write (see
 * `WRITE_KEYS`) rather than on a timer — it moves when the operator acts.
 */
export function useInstallHealth() {
  return useQuery({ queryKey: ["install-health"], queryFn: api.getInstallHealth });
}

/**
 * The adapter debug panel — roadmap 5.18. Not on the shared polling interval:
 * it lives behind a dialog, so it is fetched when opened and refreshed on the
 * same cadence as the rest while it is, which is what makes a failing read
 * appear without the operator reopening it.
 */
export function useAdapterDebug(enabled: boolean) {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["adapter-debug"],
    queryFn: api.getAdapterDebug,
    refetchInterval: idleInterval(busy, live),
    enabled,
  });
}

/**
 * Why one alert was sent (roadmap 5.12). Asked only once the operator clicks, and
 * never polled: the same row replayed a minute later answers the same, and the
 * saved readings it reads are bounded, so it is not worth a request per refresh.
 */
export function useNotificationReplay(id: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["notification-replay", id],
    queryFn: () => api.getNotificationReplay(id as number),
    enabled: enabled && id !== undefined,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * The chain behind one provider's status (roadmap 5.11). Keyed per provider and
 * fetched only while the panel is open, on the same cadence as the recent reads
 * beside it, so a held change visibly counts up without reopening the dialog.
 */
export function useProviderExplanation(id: string, enabled: boolean) {
  const busy = useBusy();
  const live = useLive();
  return useQuery({
    queryKey: ["adapter-explain", id],
    queryFn: () => api.getProviderExplanation(id),
    refetchInterval: idleInterval(busy, live),
    enabled,
  });
}

/**
 * The bundled provider catalog (roadmap 5.11). Fetched when the add dialog
 * opens and then left alone: the list ships with the image, so it cannot go
 * stale between two opens, and it has no polling interval for the same reason.
 */
/**
 * Proposals from a downloaded catalog (roadmap 2.2). Only asked while catalog
 * updates are on; refreshed with every write, since accepting one is a write.
 */
export function useCatalogProposals(enabled: boolean) {
  const invalidate = useInvalidateAll();
  return {
    query: useQuery({ queryKey: ["catalog-proposals"], queryFn: api.getCatalogProposals, enabled }),
    dismiss: useMutation({ mutationFn: api.dismissCatalogProposal, onSuccess: invalidate }),
  };
}

export function useCatalog(enabled: boolean) {
  return useQuery({
    queryKey: ["catalog"],
    queryFn: api.getCatalog,
    enabled,
    staleTime: Infinity,
  });
}

/**
 * One live read of a provider's page. A mutation rather than a query because
 * it is a request an operator makes, not state the panel reflects — and
 * because two clicks must mean two reads.
 */
export function useAdapterProbe() {
  return useMutation({ mutationFn: api.probeAdapter });
}

/**
 * Reading a `config.yml` back in (roadmap 4.3) touches services, channels,
 * routing and settings at once, so it invalidates everything rather than
 * naming the keys it happens to have moved.
 */
export function useConfigImport() {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: api.importConfig, onSuccess: invalidate });
}

export function useReconcileConfig() {
  const invalidate = useInvalidateAll();
  // On a refusal too: the reason it failed is part of what `GET /config` says.
  return useMutation({ mutationFn: api.reconcileConfig, onSettled: invalidate });
}

/** The diff an import file would make — a mutation: two clicks, two reads. */
export function useConfigImportPreview() {
  return useMutation({ mutationFn: api.previewConfigImport });
}

/** Named configuration snapshots (roadmap 5.8), read only while their dialog is open. */
export function useSnapshots(enabled: boolean) {
  return useQuery({ queryKey: ["config", "snapshots"], queryFn: api.getSnapshots, enabled });
}

export function useSnapshotMutations() {
  const queryClient = useQueryClient();
  const invalidateAll = useInvalidateAll();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["config", "snapshots"] });
  return {
    save: useMutation({ mutationFn: api.saveSnapshot, onSuccess: refresh }),
    remove: useMutation({ mutationFn: api.deleteSnapshot, onSuccess: refresh }),
    preview: useMutation({ mutationFn: api.previewSnapshot }),
    // A restore replaces configuration everywhere, and adds a safety snapshot.
    restore: useMutation({
      mutationFn: api.restoreSnapshot,
      onSuccess: () => {
        invalidateAll();
        void refresh();
      },
    }),
  };
}

/** The configuration history (roadmap 5.7), read only while its dialog is open. */
export function useConfigHistory(enabled: boolean) {
  return useQuery({ queryKey: ["config", "history"], queryFn: api.getConfigHistory, enabled });
}

export function useRevertHistoryEntry() {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: api.revertHistoryEntry, onSuccess: invalidate });
}

/**
 * A whole database put back from a file (roadmap 4.4). Invalidates everything a
 * write does, because everything a write touches has just been replaced.
 */
export function useRestoreBackup() {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: api.restoreBackup, onSuccess: invalidate });
}

/**
 * Integrity check plus vacuum, on demand — roadmap 6.13. A mutation rather than
 * a query because two clicks must mean two runs, and it invalidates everything
 * a write does so the size Settings prints is the one the vacuum left.
 */
export function useStorageMaintenance() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: api.runStorageMaintenance,
    onSuccess: invalidate,
  });
}

/**
 * Scheduled backups — roadmap 10.1. Both writes answer with the schedule as it
 * now stands, so it is put straight into the cache rather than read again —
 * and the config is invalidated too, since a run turns the install checklist's
 * backup check green.
 */
export function useBackupSchedule() {
  const client = useQueryClient();
  const invalidate = useInvalidateAll();
  const onSuccess = (schedule: BackupSchedule) => {
    client.setQueryData(["backup-schedule"], schedule);
    return invalidate();
  };
  return {
    query: useQuery({ queryKey: ["backup-schedule"], queryFn: api.getBackupSchedule }),
    save: useMutation({ mutationFn: api.putBackupSchedule, onSuccess }),
    run: useMutation({
      mutationFn: api.runBackupNow,
      onSuccess,
      // A failed run changed `lastError`: read it back so the row says why.
      onError: () => client.invalidateQueries({ queryKey: ["backup-schedule"] }),
    }),
  };
}

export function useSettingsMutation() {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: api.patchSettings, onSuccess: invalidate });
}

/** `["config"]` is already in `WRITE_KEYS`, so a save refreshes the routing panel like any other config write. */
export function useRoutingMutations() {
  const invalidate = useInvalidateAll();
  return {
    save: useMutation({ mutationFn: api.putRouting, onSuccess: invalidate }),
  };
}

export function useRecipientMutations() {
  const invalidate = useInvalidateAll();
  return {
    save: useMutation({ mutationFn: api.putRecipients, onSuccess: invalidate }),
  };
}

export function useChannelMutations() {
  const invalidate = useInvalidateAll();
  return {
    patch: useMutation({
      mutationFn: ({ id, patch }: { id: string; patch: unknown }) =>
        api.patchChannel(id, patch),
      onSuccess: invalidate,
    }),
    // Two mutations rather than one: the variable *name* lives in the database
    // (patch) and its value in the secrets file (saveSecrets), and a row that
    // renames a reference and sets a credential in the same click has to do
    // the rename first — see ChannelRow's save.
    saveSecrets: useMutation({
      mutationFn: ({
        id,
        fields,
      }: {
        id: string;
        fields: Record<string, string>;
      }) => api.saveChannelSecrets(id, fields),
      onSuccess: invalidate,
    }),
    clearSecret: useMutation({
      mutationFn: ({ id, field }: { id: string; field: string }) =>
        api.clearChannelSecret(id, field),
      onSuccess: invalidate,
    }),
    test: useMutation({ mutationFn: api.testChannel }),
  };
}

/**
 * "What's new" (roadmap 10.15): the notes shipped with the running build.
 * They change only with a new image, so read once per page load. Never
 * throws: the Overview card and the rail link read it as chrome, and a server
 * from before the feature must leave both simply absent.
 */
export const useReleaseNotes = () =>
  useQuery({
    queryKey: ["release-notes"],
    queryFn: api.getReleaseNotes,
    staleTime: Infinity,
    throwOnError: false,
    retry: false,
  });

/**
 * The newer version's notes (roadmap 10.15), asked only once the operator
 * opens the update badge — `enabled` is that disclosure being open. Never
 * throws: the badge then offers the link alone.
 */
export const useUpdateNotes = (enabled: boolean) =>
  useQuery({
    queryKey: ["update-notes"],
    queryFn: api.getUpdateNotes,
    enabled,
    staleTime: Infinity,
    throwOnError: false,
    retry: false,
  });

export function usePreferencesMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.patchPreferences,
    onSuccess: (next) => client.setQueryData(["preferences"], next),
  });
}

export function usePushDevices() {
  return useQuery({ queryKey: ["push-devices"], queryFn: api.getPushDevices });
}

export function usePushMutations() {
  const client = useQueryClient();
  const invalidate = () =>
    client.invalidateQueries({ queryKey: ["push-devices"] });
  return {
    add: useMutation({ mutationFn: api.addPushDevice, onSuccess: invalidate }),
    remove: useMutation({
      mutationFn: api.removePushDevice,
      onSuccess: invalidate,
    }),
  };
}

/**
 * Settings → AI implementation (roadmap 6.10). Never throws: the incident page
 * reads it only to decide whether to offer a summary, and a server from before
 * the feature must leave that page standing.
 */
export const useAiSettings = () =>
  useQuery({ queryKey: ["ai-settings"], queryFn: api.getAiSettings, throwOnError: false, retry: false });

/**
 * The model menu's choices. Keyed by provider and base URL, so switching either
 * asks again; the answer may come from the provider, so it is not refetched on
 * a timer.
 */
export const useAiModels = (provider: string, baseUrl: string) =>
  useQuery({
    queryKey: ["ai-models", provider, baseUrl],
    queryFn: api.getAiModels,
    enabled: provider !== "off",
    staleTime: 5 * 60_000,
    retry: false,
  });

/** The three writes behind the AI section; each answers with the fresh settings. */
export function useAiMutations() {
  const client = useQueryClient();
  const store = (next: Awaited<ReturnType<typeof api.getAiSettings>>) => {
    client.setQueryData(["ai-settings"], next);
    // A new key can change what the provider lists (Anthropic's live list).
    void client.invalidateQueries({ queryKey: ["ai-models"] });
  };
  return {
    patch: useMutation({ mutationFn: api.patchAiSettings, onSuccess: store }),
    saveCredential: useMutation({
      mutationFn: ({ id, value }: { id: api.AiCredentialId; value: string }) => api.saveAiCredential(id, value),
      onSuccess: store,
    }),
    clearCredential: useMutation({ mutationFn: api.clearAiCredential, onSuccess: store }),
  };
}

/** One summary on request; held in the mutation, not the cache — it is never stored. */
export const useIncidentSummary = (providerId: string, incidentId: string) =>
  useMutation({ mutationFn: (locale: string) => api.summarizeIncident(providerId, incidentId, locale) });

/** The operator's declared metrics (roadmap 6.11); cheap, local, no timer of its own beyond the idle one. */
export const useOperatorSeries = () =>
  useQuery({ queryKey: ["operator-series"], queryFn: api.getOperatorSeries, throwOnError: false });

/**
 * One series over the timeline's window. `to` is rounded to the minute by the
 * caller so the key holds still between renders; a Prometheus read may fail,
 * which the lane shows in place rather than taking the card down.
 */
export const useSeriesReading = (id: number | undefined, from: string, to: string) =>
  useQuery({
    queryKey: ["series", id, from, to],
    queryFn: () => api.getSeriesReading(id as number, from, to),
    enabled: id !== undefined,
    throwOnError: false,
    retry: false,
    staleTime: 60_000,
  });

/** Settings → API tokens (roadmap 9.11). */
export const useApiTokens = () =>
  useQuery({ queryKey: ["api-tokens"], queryFn: api.getApiTokens, throwOnError: false, retry: false });

export function useApiTokenMutations() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["api-tokens"] });
  return {
    create: useMutation({ mutationFn: api.createApiToken, onSuccess: refresh }),
    revoke: useMutation({ mutationFn: api.revokeApiToken, onSuccess: refresh }),
  };
}

export function useOperatorSeriesMutations() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["operator-series"] });
  return {
    add: useMutation({ mutationFn: api.addOperatorSeries, onSuccess: refresh }),
    remove: useMutation({ mutationFn: api.deleteOperatorSeries, onSuccess: refresh }),
  };
}
