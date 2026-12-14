import type { OverallStatus } from "../../core/types.ts";
import type { Transition } from "../../light/transitions.ts";

/**
 * `isitdown report --month` — the Light edition's monthly report, as Markdown
 * (roadmap 11.3).
 *
 * Built from transitions alone: a provider's status is taken to hold from one
 * recorded change to the next, so the time it spent in each status falls out
 * of the gaps between them. Uptime is the share of the observed time spent
 * operational — the UI edition's definition, where `unknown` is not up either —
 * and the fleet figure is the unweighted mean across providers, one provider
 * one vote, as there.
 *
 * English and not a catalog key, for the reason the UI edition's monthly
 * report gives: it is a document a reader takes away and pastes into a ticket,
 * written once in the language the exports already speak.
 */

export interface ProviderMonth {
  provider: string;
  /** 0–1; `null` when no time of the month was observed. */
  uptime: number | null;
  /** Observed minutes spent anything but operational. */
  notOperationalMinutes: number;
  /** Status changes recorded this month, a first-ever reading not counted. */
  changes: number;
}

export interface IncidentSeen {
  provider: string;
  id: string;
  name: string;
  firstSeen: string;
}

export interface MonthSummary {
  month: string;
  from: string;
  to: string;
  partial: boolean;
  providers: ProviderMonth[];
  fleetUptime: number | null;
  incidents: IncidentSeen[];
}

const MINUTE = 60_000;

/** `2026-10` → its first instant, and the first instant of the month after. */
function bounds(month: string): { start: number; end: number } {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return { start: Date.UTC(year, number - 1, 1), end: Date.UTC(year, number, 1) };
}

export function summariseMonth(transitions: readonly Transition[], month: string, now: Date): MonthSummary {
  const { start, end: monthEnd } = bounds(month);
  const end = Math.min(monthEnd, Math.max(start, now.getTime()));
  const sorted = [...transitions].sort((a, b) => a.at.localeCompare(b.at));

  const byProvider = new Map<string, Transition[]>();
  for (const entry of sorted) {
    if (entry.component !== undefined) continue;
    const list = byProvider.get(entry.provider) ?? [];
    list.push(entry);
    byProvider.set(entry.provider, list);
  }

  const providers: ProviderMonth[] = [];
  for (const [provider, events] of byProvider) {
    let state: OverallStatus | undefined;
    let cursor = start;
    let observed = 0;
    let operational = 0;
    let changes = 0;
    const spend = (until: number): void => {
      if (state === undefined || until <= cursor) return;
      observed += until - cursor;
      if (state === "operational") operational += until - cursor;
    };

    for (const event of events) {
      const at = Date.parse(event.at);
      if (at >= end) break;
      if (at < start) {
        state = event.to;
        continue;
      }
      spend(at);
      state = event.to;
      cursor = at;
      if (event.from !== null) changes += 1;
    }
    spend(end);
    if (observed === 0 && changes === 0) continue;
    providers.push({
      provider,
      uptime: observed === 0 ? null : operational / observed,
      notOperationalMinutes: Math.round((observed - operational) / MINUTE),
      changes,
    });
  }
  providers.sort((a, b) => {
    if (a.uptime === null) return b.uptime === null ? a.provider.localeCompare(b.provider) : 1;
    if (b.uptime === null) return -1;
    return a.uptime - b.uptime || a.provider.localeCompare(b.provider);
  });

  const measured = providers.filter((entry) => entry.uptime !== null).map((entry) => entry.uptime as number);
  const fleetUptime = measured.length === 0 ? null : measured.reduce((sum, value) => sum + value, 0) / measured.length;

  const incidents = new Map<string, IncidentSeen>();
  for (const entry of sorted) {
    const at = Date.parse(entry.at);
    if (at < start || at >= end) continue;
    for (const incident of entry.incidents) {
      const key = JSON.stringify([entry.provider, incident.id]);
      if (!incidents.has(key)) incidents.set(key, { provider: entry.provider, id: incident.id, name: incident.name, firstSeen: entry.at });
    }
  }

  return {
    month,
    from: new Date(start).toISOString().slice(0, 10),
    to: new Date(Math.max(start, end - 1)).toISOString().slice(0, 10),
    partial: end < monthEnd,
    providers,
    fleetUptime,
    incidents: [...incidents.values()].sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || a.provider.localeCompare(b.provider)),
  };
}

const percent = (value: number | null): string => (value === null ? "—" : `${(Math.floor(value * 10_000) / 100).toFixed(2)}%`);

function duration(minutes: number): string {
  if (minutes === 0) return "0m";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days > 0 ? `${days}d` : "", hours > 0 ? `${hours}h` : "", rest > 0 ? `${rest}m` : ""].filter(Boolean).join(" ");
}

/**
 * A table cell: a pipe or a line break in a provider's own text would end it,
 * and a backslash of its own right before a pipe would cancel that escape.
 */
const cell = (text: string): string =>
  text.replace(/[\\|]/g, "\\$&").replace(/\s*\n\s*/g, " ");

const monthTitle = (month: string): string =>
  new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(bounds(month).start));

export function renderMonthlyReport(transitions: readonly Transition[], month: string, now: Date): string {
  const report = summariseMonth(transitions, month, now);
  const lines: string[] = [];
  lines.push(`# Uptime report — ${monthTitle(month)}`);
  lines.push("");
  lines.push(`Covering ${report.from} to ${report.to} (UTC), from the Light edition's transitions log.`);
  if (report.partial) {
    lines.push("");
    lines.push(`**This month is still running**, so the figures below cover only up to ${report.to}.`);
  }
  lines.push("");
  if (report.providers.length === 0) {
    lines.push("No provider was observed during the month.");
    return `${lines.join("\n")}\n`;
  }
  lines.push(`Fleet uptime: **${percent(report.fleetUptime)}**, across ${report.providers.length} provider(s).`);
  lines.push("");
  lines.push("## Providers");
  lines.push("");
  lines.push("| Provider | Uptime | Not operational | Changes |");
  lines.push("|---|--:|--:|--:|");
  for (const provider of report.providers) {
    lines.push(`| ${cell(provider.provider)} | ${percent(provider.uptime)} | ${duration(provider.notOperationalMinutes)} | ${provider.changes} |`);
  }
  lines.push("");
  lines.push("Uptime is the share of the observed time spent operational. A status is taken to");
  lines.push("hold until the next change recorded, and time before a provider's first reading is");
  lines.push("not observed.");
  lines.push("");
  lines.push("## Incidents");
  lines.push("");
  if (report.incidents.length === 0) {
    lines.push("No incident was seen open at any change during the month.");
  } else {
    lines.push("Every incident open at a recorded change during the month, newest first.");
    lines.push("");
    lines.push("| Provider | Incident | First seen |");
    lines.push("|---|---|---|");
    for (const incident of report.incidents) {
      lines.push(`| ${cell(incident.provider)} | ${cell(incident.name || incident.id)} | ${incident.firstSeen.slice(0, 16).replace("T", " ")} UTC |`);
    }
  }
  return `${lines.join("\n")}\n`;
}
