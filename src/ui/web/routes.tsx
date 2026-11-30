import { createHashRouter, Navigate } from "react-router";
import { ROUTE_PATHS } from "../routePaths.ts";
import { App } from "./App.tsx";
import { ViewError } from "./components/ViewError.tsx";
import { Suspense } from "react";
import { ViewSkeleton } from "./components/ViewSkeleton.tsx";
import {
  Components,
  DeliveryLog,
  History,
  IncidentDetail,
  Incidents,
  ProviderDetail,
  Providers,
  Settings,
  Wallboard,
} from "./lazyViews.ts";
import { Overview } from "./views/Overview.tsx";

export const router = createHashRouter([
  {
    // Roadmap 5.8. A sibling of the shell, not a child of it: the wallboard's
    // whole premise is that there is no rail and no header, and a view nested
    // under `App` renders inside both.
    path: ROUTE_PATHS.wallboard,
    // Roadmap 8.4: a lazy chunk with no shell around it, so it brings its own
    // boundary; the views inside the shell share App's.
    element: (
      <Suspense fallback={<ViewSkeleton hero />}>
        <Wallboard.Component />
      </Suspense>
    ),
    errorElement: <ViewError />,
  },
  {
    path: "/",
    element: <App />,
    // Belt and suspenders: Rail and Header (both off-limits to this task)
    // call `useStatus()` themselves for their own poll/rail chrome. When
    // `/status` is the query that fails, *their* call throws too — as a
    // sibling of the `<Outlet/>` matched below, not a descendant of it, so
    // it escapes the nested `errorElement` and would otherwise hit React
    // Router's raw "Unexpected Application Error!" screen with the rail
    // gone too. This root boundary at least renders translated copy instead
    // of a raw stack trace; it does not keep the rail standing for that
    // specific case. See the task report for the full explanation.
    errorElement: <ViewError />,
    children: [
      { index: true, element: <Navigate to={ROUTE_PATHS.overview} replace /> },
      {
        // Pathless layout route: no `path`/`element` of its own, so it
        // defaults to rendering its matched child straight through. Its only
        // job is to scope `errorElement` to the `<Outlet/>` slot in App.tsx
        // — a failed initial load replaces just the view, not the rail or
        // header one level up.
        errorElement: <ViewError />,
        children: [
          { path: ROUTE_PATHS.overview, element: <Overview /> },
          { path: ROUTE_PATHS.overviewDashboard, element: <Overview /> },
          { path: ROUTE_PATHS.providers, element: <Providers.Component /> },
          { path: ROUTE_PATHS.providerDetail, element: <ProviderDetail.Component /> },
          { path: ROUTE_PATHS.components, element: <Components.Component /> },
          { path: ROUTE_PATHS.incidents, element: <Incidents.Component /> },
          { path: ROUTE_PATHS.incidentDetail, element: <IncidentDetail.Component /> },
          { path: ROUTE_PATHS.history, element: <History.Component /> },
          { path: ROUTE_PATHS.deliveryLog, element: <DeliveryLog.Component /> },
          { path: ROUTE_PATHS.settings, element: <Settings.Component /> },
          { path: ROUTE_PATHS.settingsSection, element: <Settings.Component /> },
        ],
      },
    ],
  },
]);
