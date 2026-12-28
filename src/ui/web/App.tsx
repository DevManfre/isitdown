import { Suspense, useEffect } from "react";
import { useStatusFeedback } from "@/hooks/useStatusFeedback.ts";
import { Outlet, useLocation, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { CommandPalette } from "@/components/CommandPalette.tsx";
import { ShortcutsDialog } from "@/components/ShortcutsDialog.tsx";
import { StatusAnnouncer } from "@/components/StatusAnnouncer.tsx";
import { GuidedTour } from "@/components/GuidedTour.tsx";
import { SetupWizard } from "@/components/SetupWizard.tsx";
import { DashboardActions } from "@/components/dashboards/DashboardActions.tsx";
import { Rail } from "@/components/Rail.tsx";
import { BackfillBanner } from "@/components/BackfillBanner.tsx";
import { DemoBanner } from "@/components/DemoBanner.tsx";
import { FireDrillBanner } from "@/components/FireDrillBanner.tsx";
import { ConnectionBanner } from "@/components/ConnectionBanner.tsx";
import { Header } from "@/components/Header.tsx";
import { MobileNav } from "@/components/MobileNav.tsx";
import { VIEW_GUTTERS, ViewFrame } from "@/components/ViewFrame.tsx";
import { ViewSkeleton } from "@/components/ViewSkeleton.tsx";
import { prefetchOnIntent } from "@/lazyViews.ts";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar.tsx";
import { useTheme } from "@/hooks/useTheme.tsx";
import { useDocumentStatus } from "@/hooks/useDocumentStatus.tsx";
import { useAccent } from "@/hooks/useInstanceIdentity.ts";
import { useShortcuts } from "@/hooks/useShortcuts.ts";
import { usePreferenceSync } from "@/hooks/usePreferenceSync.tsx";
import { usePreferences, useStatusChrome } from "@/hooks/queries.ts";
import { useViewReady } from "@/hooks/useViewReady.ts";

/**
 * What a repaint does to the view's entry animations.
 *
 * A changed view, language or theme is a remount, so the animations replay from
 * the start. Anything else — a poll tick, a write the operator just made — is a
 * re-render under the same key, and CSS animations do not restart on a
 * re-render. That is the whole mechanism: no reflow hack, no per-node silencing.
 *
 * *When* they replay is `ViewFrame`'s call, not this key's: a remounted view
 * holds its cascade until its first data has landed, so the page enters once
 * rather than once per query.
 */
export const viewKey = (
  view: string,
  params: string,
  locale: string,
  theme: string,
  timeZone: string = "auto",
) => [view, params, locale, theme, timeZone].join("|");

/** "incident" for the detail route, otherwise the route's own segment. */
export function currentView(pathname: string, hasParams: boolean): string {
  const segment = pathname.split("/").filter(Boolean)[0] ?? "overview";
  return segment === "incidents" && hasParams ? "incident" : segment;
}

export function App() {
  const location = useLocation();
  const params = useParams();
  const { i18n } = useTranslation();
  const { mode } = useTheme();
  // Seeds theme and locale from the server on a browser that has no stored
  // choice of its own. Mounted here, in the shell, so it runs once per session
  // rather than once per view. A seed that lands changes `viewKey` and remounts
  // the view, so the frame below waits for it rather than cascading once in the
  // default theme and again in the operator's.
  const seeded = usePreferenceSync();
  const { data: preferences } = usePreferences();
  // Roadmap 4.19. In the shell for the seed's reason: the accent belongs to the
  // document, not to any one view.
  useAccent();
  // Roadmap 4.17. The keys answer on every screen, so the listener lives in
  // the shell with the palette it complements.
  useShortcuts();
  // The browser tab reflects the worst status in the fleet. Mounted in the
  // shell, like the seed above, because the tab belongs to no single view.
  useDocumentStatus();
  // Roadmaps 4.27 and 4.28: the pulse on a tile that moved, and the optional
  // tone — in the shell, because no single view owns the fleet.
  useStatusFeedback(useStatusChrome().data);
  // The same readiness `ViewFrame` gates the view on, held here for the chrome
  // around it. `Rail`, `Header` and `PollIndicator` are siblings of the frame,
  // so they were never behind its gate: they painted a countdown that said
  // "not polled yet", a rail with no badges and no channels, and swapped all
  // three for real figures a second before the view entered. Read separately
  // rather than handed down from the frame because the two gates differ in
  // exactly one way — the frame is keyed on the view and resets its gate on
  // every remount to replay the cascade, and the chrome, which does not
  // remount, must not blank itself again each time the operator changes view.
  const ready = useViewReady(!seeded);
  // Roadmap 8.4: a view's chunk starts loading when a link to it is hovered
  // or focused, so by the click it is usually already here.
  useEffect(() => prefetchOnIntent(), []);

  // `dashboardId` is in the key so moving between named dashboards (roadmap
  // 4.2) remounts the Overview: an edit open on one must not carry to another.
  const paramString = [params["providerId"], params["incidentId"], params["dashboardId"]].filter(Boolean).join("/");
  const view = currentView(location.pathname, paramString !== "");

  return (
    // `open` is held at true rather than left to the provider's own state: the
    // rail has no collapse control, and a controlled `open` with no
    // `onOpenChange` also makes the primitive's ⌘B shortcut inert, so there is
    // no way to reach a collapsed rail nothing is styled for.
    <SidebarProvider className="console" open data-ready={ready ? "" : undefined}>
      <Rail />
      {/* Roadmap 5.4. A sibling of the rail rather than of the view: the
          shortcut has to answer on every screen, and a palette mounted inside
          a view would take its own key listener away with it on navigation. */}
      <CommandPalette />
      <ShortcutsDialog />
      {/* Roadmap 4.20. What the stream changes, said aloud: in the shell because
          no single view owns the fleet. */}
      <StatusAnnouncer />
      {/* Roadmaps 4.5 and 4.6: first-run chrome, in the shell for the palette's reason. */}
      <SetupWizard />
      <GuidedTour />
      {/* Roadmap 4.2. The named dashboards' dialogs and Undo notice, in the
          shell for the palette's reason: rail, header and ⌘K all ask for them. */}
      <DashboardActions />
      {/* Roadmap 7.6. The rail is `hidden md:block` inside the primitive, so
          below 768px the console had no navigation at all: this is what stands
          in for it — a tab bar and one sheet, both `md:hidden`. A sibling of
          the rail for the same reason the palette is: it has to answer on
          every screen. */}
      <MobileNav />
      {/* `SidebarInset` is the page's one <main>, so the animated view below is
          a div. Its stock `bg-background` is dropped: the body carries
          --gradient-page, and an opaque fill here would paint over it. */}
      <SidebarInset className="min-w-0 bg-transparent">
        <ConnectionBanner />
        <DemoBanner />
        <BackfillBanner />
        <FireDrillBanner />
          <Header view={view} />
        {/* Roadmap 8.4. Outside the frame, not inside it: a view still
            arriving as a chunk must not start the frame's readiness gate,
            which would find no queries on the wire, call the view ready and
            let its data land in waves again. The fallback is the frame's own
            gutters around the loading skeleton — never an empty state. */}
        <Suspense
          fallback={
            <div className={VIEW_GUTTERS}>
              <ViewSkeleton hero={view === "overview"} />
            </div>
          }
        >
          <ViewFrame
            // The zone is in the key for the same reason the locale is: the
            // formatters read it at render time from a module-level value, so a
            // changed zone only reaches the timestamps already on screen if the
            // view remounts.
            key={viewKey(view, paramString, i18n.language, mode, preferences?.timeZone ?? "auto")}
            view={view}
            hold={!seeded}
          >
            <Outlet />
          </ViewFrame>
        </Suspense>
      </SidebarInset>
    </SidebarProvider>
  );
}
