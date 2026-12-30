import {
  Fragment,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { EmptyFleet } from "@/components/EmptyFleet.tsx";
import { FavoriteStar } from "@/components/FavoriteStar.tsx";
import { ViewSkeleton } from "@/components/ViewSkeleton.tsx";
import {
  createColumnHelper,
  createSortedRowModel,
  rowExpandingFeature,
  rowSortingFeature,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import type { SortDirection, SortingState, Updater } from "@tanstack/react-table";
import { useViewParam } from "@/hooks/useViewParam.ts";
import { ArrowDown, ArrowUp, ChevronRight, ChevronsUpDown } from "lucide-react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { NumberTicker } from "@/components/ui/number-ticker.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group.tsx";
import { ComponentRows } from "@/components/ComponentRows.tsx";
import { StatusDot } from "@/components/charts/StatusDot.tsx";
import { SuspicionTooltip } from "@/components/SuspicionTooltip.tsx";
import { lowerCase } from "@/lib/i18n.ts";
import { shownStatus, type ShownStatus } from "@/lib/suspicion.ts";
import { UptimeStrip } from "@/components/charts/UptimeStrip.tsx";
import {
  useHistory,
  usePreferences,
  usePreferencesMutation,
  useStatus,
} from "@/hooks/queries.ts";
import { CoverageProvider } from "@/lib/coverage.tsx";
import { severity, statusColor, statusLabelKey } from "@/lib/chartConfig.ts";
import { hostOf } from "@/lib/format.ts";
import { summaryProviders } from "@/lib/history.ts";
import { isMuted } from "@/lib/mute.ts";
import { isReorder, rowShifts } from "@/lib/rowShift.ts";
import { stagger } from "@/lib/stagger.ts";
import { rowSpan, type RowSpan } from "@/lib/virtualRows.ts";
import { ROUTE_PATHS } from "../../routePaths.ts";
import type {
  ComponentStatus,
  HistoryBucket,
  OverallStatus,
  ProviderStatus,
  StaleReading,
} from "@/lib/types.ts";
import { cn } from "@/lib/utils.ts";

const WINDOW_DAYS = 90;


/**
 * Above this many providers the density toggle appears — roadmap 13.1. Below
 * it the breathing room costs nothing, and a control that changes nothing worth
 * seeing teaches the operator to ignore the row it sits in.
 */
const DENSITY_FROM = 12;

/**
 * Above this many rows the table mounts only the ones near the viewport —
 * roadmap 4.10. Below it every row is in the DOM, which is what keeps the
 * entry stagger, the exit animation and the reorder glide exactly as they are
 * for the fleets most operators have.
 */
const VIRTUALIZE_FROM = 100;

/** Rows mounted beyond each edge of the viewport, so a fast scroll never shows a gap. */
const OVERSCAN = 6;

/** What a row not yet seen is assumed to measure, by density, in pixels. */
const ESTIMATED_ROW = { comfortable: 57, compact: 41 } as const;

/** How long a dropped row stays mounted; in step with `.anim-sink` in motion.css. */
const EXIT_MS = 220;

/** How long a collapsing panel stays mounted; in step with `.anim-fold` there. */
const FOLD_MS = 220;

type Filter = "all" | "issues";

/**
 * The column sort as the one word the address and the memory carry
 * (roadmap 4.16): `uptime.desc`. "No sort" — the problems-first order the
 * view promises — is the empty word, which is also the default, so it never
 * appears in a link.
 */
const NO_SORT = "";
const SORT_COLUMNS = ["name", "adapter", "severity", "uptime", "incidents"] as const;

const parseSort = (raw: string): string | null => {
  const [column, direction, ...rest] = raw.split(".");
  return rest.length === 0 &&
    (SORT_COLUMNS as readonly string[]).includes(column ?? "") &&
    (direction === "asc" || direction === "desc")
    ? raw
    : null;
};

const sortingOf = (word: string): SortingState => {
  const [id, direction] = word.split(".");
  return id === undefined || id === "" ? [] : [{ id, desc: direction === "desc" }];
};

const wordOf = (sorting: SortingState): string => {
  const [first] = sorting;
  return first === undefined ? NO_SORT : `${first.id}.${first.desc ? "desc" : "asc"}`;
};

/** No provider yet: a fresh fallback array each render would invalidate the row model. */
const NO_PROVIDERS: ProviderStatus[] = [];

/**
 * One table row, flattened.
 *
 * A sortable column has to sort on the same value its cell shows, so uptime
 * and the incident count are resolved out of the history summary here rather
 * than inside the cell renderer.
 */
interface ProviderRow {
  id: string;
  name: string;
  /** Starred by the operator (roadmap 5.14). */
  favorite: boolean;
  host: string;
  adapter: string;
  status: OverallStatus;
  /**
   * chartConfig's severity weight, so the status column sorts by how bad a
   * status is rather than alphabetically by its label. `unknown` sits below
   * `operational` there on purpose: never measured is not a fault.
   */
  severity: number;
  uptime: number;
  incidents: number;
  buckets: HistoryBucket[];
  /**
   * The components this provider actually monitors, and the live status of
   * each. A provider with an empty selection watches only the overall status,
   * so it has nothing to expand — which is what `getRowCanExpand` reads.
   */
  monitored: { id: string; name: string }[];
  components: ComponentStatus[];
  /** A declared window is running right now — an upcoming one is not this table's job. */
  maintenanceActive: boolean;
  /** The operator asked for silence, and it has not run out yet. */
  muted: boolean;
  /** Which source is the record for this provider — roadmap 9.1. */
  authority: "declared" | "observed";
  /** Roadmap 1.3. What the dot draws: the status shown, hatched when unconfirmed. */
  shown: ShownStatus;
  /** Roadmap 1.8. The reading has stopped looking alive; null when it has not. */
  stale: StaleReading | null;
}

/**
 * The data table's feature set — sorting, and nothing else.
 *
 * TanStack Table v9 installs a feature's state and APIs only where the
 * feature is registered, so there is no filtered row model here (the
 * all/issues toggle stays plain component state, as it was) and no
 * pagination: the fleet is a handful of rows.
 */
const features = tableFeatures({
  rowExpandingFeature,
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, basic: sortFn_basic },
});

const helper = createColumnHelper<typeof features, ProviderRow>();

/** Only what the header control touches, so it carries none of the table's generics. */
interface SortableColumn {
  getIsSorted: () => false | SortDirection;
  getToggleSortingHandler: () => ((event: unknown) => void) | undefined;
}

/**
 * A column header as the table's sort control: shadcn's data-table pattern of
 * a ghost button inside the `<th>`, the arrow standing in for the state.
 */
function SortHead({
  column,
  label,
}: {
  column: SortableColumn;
  label: string;
}) {
  const sorted = column.getIsSorted();
  const Icon =
    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ChevronsUpDown;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-mx-2"
      onClick={column.getToggleSortingHandler()}
    >
      {label}
      <Icon className={cn("size-3", sorted === false && "opacity-40")} />
    </Button>
  );
}

/** The id a chevron's `aria-controls` points at: that row's own detail panel. */
const panelId = (rowId: string) => `components-${rowId}`;

/** What `aria-sort` on the header cell says, so the state reaches a screen reader too. */
const ariaSort = (
  sorted: false | SortDirection,
): "ascending" | "descending" | "none" =>
  sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none";

// Roadmap 1.3: the "issues" filter is about what to look at, so a suspected
// provider is in it alongside a declared one.
const hasIssue = (provider: ProviderStatus) =>
  shownStatus(provider).status !== "operational";

/** The ids the filter keeps: the whole fleet, or only what has an open issue. */
const shownBy = (
  providers: readonly ProviderStatus[],
  filter: Filter,
  tag = "",
): string[] =>
  (filter === "issues" ? providers.filter(hasIssue) : providers)
    // Roadmap 5.4: and, when one is picked, only what carries that tag.
    .filter((provider) => tag === "" || (provider.tags ?? []).includes(tag))
    .map((provider) => provider.id);

/**
 * The ids that were on the page a render ago and are not any more, held for
 * one exit-animation beat.
 *
 * Nothing unmounted can animate, so flipping to "issues" used to blink the
 * operational rows out of existence while the arriving ones rose in, and
 * collapsing a row used to cut its panel away in a single frame. Keeping what
 * is going mounted for the length of its exit buys the leave the choreography
 * the entry already had — `.anim-sink` for a dropped row, `.anim-fold` for a
 * closing panel.
 */
function useOutgoing(
  ids: readonly string[],
  hold: number,
): ReadonlySet<string> {
  // The ids themselves are the identity of a render: `ids` is a fresh array
  // every time, and only a change of membership means anything here.
  const key = ids.join(",");
  const [tracked, setTracked] = useState<{
    key: string;
    outgoing: ReadonlySet<string>;
  }>(() => ({
    key,
    outgoing: new Set(),
  }));

  // Worked out during the render that first sees the change, not in an effect
  // afterwards: React discards this pass and re-runs it with `outgoing`
  // already filled, so what is leaving stays in the DOM it is in. An effect
  // would commit one paint without it first, and it would be torn down and
  // rebuilt just to fade — a flash, which is the thing being fixed.
  if (tracked.key !== key) {
    const present = new Set(ids);
    const gone =
      tracked.key === ""
        ? []
        : tracked.key.split(",").filter((id) => !present.has(id));
    setTracked({ key, outgoing: new Set(gone) });
  }

  useEffect(() => {
    if (tracked.outgoing.size === 0) return;
    // Reduced motion plays no exit animation, so there is nothing to wait for.
    const wait = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 0
      : hold;
    const timer = setTimeout(
      () =>
        setTracked((current) => ({ key: current.key, outgoing: new Set() })),
      wait,
    );
    return () => clearTimeout(timer);
  }, [tracked, hold]);

  return tracked.outgoing;
}

/**
 * Plays the closing of the gap a dropped row leaves behind, instead of letting
 * the rows below it jump a row's height the instant it unmounts.
 *
 * `.anim-sink` only dissolves the row that is going; the collision underneath
 * it was still a cut. So every commit measures the body, and any row that
 * changed place is put back where it was and released a frame later — the rows
 * close ranks along the same curve the rest of the view moves on. It smooths
 * the opposite case for free: rows pushed down by an arriving one glide down
 * while that one rises.
 *
 * The offset rides `translate`, not `transform`: `rise` is an
 * `animation-fill-mode: both` animation that keeps its final `transform: none`
 * applied to the row for good, and an animation outranks an inline style.
 *
 * Only a reorder is played (`isReorder`). A row also moves when the accordion
 * panel above it unfolds, and that travel belongs to `.anim-unfold`; measuring
 * it here produced two motions on one row at open, and — because the panel
 * keeps growing with no render to re-measure on — a stale baseline that the
 * next poll replayed as an 89px jump nothing had asked for.
 */
function useRowShift(enabled: boolean) {
  const body = useRef<HTMLTableSectionElement>(null);
  const tops = useRef<ReadonlyMap<string, number>>(new Map());

  useLayoutEffect(() => {
    // A windowed table (see `useVirtualRows`) mounts and unmounts rows as it
    // scrolls; reading that as a reorder would glide every row on every scroll.
    if (!enabled || body.current === null) return;
    const rows = new Map(
      [
        ...body.current.querySelectorAll<HTMLTableRowElement>(
          "tr[data-row-id]",
        ),
      ].map((row) => [row.dataset.rowId ?? "", row]),
    );
    const current = new Map([...rows].map(([id, row]) => [id, row.offsetTop]));
    const previous = tops.current;
    // Re-baselined either way, and before the gate: an accordion panel goes on
    // growing after the commit that mounted it, so the measurement this leaves
    // behind is the only one the next render can trust.
    tops.current = current;
    if (!isReorder([...previous.keys()], [...current.keys()])) return;
    const shifts = rowShifts(previous, current);
    if (shifts.size === 0) return;

    for (const [id, offset] of shifts) {
      const row = rows.get(id);
      if (row === undefined) continue;
      row.style.transition = "none";
      row.style.translate = `0 ${offset}px`;
      // Reading a layout property commits that start position; without the
      // flush the browser only ever sees the final one and nothing animates.
      void row.offsetHeight;
      row.style.transition = "";
    }
    const frame = requestAnimationFrame(() => {
      for (const id of shifts.keys()) {
        const row = rows.get(id);
        if (row !== undefined) row.style.translate = "";
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  return body;
}

/**
 * Which rows of a long table to mount — roadmap 4.10.
 *
 * Variable heights are the reason this is not a library call: a row carries
 * its accordion panel, so its height is whatever it measured the last time it
 * was on screen (read the same way `useRowShift` reads positions: row top to
 * the next row's top) and an estimate until then. The window follows the page
 * scroll; the rows outside it are two spacer rows' worth of height.
 */
function useVirtualRows(
  body: RefObject<HTMLTableSectionElement | null>,
  ids: readonly string[],
  enabled: boolean,
  estimate: number,
): RowSpan {
  const measured = useRef(new Map<string, number>());
  const [span, setSpan] = useState<RowSpan | null>(null);

  const heightsOf = (): number[] =>
    ids.map((id) => measured.current.get(id) ?? estimate);

  const update = (): void => {
    const element = body.current;
    if (!enabled || element === null) return;
    const children = [...element.children] as HTMLElement[];
    children.forEach((child, index) => {
      const id = child.dataset.rowId;
      if (id === undefined) return;
      const next = children
        .slice(index + 1)
        .find((c) => c.dataset.rowId !== undefined || c.dataset.spacer !== undefined);
      const bottom = next?.offsetTop ?? element.offsetHeight;
      // A row that has no layout (not rendered, or display: none) measures
      // nothing, and nothing is not a height worth remembering.
      const height = bottom - child.offsetTop;
      if (height > 0) measured.current.set(id, height);
    });
    const next = rowSpan(
      heightsOf(),
      element.getBoundingClientRect().top,
      window.innerHeight,
      OVERSCAN,
    );
    setSpan((current) =>
      current !== null &&
      current.start === next.start &&
      current.end === next.end &&
      current.before === next.before &&
      current.after === next.after
        ? current
        : next,
    );
  };

  // After every commit: a panel that opened, a row that arrived, a density
  // change all alter what the heights are.
  useLayoutEffect(update);

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const onMove = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
    };
  });

  const all = { start: 0, end: ids.length, before: 0, after: 0 };
  if (!enabled) return all;
  return span ?? rowSpan(heightsOf(), 0, window.innerHeight, OVERSCAN);
}

/**
 * Design 3a's Providers table: one row per configured provider with its
 * status, an inline uptime strip, and its uptime and incident counts.
 *
 * Read-only by design — adding, editing and removing a provider all live in
 * Settings (Task 12), so a glance at the fleet can never turn into an
 * accidental edit. Straight port of src/ui/public/js/views/providers.js,
 * minus the edit/remove buttons and add-service dialog that move there.
 *
 * The rows are a shadcn data table (TanStack Table v9) rather than a plain
 * `<Table>`: every column header sorts, which is what a fleet view is for —
 * worst status, worst uptime, most incidents, each one click away. The
 * reorder animates itself, because useRowShift already plays any change of
 * row position as motion.
 */
export function Providers() {
  const { t, i18n } = useTranslation();
  const { data: status } = useStatus();
  const { data: summary } = useHistory({ days: WINDOW_DAYS });
  // Roadmap 4.16. The toggle and the column sort ride the address and are
  // remembered, so a link shares the same page and the rail's "Providers" lands
  // where the operator left it. The sort is one `column.direction` word.
  const [filter, setFilter] = useViewParam<Filter>("providers", "show", "all", (raw) =>
    raw === "all" || raw === "issues" ? raw : null,
  );
  const [tag, setTag] = useViewParam<string>("providers", "tag", "", (raw) =>
    /^[a-z0-9][a-z0-9-]*$/.test(raw) ? raw : null,
  );
  const [sortWord, setSortWord] = useViewParam<string>("providers", "sort", NO_SORT, parseSort);
  // Memoised on the word: a fresh array each render is a changed table state
  // each render, which the table answers with another render.
  const sorting = useMemo(() => sortingOf(sortWord), [sortWord]);
  // Roadmap 13.1. A stored preference, so it follows the instance rather than
  // the browser: the fleet size it is a reaction to is the same on every device.
  const { data: preferences } = usePreferences();
  const density = preferences?.density ?? "comfortable";
  const setPreferences = usePreferencesMutation();

  // Enabled providers only. A disabled one is not being polled, so every figure
  // this table carries — status, uptime, the 90-day strip — would be frozen at
  // whatever its last poll saw. It is switched back on from Settings, which is
  // where the disabled ones stay visible. Memoised because the row model is
  // rebuilt from this array's identity: a fresh filter each render would rebuild
  // it every render, which is what NO_PROVIDERS exists to avoid.
  const all = status?.providers ?? NO_PROVIDERS;
  const providers = useMemo(
    () => all.filter((provider) => provider.enabled),
    [all],
  );

  // providers.js:64-67 — showIssuesOnly filters client-side to the providers
  // with an open issue; "all" is otherwise the fleet in its configured order.
  const fleetTags = useMemo(
    () => [...new Set(providers.flatMap((provider) => provider.tags ?? []))].sort(),
    [providers],
  );
  // A tag nobody carries any more filters to nothing; read it as no tag.
  const activeTag = fleetTags.includes(tag) ? tag : "";
  const shownIds = shownBy(providers, filter, activeTag);
  // Sits above the empty-state return below: a hook cannot go behind one.
  const leaving = useOutgoing(shownIds, EXIT_MS);
  const windowed = shownIds.length > VIRTUALIZE_FROM;
  const body = useRowShift(!windowed);

  // The row model is rebuilt from this array's identity, so it is memoised on
  // the three things that actually change it. `leaving` is state: a new Set
  // only when membership changed.
  const data = useMemo<ProviderRow[]>(() => {
    const byId = new Map(
      summaryProviders(summary).map((provider) => [
        provider.providerId,
        provider,
      ]),
    );
    const shown = new Set(shownBy(providers, filter, activeTag));
    return (
      providers
        .filter(
          (provider) => shown.has(provider.id) || leaving.has(provider.id),
        )
        .map((provider) => {
          const history = byId.get(provider.id);
          return {
            id: provider.id,
            name: provider.name,
            favorite: provider.favorite === true,
            host: hostOf(provider.baseUrl),
            adapter: provider.adapter,
            status: provider.overallStatus,
            severity: severity(provider.overallStatus),
            uptime: history?.uptime90 ?? provider.uptime90,
            incidents: history?.incidentCount ?? 0,
            buckets: history?.buckets ?? [],
            monitored: provider.componentSelection,
            components: provider.components,
            maintenanceActive: provider.maintenance.active.length > 0,
            muted: isMuted(provider.mutedUntil),
            authority: provider.authority,
            shown: shownStatus(provider),
            stale: provider.stale ?? null,
          };
        })
        // Problems first — roadmap 13.1. Sorted here rather than seeded into the
        // table's own sorting state, because the two behave differently at the
        // end of the cycle: a third click on a header *removes* the sort, and a
        // seeded state would hand the operator the configured order back — the
        // very order this exists to get away from. Sorting the rows makes
        // "no sort" mean problems first, which is what the view promises.
        //
        // Alphabetical order is fine at eight providers and useless at a hundred:
        // it buries the two rows the view is being opened for under ninety-eight
        // that are fine.
        //
        // Roadmap 5.14: a star outranks severity, so the providers the operator
        // said matter are the first rows whatever else is going on. Only in this
        // default order — a column the operator picked is their say, not ours.
        .sort(
          (left, right) =>
            Number(right.favorite) - Number(left.favorite) ||
            right.severity - left.severity ||
            left.name.localeCompare(right.name),
        )
    );
  }, [providers, summary, filter, activeTag, leaving]);

  // Rebuilt when the catalog language changes, since every header label and
  // the status labels are resolved through `t()` in here.
  const columns = useMemo(
    () =>
      helper.columns([
        // The accordion's own column: a chevron on the rows that have
        // components to show, an empty cell on the rest. No header label —
        // the control belongs to the row, and a column of chevrons is not a
        // dimension anyone sorts by.
        helper.display({
          id: "expand",
          header: () => null,
          cell: ({ row }) =>
            row.getCanExpand() ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-expanded={row.getIsExpanded()}
                aria-controls={panelId(row.id)}
                aria-label={t("providers.components-toggle")}
                onClick={row.getToggleExpandedHandler()}
              >
                <ChevronRight
                  className={cn(
                    "size-4 transition-transform",
                    row.getIsExpanded() && "rotate-90",
                  )}
                />
              </Button>
            ) : null,
        }),
        helper.accessor("name", {
          header: ({ column }) => (
            <SortHead column={column} label={t("column.provider")} />
          ),
          sortFn: "text",
          cell: ({ row }) => (
            <span className="flex items-center gap-2">
              <SuspicionTooltip suspicion={row.original.shown.suspicion}>
                <StatusDot
                  status={row.original.shown.status}
                  hatched={row.original.shown.hatched}
                  glow={8}
                />
              </SuspicionTooltip>
              <span className="flex flex-col">
                <span className="flex items-center gap-1.5">
                  <FavoriteStar
                    providerId={row.original.id}
                    name={row.original.name}
                    favorite={row.original.favorite}
                  />
                  {/* The name is the way into the provider's own page (roadmap
                      5.6). A link rather than a row click: the row already
                      expands its components, and one gesture cannot mean two
                      things. */}
                  <Link
                    className="underline-offset-4 hover:underline"
                    to={ROUTE_PATHS.providerDetail.replace(
                      ":providerId",
                      row.original.id,
                    )}
                  >
                    {row.original.name}
                  </Link>
                  {row.original.maintenanceActive && (
                    <Badge variant="muted">
                      {t("provider.maintenance.badge")}
                    </Badge>
                  )}
                  {/* Shown alongside, not instead: a muted provider inside a
                      maintenance window is silent twice over, and hiding one
                      badge behind the other would make lifting the mute look
                      like it changed nothing. */}
                  {row.original.muted && (
                    <Badge variant="muted">{t("provider.muted.badge")}</Badge>
                  )}
                </span>
                {/* Roadmap 9.1's authority, beside the host: how the row is
                    read, which the cards above the table used to say alone. */}
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="font-mono">{row.original.host}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    data-authority={row.original.authority}
                    title={t("authority.badge", { source: t(`authority.source.${row.original.authority}`) })}
                  >
                    {t(`authority.source.${row.original.authority}`)}
                  </span>
                </span>
              </span>
            </span>
          ),
        }),
        helper.accessor("adapter", {
          header: ({ column }) => (
            <SortHead column={column} label={t("column.adapter")} />
          ),
          sortFn: "text",
          cell: ({ getValue }) => (
            <span className="font-mono text-xs">{getValue()}</span>
          ),
        }),
        helper.accessor("severity", {
          header: ({ column }) => (
            <SortHead column={column} label={t("column.status")} />
          ),
          sortFn: "basic",
          // Worst first on the first click: that is the row being looked for.
          sortDescFirst: true,
          cell: ({ row }) =>
            row.original.shown.hatched ? (
              // Roadmap 1.3: the page's word first, then the suspicion — the
              // same pair the Overview row prints.
              <span className="flex flex-wrap gap-x-1.5">
                <span className="text-muted-foreground">{t(statusLabelKey(row.original.status))}</span>
                <span style={{ color: statusColor(row.original.shown.status) }}>
                  · {t("suspected.short", { status: lowerCase(t(statusLabelKey(row.original.shown.status))) })}
                </span>
              </span>
            ) : (
              <span
                className="font-medium"
                style={{
                  color:
                    row.original.shown.status === "operational"
                      ? "var(--muted-foreground)"
                      : statusColor(row.original.shown.status),
                }}
              >
                {t(statusLabelKey(row.original.shown.status))}
              </span>
            ),
        }),
        helper.accessor("uptime", {
          header: ({ column }) => (
            <SortHead column={column} label={t("column.uptime")} />
          ),
          sortFn: "basic",
          // Lowest uptime first, for the same reason.
          sortDescFirst: false,
          cell: ({ row }) => (
            <span className="flex min-w-40 items-center gap-3">
              <UptimeStrip buckets={row.original.buckets} />
              <span className="font-mono text-xs">
                <NumberTicker
                  locale={i18n.language}
                  value={row.original.uptime}
                  decimalPlaces={2}
                  suffix="%"
                />
              </span>
            </span>
          ),
        }),
        helper.accessor("incidents", {
          header: ({ column }) => (
            <SortHead column={column} label={t("column.incidents")} />
          ),
          sortFn: "basic",
          // Busiest provider first.
          sortDescFirst: true,
          cell: ({ getValue }) => (
            <span className="font-mono text-xs">
              <NumberTicker locale={i18n.language} value={getValue()} />
            </span>
          ),
        }),
      ]),
    [t, i18n.language],
  );

  const table = useTable({
    features,
    columns,
    data,
    // Controlled, so the sort can live in the address (roadmap 4.16).
    state: { sorting },
    onSortingChange: (updater: Updater<SortingState>) =>
      setSortWord(wordOf(typeof updater === "function" ? updater(sorting) : updater)),
    // Provider ids are what the exit animation and the FLIP measure rows by.
    getRowId: (row) => row.id,
    // A third click on a header drops the sort instead of cycling back to
    // ascending, so the configured order stays one click away.
    enableSortingRemoval: true,
    // One column at a time: five columns do not need a shift-click contract.
    enableMultiSort: false,
    // The panel a chevron opens is a detail row this view renders itself, not
    // a tree of sub-rows for the row model to flatten in — so expansion is
    // manual, and only a row with a component selection can open at all.
    manualExpanding: true,
    getRowCanExpand: (row) => row.original.monitored.length > 0,
  });

  const rows = table.getRowModel().rows;
  // A panel the operator has just closed is held open for one fold, the same
  // way a filtered-out row is held for one sink.
  const folding = useOutgoing(
    rows.filter((row) => row.getIsExpanded()).map((row) => row.id),
    FOLD_MS,
  );

  const span = useVirtualRows(
    body,
    rows.map((row) => row.id),
    windowed,
    ESTIMATED_ROW[density],
  );
  const columnCount = columns.length;

  return (
    // Roadmap 10.1: the strips in the table hatch the days the poller missed.
    <CoverageProvider coverage={summary?.dailyCoverage}>
      {/* Before the first `/status` the filter chips and the cards would sit
          over a fleet that is not there yet — the whole body waits. */}
      {status === undefined ? (
        <ViewSkeleton rows={6} />
      ) : (
      <div className="flex flex-col gap-6">
        {/* One toolbar: the filters on the left, the way to change the fleet
            on the right. The intro sentence it replaces said where that was. */}
        <div className="flex flex-wrap items-center gap-3">
          {/* providers.js:73-97 (headerRow) — a seg-pills toggle beside the
            intro line. `type="multiple"` (not "single") so Radix leaves the
            plain `aria-pressed` attribute alone instead of swapping in
            `role="radio"`/`aria-checked` — matching the codebase's own
            convention (Header.tsx's language switcher) and motion.css's
            `[data-slot="toggle-group-item"]` transition hook either way.
            Single-selection is enforced by hand below. */}
          <ToggleGroup
            type="multiple"
            value={[filter]}
            onValueChange={(next) => {
              // Clicking the already-active option yields an empty array
              // (providers.js:86's no-op guard); a real change yields the
              // newly-picked option alongside the outgoing one.
              const picked = next.find((v) => v !== filter);
              if (picked === "all" || picked === "issues") setFilter(picked);
            }}
          >
            <ToggleGroupItem value="all">{t("filter.all")}</ToggleGroupItem>
            <ToggleGroupItem value="issues">
              {t("filter.issues")}
            </ToggleGroupItem>
          </ToggleGroup>
          {/* Roadmap 5.4. Only once some provider carries a tag: a select with
              nothing to pick is a control that teaches the eye to skip it. */}
          {fleetTags.length > 0 && (
            <Select value={activeTag === "" ? "*" : activeTag} onValueChange={(next) => setTag(next === "*" ? "" : next)}>
              <SelectTrigger aria-label={t("filter.tag")} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="*">{t("filter.tag-any")}</SelectItem>
                {fleetTags.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    #{entry}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {/* Roadmap 13.1. Only once the fleet is big enough for the trade to
              be worth making: at eight providers the breathing room costs
              nothing, and a control that changes nothing visible is a control
              that teaches the operator to ignore the row it sits in. */}
          {data.length > DENSITY_FROM && (
            <ToggleGroup
              type="multiple"
              aria-label={t("density.label")}
              value={[density]}
              onValueChange={(next) => {
                const picked = next.find((value) => value !== density);
                if (picked === "comfortable" || picked === "compact") {
                  setPreferences.mutate({ density: picked });
                }
              }}
            >
              <ToggleGroupItem value="comfortable">
                {t("density.comfortable")}
              </ToggleGroupItem>
              <ToggleGroupItem value="compact">
                {t("density.compact")}
              </ToggleGroupItem>
            </ToggleGroup>
          )}
          <Link
            to={ROUTE_PATHS.settingsSection.replace(":sectionId", "services")}
            title={t("providers.intro")}
            className="ml-auto text-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
          >
            {t("settings.section.services")} <span aria-hidden="true">→</span>
          </Link>
        </div>
        {/* One reading of the fleet (dashboard-design-direction): the table.
            The card grid above it drew the same providers a second time; what
            it alone said — the authority — now sits beside each host. */}

        {/* First run and "nothing matches" are different answers, and only
            the second is a line of muted text. */}
        {all.length === 0 ? (
          <EmptyFleet />
        ) : data.length === 0 ? (
          <p className="text-muted-foreground">{t("providers.empty")}</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      aria-sort={ariaSort(header.column.getIsSorted())}
                    >
                      <table.FlexRender header={header} />
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody ref={body}>
              {span.before > 0 && (
                <tr aria-hidden="true" data-spacer="before" style={{ height: span.before }}>
                  <td colSpan={columnCount} className="p-0" />
                </tr>
              )}
              {rows.slice(span.start, span.end).map((row, offset) => {
                const index = span.start + offset;
                const isLeaving = leaving.has(row.id);
                return (
                  <Fragment key={row.id}>
                    <TableRow
                      // What useRowShift measures each row by; a key is React's
                      // own bookkeeping and never reaches the DOM.
                      data-row-id={row.id}
                      className={cn(
                        // A row that scrolls into a window is not an arrival.
                        !windowed &&
                          (isLeaving
                            ? "anim-sink"
                            : "anim-rise anim-rise-table-row"),
                      )}
                      // A row on its way out goes at once; only arrivals stagger.
                      style={{
                        animationDelay: isLeaving
                          ? "0ms"
                          : stagger(index, { base: 90, step: 30, cap: 400 }),
                      }}
                    >
                      {row.getAllCells().map((cell) => (
                        // Roadmap 13.1: compact trades the breathing room for
                        // rows on screen, which is the trade an operator with a
                        // hundred providers is already making by scrolling.
                        <TableCell
                          key={cell.id}
                          className={cn(density === "compact" && "py-1")}
                        >
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                    </TableRow>
                    {/* The panel the chevron opens. Deliberately carries no
                      `data-row-id`: useRowShift measures provider rows only, so
                      the rows below still close ranks as this one unfolds. */}
                    {(row.getIsExpanded() || folding.has(row.id)) && (
                      // No hover on the panel: TableRow's own `hover:bg-muted/50`
                      // is for a row an operator can act on, and this is content.
                      <TableRow
                        id={panelId(row.id)}
                        className="hover:bg-transparent"
                      >
                        <TableCell
                          colSpan={row.getAllCells().length}
                          className="p-0 whitespace-normal"
                        >
                          <div
                            className={
                              row.getIsExpanded() ? "anim-unfold" : "anim-fold"
                            }
                          >
                            {/* Bare on purpose: this is the clipping box, and the
                              padding belongs inside it. A `fr` track can never
                              flex below its content's base size, so padding
                              here would floor the fold at 16px and leave only
                              the fade to play. */}
                            <div>
                              <div className="px-2 pb-4">
                                <ComponentRows
                                  providerId={row.original.id}
                                  days={WINDOW_DAYS}
                                  current={row.original.components}
                                />
                              </div>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
              {span.after > 0 && (
                <tr aria-hidden="true" data-spacer="after" style={{ height: span.after }}>
                  <td colSpan={columnCount} className="p-0" />
                </tr>
              )}
            </TableBody>
          </Table>
          </div>
        )}
      </div>
      )}
    </CoverageProvider>
  );
}
