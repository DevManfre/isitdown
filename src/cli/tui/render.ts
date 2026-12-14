import { formatUtc } from "../../core/i18n/index.ts";
import { RESET, STATUS_COLOR, STATUS_KEY } from "../watch/render.ts";
import type { OverallStatus } from "../watch/schema.ts";
import type { Translate } from "../watch/watcher.ts";
import { question } from "../write/run.ts";
import type { TuiProvider } from "./schema.ts";
import { selectedProvider, visibleProviders, type TuiState } from "./state.ts";

export interface RenderContext {
  url: string;
  columns: number;
  rows: number;
  translate: Translate;
  /** Off in tests and when stdout is not a terminal; the text alone always carries the status. */
  color: boolean;
}

/**
 * One glyph per day, its height falling with the status — so the chart still
 * reads without colour (dashboard-a11y: status never by colour alone).
 */
export const DAY_GLYPH: Record<OverallStatus, string> = {
  operational: "█",
  degraded: "▆",
  partial_outage: "▄",
  major_outage: "▂",
  unknown: "·",
};

/** Components shown on the detail screen before the rest fold into "+N more" — an 80×24 screen has room for a handful. */
const MAX_COMPONENTS = 5;
const MAX_RECENT_INCIDENTS = 5;
const STATUSES = Object.keys(DAY_GLYPH) as OverallStatus[];

/** Cuts to `width` code points, ending in "…" when something was cut. */
export function fit(text: string, width: number): string {
  const chars = [...text];
  if (chars.length <= width) return text;
  return width <= 0 ? "" : chars.slice(0, width - 1).join("") + "…";
}

function pad(text: string, width: number): string {
  const fitted = fit(text, width);
  return fitted + " ".repeat(Math.max(0, width - [...fitted].length));
}

function paint(text: string, status: OverallStatus, color: boolean): string {
  return color ? `${STATUS_COLOR[status]}${text}${RESET}` : text;
}

function uptime(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value.toFixed(2)}%`;
}

function hints(state: TuiState, translate: Translate): string {
  const keys = state.view === "list" ? ["cli.tui.keys.list"] : ["cli.tui.keys.detail"];
  if (state.canWrite) keys.push("cli.tui.keys.write");
  keys.push("cli.tui.keys.quit");
  return keys.map((key) => translate(key)).join("  ");
}

/** The bottom two lines: the y/N or the last message, then the keys. */
function footer(state: TuiState, ctx: RenderContext): string[] {
  const { translate } = ctx;
  let notice = "";
  if (state.pending !== null) notice = `${question(state.pending, ctx.url)} [y/N]`;
  else if (state.message !== null) notice = "key" in state.message ? translate(state.message.key) : state.message.text;
  else if (state.error !== null) notice = state.error;
  return [fit(notice, ctx.columns), fit(hints(state, translate), ctx.columns)];
}

function listBody(state: TuiState, ctx: RenderContext, height: number): string[] {
  const { translate, columns } = ctx;
  const lines: string[] = [fit(translate("cli.tui.title", { url: ctx.url }), columns)];
  if (state.editingFilter || state.filter !== "") {
    lines.push(fit(translate("cli.tui.filter", { filter: state.filter + (state.editingFilter ? "_" : "") }), columns));
  }
  if (!state.loaded) {
    lines.push("", fit(translate("cli.tui.loading"), columns));
    return lines;
  }
  const visible = visibleProviders(state);
  if (state.providers.length === 0) {
    lines.push("", fit(translate("cli.watch.empty"), columns));
    return lines;
  }
  if (visible.length === 0) {
    lines.push("", fit(translate("cli.tui.noMatch", { filter: state.filter }), columns));
    return lines;
  }

  const statusWidth = Math.max(translate("cli.watch.table.status").length, ...STATUSES.map((s) => translate(STATUS_KEY[s]).length));
  const uptimeWidth = Math.max(translate("cli.tui.table.uptime").length, "100.00%".length);
  const mutedLabel = translate("cli.tui.muted");
  // Two for the cursor mark, two between each column; the name takes what is left.
  const nameWidth = Math.max(8, columns - 2 - statusWidth - uptimeWidth - mutedLabel.length - 6);
  const row = (mark: string, name: string, status: string, up: string, muted: string): string =>
    `${mark} ${pad(name, nameWidth)}  ${status}  ${pad(up, uptimeWidth)}  ${muted}`.trimEnd();

  lines.push(
    fit(row(" ", translate("cli.watch.table.provider"), pad(translate("cli.watch.table.status"), statusWidth), translate("cli.tui.table.uptime"), ""), columns),
  );

  // One line for the "n of m" count under the table.
  const room = Math.max(1, height - lines.length - 1);
  const start = Math.max(0, Math.min(state.cursor - Math.floor(room / 2), visible.length - room));
  for (const [offset, provider] of visible.slice(start, start + room).entries()) {
    const index = start + offset;
    const label = pad(translate(STATUS_KEY[provider.overallStatus]), statusWidth);
    lines.push(
      row(
        index === state.cursor ? "›" : " ",
        provider.name,
        paint(label, provider.overallStatus, ctx.color),
        uptime(provider.uptime90),
        provider.mutedUntil ? mutedLabel : "",
      ),
    );
  }
  lines.push(fit(translate("cli.tui.count", { shown: visible.length, total: state.providers.length }), columns));
  return lines;
}

/** The 90 days as glyph rows, as wide as the screen allows. */
function historyStrip(statuses: OverallStatus[], ctx: RenderContext): string[] {
  const width = Math.max(10, ctx.columns - 2);
  const rows: string[] = [];
  for (let i = 0; i < statuses.length; i += width) {
    rows.push(`  ${statuses.slice(i, i + width).map((s) => paint(DAY_GLYPH[s], s, ctx.color)).join("")}`);
  }
  return rows;
}

function detailBody(state: TuiState, provider: TuiProvider | undefined, ctx: RenderContext): string[] {
  const { translate, columns } = ctx;
  const detail = state.detail;
  if (provider === undefined || detail === null) return [fit(translate("cli.tui.gone"), columns)];
  const label = translate(STATUS_KEY[provider.overallStatus]);
  const muted = provider.mutedUntil ? ` · ${translate("cli.tui.detail.mutedUntil", { until: formatUtc(provider.mutedUntil) })}` : "";
  const title = `${fit(`${provider.name} — `, columns - label.length)}${paint(label, provider.overallStatus, ctx.color)}`;
  const lines: string[] = [
    title + fit(muted, columns - [...`${provider.name} — ${label}`].length),
    fit(
      [
        translate("cli.tui.detail.uptime", { uptime: uptime(provider.uptime90) }),
        provider.fetchedAt ? translate("cli.tui.detail.fetched", { at: formatUtc(provider.fetchedAt) }) : "",
      ]
        .filter((part) => part !== "")
        .join(" · "),
      columns,
    ),
  ];

  const components = provider.components ?? [];
  if (components.length > 0) {
    lines.push("", fit(translate("cli.tui.detail.components"), columns));
    const statusWidth = Math.max(...components.map((c) => translate(STATUS_KEY[c.status]).length));
    for (const component of components.slice(0, MAX_COMPONENTS)) {
      const text = pad(translate(STATUS_KEY[component.status]), statusWidth);
      lines.push(`  ${paint(text, component.status, ctx.color)}  ${fit(component.name, columns - statusWidth - 4)}`);
    }
    if (components.length > MAX_COMPONENTS) {
      lines.push(fit(`  ${translate("cli.tui.detail.more", { count: components.length - MAX_COMPONENTS })}`, columns));
    }
  }

  const active = provider.activeIncidents ?? [];
  if (active.length > 0) {
    lines.push("", fit(translate("cli.tui.detail.activeIncidents"), columns));
    for (const incident of active) lines.push(fit(`  • ${incident.name} (${incident.impact}, ${incident.status})`, columns));
  }

  lines.push("", fit(translate("cli.tui.detail.history"), columns));
  if (detail.error !== null) {
    lines.push(fit(`  ${detail.error}`, columns));
  } else if (detail.history === null) {
    lines.push(fit(`  ${translate("cli.tui.loading")}`, columns));
  } else {
    const { history } = detail;
    lines.push(...historyStrip(history.buckets.map((bucket) => bucket.status), ctx));
    lines.push(
      fit(`  ${STATUSES.map((s) => `${DAY_GLYPH[s]} ${translate(s === "unknown" ? "cli.tui.detail.noData" : STATUS_KEY[s])}`).join("  ")}`, columns),
      fit(
        `  ${translate("cli.tui.detail.summary", { incidents: history.incidentCount, minutes: history.downtimeMinutes })}`,
        columns,
      ),
    );
  }

  if (detail.incidents !== null) {
    lines.push("", fit(translate("cli.tui.detail.recentIncidents"), columns));
    if (detail.incidents.length === 0) lines.push(fit(`  ${translate("cli.tui.detail.noIncidents")}`, columns));
    for (const incident of detail.incidents.slice(0, MAX_RECENT_INCIDENTS)) {
      const state = translate(incident.resolvedAt === null ? "cli.tui.detail.ongoing" : "cli.tui.detail.resolved");
      lines.push(fit(`  ${incident.startedAt.slice(0, 10)}  ${state}  ${incident.name}`, columns));
    }
  }
  return lines;
}

/**
 * The whole screen as exactly `rows` lines no wider than `columns` — a pure
 * function of the state and the terminal's size, so a resize is just another
 * render and every screen is a text snapshot in the tests.
 */
export function render(state: TuiState, ctx: RenderContext): string[] {
  const bottom = footer(state, ctx);
  const height = Math.max(1, ctx.rows - bottom.length);
  const body =
    state.view === "list" ? listBody(state, ctx, height) : detailBody(state, selectedProvider(state), ctx);
  const screen = body.slice(0, height);
  while (screen.length < height) screen.push("");
  return [...screen, ...bottom];
}
