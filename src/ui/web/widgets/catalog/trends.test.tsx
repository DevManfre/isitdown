import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { DashboardGrid } from "@/components/DashboardGrid.tsx";
import type { DashboardLayout, WidgetConfig } from "../../../dashboardLayout.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values);
const none = { groups: [], providers: [] };

const status = {
  providers: [
    providerFixture({ id: "github", name: "GitHub" }),
    providerFixture({ id: "cloudflare", name: "Cloudflare" }),
    providerFixture({ id: "stripe", name: "Stripe" }),
  ],
  groups: [{ id: "pay", providers: ["stripe"], status: "operational", affected: [] }],
  pollIntervalMinutes: 5,
  lastPollAt: null,
  nextPollAt: null,
};

function show(widget: WidgetConfig, fixtures: Record<string, unknown> = {}) {
  const layout: DashboardLayout = { version: 1, widgets: [widget] };
  return renderWithProviders(<DashboardGrid layout={layout} />, { status, ...fixtures });
}

type Day = { day: string; uptime: number | null };
const days = (values: (number | null)[]): Day[] =>
  values.map((uptime, i) => ({ day: `2026-08-${String((i % 28) + 1).padStart(2, "0")}`, uptime }));
/** `before` for the thirty days before, `after` for the latest thirty. */
const series = (before: number | null, after: number | null): Day[] =>
  days([...Array.from({ length: 30 }, () => before), ...Array.from({ length: 30 }, () => after)]);
const historyOf = (providers: Record<string, Day[]>, dailyUptime: Day[] = []) => ({
  aggregateUptime: 99.5,
  dailyUptime,
  months: [],
  providers: Object.entries(providers).map(([providerId, dailySeries]) => ({
    providerId, buckets: [], uptime7: 99, uptime30: 99, uptime90: 99, sampleCount: 1, incidentCount: 0, downtimeMinutes: 0,
    dailySeries, previousUptime: null, dailyCoverage: [], coverage: null, detectionDelay: null,
  })),
});

describe("who got worse", () => {
  it("names the biggest fall and counts the rest, with the full before/after table", async () => {
    show(
      { id: "w", type: "worsened", width: "full", props: { filter: none } },
      { history: historyOf({ cloudflare: series(99.9, 99.0), github: series(99.9, 99.5), stripe: series(99.0, 99.9) }) },
    );
    expect(await screen.findByText(t("widget.worsened.conclusion", { provider: "Cloudflare", delta: t("widget.worsened.down", { points: "0.90" }), count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.worsened.tally", { down: 2, up: 1 }))).toBeInTheDocument();
    // The table rows: before, now (a link to History) and the signed change.
    expect(screen.getAllByText("99.90%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("99.00%").length).toBeGreaterThan(0);
    expect(screen.getByText(t("widget.worsened.up", { points: "0.90" }))).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Cloudflare/ }).length).toBeGreaterThan(0);
  });

  it("with a single faller, names it alone", async () => {
    show(
      { id: "w", type: "worsened", width: "full", props: { filter: none } },
      { history: historyOf({ cloudflare: series(99.9, 99.0), github: series(99.9, 99.9) }) },
    );
    expect(await screen.findByText(t("widget.worsened.alone", { provider: "Cloudflare", delta: t("widget.worsened.down", { points: "0.90" }) }))).toBeInTheDocument();
  });

  it("says the fleet is steady when nobody moved more than noise", async () => {
    show(
      { id: "w", type: "worsened", width: "full", props: { filter: none } },
      { history: historyOf({ cloudflare: series(99.9, 99.9), github: series(99.9, 99.905) }) },
    );
    expect(await screen.findByText(t("widget.worsened.steady"))).toBeInTheDocument();
    expect(screen.getByText(t("widget.worsened.tally", { down: 0, up: 0 }))).toBeInTheDocument();
  });

  it("skips a provider with a window nobody measured, and prefixes the meta with the slice", async () => {
    show(
      { id: "w", type: "worsened", width: "full", props: { filter: { groups: [], providers: ["cloudflare", "github"] } } },
      { history: historyOf({ cloudflare: series(99.9, 99.0), github: series(null, 99.9) }) },
    );
    await screen.findByText(t("widget.worsened.alone", { provider: "Cloudflare", delta: t("widget.worsened.down", { points: "0.90" }) }));
    expect(screen.queryByText(t("widget.worsened.tally", { down: 1, up: 1 }))).toBeNull();
    expect(screen.getByText(new RegExp(` · ${t("widget.worsened.meta", { count: 30 })}$`))).toBeInTheDocument();
  });
});

describe("sparklines", () => {
  it("draws one line per provider, breaking it where nothing was measured", async () => {
    // Latest thirty: ten days of record, a two-day gap, then eighteen more.
    const recentGap = days([...Array.from({ length: 10 }, () => 99.9), null, null, ...Array.from({ length: 18 }, () => 99.9)]);
    show(
      { id: "w", type: "sparklines", width: "full", props: { filter: none } },
      { history: historyOf({ cloudflare: [...series(99.9, 99.0).slice(0, 30), ...recentGap], github: series(99.9, 99.9) }) },
    );
    const line = await screen.findByRole("img", { name: t("widget.sparklines.row-label", { provider: "Cloudflare", uptime: "99.90", days: 30 }) });
    // One path per unbroken stretch.
    expect(line.querySelectorAll("path")).toHaveLength(2);
  });

  it("a provider with under thirty days before is called too young, not steady", async () => {
    show(
      { id: "w", type: "sparklines", width: "full", props: { filter: none } },
      { history: historyOf({ github: days(Array.from({ length: 40 }, () => 99.9)), stripe: days(Array.from({ length: 40 }, () => 99.9)) }) },
    );
    expect(await screen.findByText(t("widget.sparklines.young", { count: 2, providers: "GitHub, Stripe" }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.sparklines.steady"))).toBeInTheDocument();
  });

  it("a provider never measured shows a dash instead of a figure", async () => {
    show(
      { id: "w", type: "sparklines", width: "full", props: { filter: none } },
      { history: historyOf({ github: days(Array.from({ length: 60 }, () => null)) }) },
    );
    expect(await screen.findByText("—")).toBeInTheDocument();
  });

  it("an empty slice says so", async () => {
    show(
      { id: "w", type: "sparklines", width: "full", props: { filter: { groups: [], providers: ["gone"] } } },
      { history: historyOf({ github: series(99.9, 99.9) }) },
    );
    expect(await screen.findByText(t("dashboard.empty-slice"))).toBeInTheDocument();
  });

  it("the third shows the fleet's own change against the month before", async () => {
    show(
      { id: "w", type: "sparklines", width: "third", props: { filter: none } },
      { history: historyOf({ github: series(99.9, 99.9) }, series(99.0, 99.5)) },
    );
    expect(await screen.findByText(`+${"0.50"}`)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: t("widget.sparklines.fleet-label", { days: 30 }) })).toBeInTheDocument();
  });
});

describe("reliability", () => {
  const row = (providerId: string, incidents: number, previous: number, mttr: number | null, mtbf: number | null, resolved = incidents) => ({
    providerId, incidents, mttrMinutes: mttr, resolved, mtbfMinutes: mtbf, longestOutageMinutes: mttr ?? 0, downtimeMinutes: 0, previousIncidents: previous,
  });
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));

  it("reads each provider's change against the period before, and a once-only failure as such", async () => {
    show(
      { id: "w", type: "reliability", width: "full", props: { filter: none } },
      {
        reliability: {
          days: 90,
          providers: [row("cloudflare", 5, 2, 30, 1000), row("github", 3, 3, 30, 2000), row("stripe", 1, 4, 20, null), row("gone", 0, 0, null, null)],
          byWeekdayHour: grid,
        },
      },
    );
    expect(await screen.findByText(t("widget.reliability.delta", { delta: "+3" }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.reliability.same"))).toBeInTheDocument();
    expect(screen.getByText(t("widget.reliability.delta", { delta: "−3" }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.reliability.once"))).toBeInTheDocument();
    // The provider with no incident is not a row.
    expect(screen.queryByText("gone")).toBeNull();
  });

  it("a provider that is both the most frequent and the slowest is named in a single sentence", async () => {
    show(
      { id: "w", type: "reliability", width: "full", props: { filter: none } },
      { reliability: { days: 90, providers: [row("cloudflare", 10, 0, 90, 500), row("github", 2, 0, 10, 5000)], byWeekdayHour: grid } },
    );
    expect((await screen.findAllByText(t("widget.reliability.both", { provider: "Cloudflare", mtbf: "8.3 hr", mttr: "1.5 hr" })))[0]).toBeInTheDocument();
    expect(screen.queryByText(/GitHub takes longest/)).toBeNull();
  });

  it("with unresolved incidents only, repair time is a dash and nothing is averaged", async () => {
    show(
      { id: "w", type: "reliability", width: "third", props: { filter: none } },
      { reliability: { days: 90, providers: [row("github", 2, 3, null, 3000, 0)], byWeekdayHour: grid } },
    );
    expect((await screen.findAllByText("—")).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(t("widget.reliability.before", { count: 3 })))).toBeInTheDocument();
  });

  it("no incident in the window is said in words", async () => {
    show(
      { id: "w", type: "reliability", width: "full", props: { filter: none } },
      { reliability: { days: 90, providers: [row("github", 0, 0, null, null)], byWeekdayHour: grid } },
    );
    expect(await screen.findByText(t("widget.reliability.none", { days: 90 }))).toBeInTheDocument();
  });
});

describe("heartbeats", () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const job = (id: string, options: Record<string, unknown>, enabled = true) => ({ id, name: id, adapter: "heartbeat", baseUrl: "https://heartbeat.invalid", enabled, options });
  const ping = (providerId: string, minutes: number) => ({ providerId, url: null, lastPingAt: ago(minutes), pings: 2 });
  const beats = (heartbeats: unknown[]) => ({ enabled: true, tokenRevealed: false, heartbeats });
  const widget: WidgetConfig = { id: "w", type: "heartbeats", width: "full", props: {} };

  it("a job inside its grace is late, and says how long is left before it goes off", async () => {
    show(widget, { config: { services: [job("sync", { every: "15m", grace: "10m" })], channels: [] }, heartbeats: beats([ping("sync", 20)]) });
    expect(await screen.findByText(/sync is 5 min past its period and goes off in 5 min/)).toBeInTheDocument();
    expect(screen.getAllByText(t("widget.heartbeats.late", { time: "5 min" })).length).toBeGreaterThan(0);
  });

  it("a job that never called is named as such, not given an age", async () => {
    show(widget, { config: { services: [job("backup", { every: "1h" })], channels: [] }, heartbeats: beats([]) });
    expect(await screen.findByText(t("widget.heartbeats.conclusion-missed", { job: "backup", time: t("widget.heartbeats.never") }))).toBeInTheDocument();
    expect(screen.getAllByText(t("widget.heartbeats.never")).length).toBeGreaterThan(0);
  });

  it("a job with a clock that cannot be read is silent, shown with a dash for its period", async () => {
    show(widget, { config: { services: [job("broken", { every: "whenever" })], channels: [] }, heartbeats: beats([ping("broken", 1)]) });
    expect(await screen.findByText(t("widget.heartbeats.conclusion-missed", { job: "broken", time: "1 min" }))).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("all jobs on time is said in one sentence, and a disabled job is not counted", async () => {
    show(widget, {
      config: { services: [job("a", { every: "1h" }), job("b", { every: "1h" }), job("off", { every: "1h" }, false)], channels: [] },
      heartbeats: beats([ping("a", 5), ping("b", 6)]),
    });
    expect(await screen.findByText(t("widget.heartbeats.all-ok", { count: 2 }))).toBeInTheDocument();
  });

  it("the worst job comes first, ties broken by name", async () => {
    show(widget, {
      config: { services: [job("zeta", { every: "1h" }), job("alpha", { every: "1h" }), job("lost", { every: "10m" })], channels: [] },
      heartbeats: beats([ping("zeta", 5), ping("alpha", 5), ping("lost", 120)]),
    });
    await screen.findByText(/lost has gone quiet/);
    const names = screen.getAllByText(/^(zeta|alpha|lost)$/).map((n) => n.textContent);
    expect(names.slice(0, 3)).toEqual(["lost", "alpha", "zeta"]);
  });

  it("a configuration that cannot be read says so and offers a retry", async () => {
    show(widget, { errors: { config: 500 }, heartbeats: beats([]) });
    expect(await screen.findByRole("alert")).toHaveTextContent(t("widget.load-failed"));
    expect(screen.getByRole("button", { name: t("action.retry") })).toBeInTheDocument();
  });
});
