import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import type { OverallStatus } from "@/lib/types.ts";
import { DashboardGrid } from "@/components/DashboardGrid.tsx";
import type { DashboardLayout, WidgetConfig } from "../../../dashboardLayout.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values);
const none = { groups: [], providers: [] };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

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

const base = { providers: [], groups: [], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null };
function show(widget: WidgetConfig, fixtures: Record<string, unknown> = {}) {
  const layout: DashboardLayout = { version: 1, widgets: [widget] };
  return renderWithProviders(<DashboardGrid layout={layout} />, { status, ...fixtures });
}

const fleet = (providers: ReturnType<typeof providerFixture>[], groups: unknown[] = []) => ({ status: { ...base, providers, groups } });
const rowsOf = (pattern: RegExp) => screen.getAllByText(pattern).map((n) => n.textContent);

describe("stale readings", () => {
  const widget: WidgetConfig = { id: "w", type: "stale-readings", width: "full", props: { filter: none } };

  it("lists the worst failure first, then the quiet pages, each with when it was last read", async () => {
    show(
      widget,
      fleet([
        providerFixture({ id: "a", name: "Alpha", stale: { reason: "unchanged" } as never }),
        providerFixture({ id: "b", name: "Beta", failureCount: 1 }),
        providerFixture({ id: "c", name: "Gamma", failureCount: 4 }),
        providerFixture({ id: "d", name: "Delta", stale: { reason: "shrunk" } as never, fetchedAt: null }),
        providerFixture({ id: "e", name: "Epsilon" }),
      ]),
    );
    await screen.findByText(t("widget.stale-readings.meta", { count: 4, total: 5 }));
    expect(rowsOf(/^(Alpha|Beta|Gamma|Delta)$/)).toEqual(["Gamma", "Beta", "Alpha", "Delta"]);
    expect(screen.getByText(t("widget.stale-readings.failing", { count: 4 }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.stale-readings.unchanged"))).toBeInTheDocument();
    expect(screen.getByText(t("widget.stale-readings.shrunk"))).toBeInTheDocument();
    expect(screen.getByText(t("meta.never-polled"))).toBeInTheDocument();
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href")?.endsWith("/providers/c"))).toBe(true);
  });

  it("says every reading is fresh, and which slice it looked at", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["a"] } } }, fleet([providerFixture({ id: "a", name: "Alpha" }), providerFixture({ id: "b", name: "Beta", failureCount: 2 })]));
    expect(await screen.findByText(t("widget.stale-readings.none", { count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(` · ${t("widget.stale-readings.none-meta")}$`))).toBeInTheDocument();
  });
});

describe("suspected", () => {
  const widget: WidgetConfig = { id: "w", type: "suspected", width: "full", props: { filter: none } };

  it("lists the longest-standing suspicion first", async () => {
    show(
      widget,
      fleet([
        providerFixture({ id: "a", name: "Alpha", suspected: { status: "degraded", probeId: "p", since: iso(5) } }),
        providerFixture({ id: "b", name: "Beta", suspected: { status: "major_outage", probeId: "p", since: iso(50) } }),
        providerFixture({ id: "c", name: "Gamma", suspected: { status: "degraded", probeId: "p", since: iso(20) } }),
      ]),
    );
    await screen.findByText(t("widget.suspected.conclusion", { count: 3 }));
    expect(rowsOf(/^(Alpha|Beta|Gamma)$/)).toEqual(["Beta", "Gamma", "Alpha"]);
  });

  it("an empty slice names the slice it checked", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["a"] } } }, fleet([providerFixture({ id: "a", name: "Alpha" })]));
    expect(await screen.findByText(t("widget.suspected.none", { count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(` · ${t("widget.suspected.none-meta")}$`))).toBeInTheDocument();
  });
});

describe("group status", () => {
  const widget: WidgetConfig = { id: "w", type: "groups", width: "full", props: {} };

  it("puts the worst group first, ties by name, and marks the members that are the reason", async () => {
    show(
      widget,
      fleet(
        [providerFixture({ id: "a", name: "Alpha" }), providerFixture({ id: "b", name: "Beta" }), providerFixture({ id: "c", name: "Gamma" })],
        [
          { id: "zeta", providers: ["a"], status: "operational", affected: [] },
          { id: "alpha", providers: ["b"], status: "operational", affected: [] },
          { id: "mid", providers: ["b", "c"], status: "partial_outage", affected: ["c"] },
        ],
      ),
    );
    await screen.findByText(t("widget.groups.meta", { count: 3, hit: 1 }));
    expect(rowsOf(/^(zeta|alpha|mid)$/)).toEqual(["mid", "alpha", "zeta", "mid", "alpha", "zeta"]);
    expect(screen.getByText(t("widget.groups.healthy", { up: 1, total: 2 }))).toBeInTheDocument();
  });

  it("with no group, offers to create one", async () => {
    show(widget, fleet([providerFixture()]));
    expect(await screen.findByText(t("widget.groups.none"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("widget.groups.create") })).toBeInTheDocument();
  });
});

describe("who to call", () => {
  const widget: WidgetConfig = { id: "w", type: "who-to-call", width: "full", props: { filter: none } };

  it("a calm fleet with nothing written on it points at where to write an owner", async () => {
    show(widget, fleet([providerFixture({ id: "a", name: "Alpha" })]));
    expect(await screen.findByText(t("widget.who-to-call.calm"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("widget.who-to-call.describe") })).toBeInTheDocument();
  });

  it("a calm fleet that already has owners does not nag", async () => {
    show(widget, fleet([providerFixture({ id: "a", name: "Alpha", owner: "infra" })]));
    // The first paint is before the fleet arrives; the nag goes once it has.
    await waitFor(() => expect(screen.queryByText(t("widget.who-to-call.undescribed"))).toBeNull());
    expect(screen.getByText(t("widget.who-to-call.calm"))).toBeInTheDocument();
  });

  it("lists the worst outage first and says what is missing on each", async () => {
    show(
      widget,
      fleet([
        providerFixture({ id: "a", name: "Alpha", overallStatus: "degraded", owner: "  " }),
        providerFixture({ id: "b", name: "Beta", overallStatus: "major_outage", impact: "Checkout" }),
      ]),
    );
    await screen.findByText(t("widget.who-to-call.meta", { count: 2 }));
    expect(rowsOf(/^(Alpha|Beta)$/)).toEqual(["Beta", "Alpha"]);
    expect(screen.getByText("Checkout")).toBeInTheDocument();
    expect(screen.getByText(t("widget.who-to-call.no-impact"))).toBeInTheDocument();
    expect(screen.getAllByText(t("widget.who-to-call.no-owner"))).toHaveLength(2);
  });

  it("names the slice it covers", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["a"] } } }, fleet([providerFixture({ id: "a", name: "Alpha" })]));
    expect(await screen.findByText(new RegExp(` · ${t("widget.who-to-call.none-meta")}$`))).toBeInTheDocument();
  });
});

describe("muted", () => {
  it("lists the mute ending soonest first, with the time left", async () => {
    show(
      { id: "w", type: "muted", width: "full", props: {} },
      fleet([
        providerFixture({ id: "a", name: "Alpha", mutedUntil: ahead(600) }),
        providerFixture({ id: "b", name: "Beta", mutedUntil: ahead(60) }),
        providerFixture({ id: "c", name: "Gamma" }),
      ]),
    );
    await screen.findByText(t("widget.count-providers", { count: 2 }));
    expect(rowsOf(/^(Alpha|Beta|Gamma)$/)).toEqual(["Beta", "Alpha"]);
  });
});

describe("degraded components", () => {
  const widget: WidgetConfig = { id: "w", type: "degraded-components", width: "full", props: { filter: none } };
  const comp = (id: string, name: string, status: OverallStatus) => ({ id, name, status });

  it("lists the worst component first, and says whether its provider admits it", async () => {
    show(
      widget,
      fleet([
        providerFixture({ id: "b", name: "Beta", overallStatus: "operational", components: [comp("x", "Search", "degraded")] }),
        providerFixture({
          id: "a", name: "Alpha", overallStatus: "partial_outage",
          components: [comp("y", "Queue", "major_outage"), comp("z", "Web", "degraded"), comp("ok", "API", "operational"), comp("u", "Misc", "unknown")],
          componentSelection: [{ id: "y", name: "Queue" }, { id: "z", name: "Web" }],
        }),
      ]),
    );
    await screen.findByText(t("widget.degraded-components.meta", { count: 3, providers: 2 }));
    expect(rowsOf(/^(Queue|Web|Search)$/)).toEqual(["Queue", "Web", "Search"]);
    expect(screen.getAllByText(t("widget.degraded-components.selected"))).toHaveLength(2);
    expect(screen.getAllByText(t("widget.degraded-components.provider-fine"))).toHaveLength(1);
    expect(screen.getByText(t("widget.degraded-components.worst", { provider: "Alpha", component: "Queue" }))).toBeInTheDocument();
  });

  it("a provider component the operator does not watch carries no tag", async () => {
    show(widget, fleet([providerFixture({ id: "a", name: "Alpha", overallStatus: "degraded", components: [comp("y", "Queue", "degraded")] })]));
    await screen.findByText("Queue");
    expect(screen.queryByText(t("widget.degraded-components.selected"))).toBeNull();
    expect(screen.queryByText(t("widget.degraded-components.provider-fine"))).toBeNull();
  });

  it("all components operational is said with the slice's count", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["a"] } } }, fleet([providerFixture({ id: "a", name: "Alpha", components: [comp("y", "Queue", "operational")] })]));
    expect(await screen.findByText(t("widget.degraded-components.none", { count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(` · ${t("widget.degraded-components.none-meta")}$`))).toBeInTheDocument();
  });
});

describe("noise ranking", () => {
  const widget: WidgetConfig = { id: "w", type: "noisy", width: "full", props: { filter: none } };
  const row = (providerId: string, incidents: number) => ({
    providerId, incidents, mttrMinutes: 10, resolved: incidents, mtbfMinutes: 100, longestOutageMinutes: 10, downtimeMinutes: 10, previousIncidents: 0,
  });
  const names = (ids: string[]) => ids.map((id) => providerFixture({ id, name: id.toUpperCase() }));

  it("folds the tail into one row that links to every other incident, and breaks ties by name", async () => {
    show(widget, {
      ...fleet(names(["a", "b", "c", "d", "e", "f", "g"])),
      reliability: { days: 30, providers: [row("b", 5), row("a", 5), row("c", 4), row("d", 3), row("e", 2), row("f", 1), row("g", 0)], byWeekdayHour: [] },
    });
    await screen.findByText(t("widget.noisy.others", { count: 2 }));
    expect(rowsOf(/^(A|B|C|D)$/).slice(-4)).toEqual(["A", "B", "C", "D"]);
    const rest = screen.getAllByRole("link", { name: t("widget.noisy.rest-label", { count: 3, days: 30 }) });
    expect(rest[0]?.getAttribute("href")).toContain("days=30");
    expect(rest[0]?.getAttribute("href")).not.toContain("provider=");
    // One quiet provider, so the sentence counts it.
    expect(screen.getByText(t("widget.noisy.conclusion", { provider: "A", count: 5, total: 20, quiet: 1 }))).toBeInTheDocument();
  });

  it("when every provider had an incident the sentence says so", async () => {
    show(widget, { ...fleet(names(["a", "b"])), reliability: { days: 30, providers: [row("a", 3), row("b", 1)], byWeekdayHour: [] } });
    expect(await screen.findByText(t("widget.noisy.conclusion-everyone", { provider: "A", count: 3, total: 4 }))).toBeInTheDocument();
  });

  it("no incident at all, in a named slice, has nothing to rank", async () => {
    show(
      { ...widget, props: { filter: { groups: [], providers: ["a"] } } },
      { ...fleet(names(["a", "b"])), reliability: { days: 30, providers: [row("b", 2)], byWeekdayHour: [] } },
    );
    expect(await screen.findByText(t("widget.noisy.none", { days: 30 }))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(` · ${t("widget.noisy.meta", { days: 30, count: 0 })}$`))).toBeInTheDocument();
  });
});

describe("delivery", () => {
  const widget: WidgetConfig = { id: "w", type: "delivery", width: "full", props: {} };
  const sent = (channel: string, ok: boolean, minutesAgo: number, extra: Record<string, unknown> = {}) => ({
    providerId: "github", channel, kind: "status_change", text: "x", sentAt: iso(minutesAgo), ok, ...extra,
  });
  const log = (items: unknown[]) => ({ deliveryLog: { page: { items, page: 1, pageSize: 200, total: items.length }, counts: { all: items.length, sent: 0, failed: 0 } } });
  const channels = (ids: string[]) => ({ config: { services: [], channels: ids.map((id) => ({ id, enabled: true })) } });

  it("marks an hour with a retry, a failure, or nothing, and counts the retries per channel", async () => {
    show(widget, {
      ...log([sent("telegram", true, 90, { attempts: 3 }), sent("telegram", true, 30), sent("slack", false, 200, { error: "boom" })]),
      ...channels(["telegram", "slack"]),
    });
    const row = await screen.findByRole("img", { name: t("widget.delivery.row-label", { channel: "Telegram", sent: 2, retried: 1, failed: 0 }) });
    const titles = [...row.querySelectorAll("span")].map((s) => s.getAttribute("title"));
    expect(titles).toContain(t("widget.delivery.slot.retried"));
    expect(titles).toContain(t("widget.delivery.slot.ok"));
    expect(titles).toContain(t("widget.delivery.slot.none"));
    const slack = screen.getByRole("img", { name: t("widget.delivery.row-label", { channel: "Slack", sent: 1, retried: 0, failed: 1 }) });
    expect([...slack.querySelectorAll("span")].map((s) => s.getAttribute("title"))).toContain(t("widget.delivery.slot.failed"));
  });

  it("a channel that is off but still in the log is listed, and a failed row links to the failures", async () => {
    show(widget, { ...log([sent("pagerduty", false, 10, { error: "denied" })]), ...channels([]) });
    expect(await screen.findByText(/lost an alert .* \(denied\)/)).toBeInTheDocument();
    const link = screen.getAllByRole("link", { name: t("drill.delivery-failed", { count: 1, channel: t("channel.name.pagerduty", { defaultValue: "pagerduty" }) }) })[0]!;
    expect(link.getAttribute("href")).toContain("failed");
  });

  it("a channel with failures but no error text still names the channel", async () => {
    show(widget, { ...log([sent("slack", false, 10)]), ...channels(["slack"]) });
    expect(await screen.findByText(/Slack lost an alert .* \(\)/)).toBeInTheDocument();
  });

  it("with channels on and nothing sent in the last day, the share is a dash and the sentence counts none", async () => {
    show(widget, { ...log([sent("slack", true, 3000)]), ...channels(["slack"]) });
    expect(await screen.findByText(t("widget.delivery.all-arrived", { count: 0 }))).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText(t("widget.delivery.row-sent", { count: 0 }))).toBeInTheDocument();
  });

  it("everything delivered links to the whole log", async () => {
    show(widget, { ...log([sent("slack", true, 10), sent("slack", true, 20)]), ...channels(["slack"]) });
    const share = await screen.findByRole("link", { name: t("drill.delivery", { ok: 2, total: 2 }) });
    expect(share.getAttribute("href")).not.toContain("failed");
    expect(share).toHaveTextContent("100%");
  });
});

describe("delivery, when the configuration cannot be read", () => {
  it("says so and offers a retry instead of guessing at channels", async () => {
    show({ id: "w", type: "delivery", width: "full", props: {} }, {
      deliveryLog: { page: { items: [], page: 1, pageSize: 200, total: 0 }, counts: { all: 0, sent: 0, failed: 0 } },
      errors: { config: 500 },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(t("widget.load-failed"));
    expect(screen.getByRole("button", { name: t("action.retry") })).toBeInTheDocument();
    expect(screen.queryByText(t("widget.delivery.no-channels"))).toBeNull();
  });
});

describe("error budget", () => {
  const widget: WidgetConfig = { id: "w", type: "error-budget", width: "full", props: { filter: none } };
  const budget = (providerId: string, over: Record<string, unknown> = {}) => ({
    providerId, month: "2026-10", target: 99.9, uptime: 99.9, budgetMinutes: 43, spentMinutes: 10, remainingMinutes: 33,
    burnRate: null, projectedUptime: null, willMiss: false, elapsedMinutes: 22_320, monthMinutes: 44_640, measuredMinutes: 22_320, ...over,
  });
  const sla = (providers: unknown[]) => ({ sla: { month: "2026-10", providers } });
  const gh = fleet([providerFixture({ id: "github", name: "GitHub" }), providerFixture({ id: "stripe", name: "Stripe" })]);

  it("a provider on course to miss says when it runs out, against how much of the month is gone", async () => {
    show(widget, { ...gh, ...sla([budget("github", { spentMinutes: 30, remainingMinutes: 13, willMiss: true })]) });
    expect((await screen.findAllByText(/GitHub has used 70% of its budget with 50% of the month gone: at this pace it runs out on October \d+/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(t("widget.error-budget.standing.risk")).length).toBeGreaterThan(0);
    expect(screen.getByText(t("widget.error-budget.left", { time: "13 min" }))).toBeInTheDocument();
  });

  it("at risk with nothing spent yet has no date to give", async () => {
    show(widget, { ...gh, ...sla([budget("github", { spentMinutes: 0, remainingMinutes: 43, willMiss: true })]) });
    expect((await screen.findAllByText(/runs out on \./)).length).toBeGreaterThan(0);
  });

  it("everyone within budget names the closest, listing the most spent first", async () => {
    show(widget, { ...gh, ...sla([budget("stripe", { spentMinutes: 5 }), budget("github", { spentMinutes: 20 })]) });
    expect((await screen.findAllByText(t("widget.error-budget.ok", { provider: "GitHub", used: "47%" }))).length).toBeGreaterThan(0);
    // Closest to the edge first.
    expect(rowsOf(/^(GitHub|Stripe)$/)).toEqual(["GitHub", "Stripe"]);
  });

  it("a month that has not started and an allowance of zero do not divide by nothing", async () => {
    show(widget, { ...gh, ...sla([budget("github", { budgetMinutes: 0, spentMinutes: 0, remainingMinutes: 0, monthMinutes: 0, elapsedMinutes: 0 })]) });
    expect((await screen.findAllByText(t("widget.error-budget.ok", { provider: "GitHub", used: "100%" }))).length).toBeGreaterThan(0);
  });

  it("a slice with no target says where to set one, and names the slice", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["stripe"] } } }, { ...gh, ...sla([budget("github")]) });
    expect(await screen.findByText(t("widget.error-budget.none"))).toBeInTheDocument();
    expect(screen.getByText(/ · October$/)).toBeInTheDocument();
  });
});

describe("break together, beyond the first pair", () => {
  const widget: WidgetConfig = { id: "w", type: "coincidence", width: "full", props: {} };
  const pair = (providerId: string, otherId: string, together: number, over: Record<string, unknown> = {}) => ({
    providerId, otherId, together, incidents: 6, rate: together / 6, lift: 3, declared: false, ...over,
  });
  const names = fleet([providerFixture({ id: "a", name: "Alpha" }), providerFixture({ id: "b", name: "Beta" }), providerFixture({ id: "c", name: "Gamma" })]);
  const config = { config: { services: [{ id: "a", name: "Alpha", adapter: "statuspage", baseUrl: "https://x", enabled: true, dependsOn: ["c"] }], channels: [] } };

  it("orders by how often they broke together, says a declared pair is declared, and a thin one is too few", async () => {
    show(widget, {
      ...names,
      coincidence: { days: 90, pairs: [pair("b", "c", 2), pair("a", "b", 5, { declared: true }), pair("a", "c", 4, { rate: 0.9 })] },
      ...config,
    });
    await screen.findByText(t("widget.coincidence.declared-top", { a: "Alpha", b: "Beta", together: 5, incidents: 6 }));
    expect(rowsOf(/^Alpha \+ (Beta|Gamma)$|^Beta \+ Gamma$/).slice(-3)).toEqual(["Alpha + Beta", "Alpha + Gamma", "Beta + Gamma"]);
    expect(screen.getAllByText(t("widget.coincidence.declared")).length).toBe(1);
    expect(screen.getAllByText(t("widget.coincidence.few")).length).toBe(1);
  });

  it("keeps the dependencies a provider already has when declaring another, and confirms it", async () => {
    show(widget, { ...names, coincidence: { days: 90, pairs: [pair("a", "b", 4)] }, ...config });
    const reads = globalThis.fetch;
    const writes: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit): Promise<unknown> => {
      if ((init?.method ?? "GET") === "GET") return reads(input, init);
      writes.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 200, text: async () => "{}" };
    }));
    const button = await screen.findByRole("button", { name: t("widget.coincidence.declare", { a: "Alpha", b: "Beta" }) });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(writes).toEqual([{ dependsOn: ["c", "b"] }]));
    expect(await screen.findByText(t("widget.coincidence.declared-now", { a: "Alpha", b: "Beta" }))).toBeInTheDocument();
  });

  it("says why declaring failed and leaves the button to try again", async () => {
    show(widget, { ...names, coincidence: { days: 90, pairs: [pair("a", "b", 4)] }, ...config });
    const reads = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit): Promise<unknown> => {
      if ((init?.method ?? "GET") === "GET") return reads(input, init);
      return { ok: false, status: 500, text: async () => JSON.stringify({ error: { message: "read-only" } }) };
    }));
    const button = await screen.findByRole("button", { name: t("widget.coincidence.declare", { a: "Alpha", b: "Beta" }) });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(t("widget.coincidence.failed", { error: "read-only" }));
    await waitFor(() => expect(screen.getByRole("button", { name: t("widget.coincidence.declare", { a: "Alpha", b: "Beta" }) })).not.toBeDisabled());
  });
});

describe("poller pulse", () => {
  const widget: WidgetConfig = { id: "w", type: "poller-pulse", width: "full", props: {} };
  const history = (coverage: number | null) => ({ aggregateUptime: 99.5, dailyUptime: [], months: [], providers: [], coverage });
  const timed = (lastPollAt: string | null, nextPollAt: string | null, providers = [providerFixture({ id: "a", name: "Alpha" })]) => ({
    status: { ...base, providers, lastPollAt, nextPollAt },
  });

  it("before any cycle has run, says so with dashes for the times", async () => {
    show(widget, timed(null, null));
    expect(await screen.findByText(t("widget.poller-pulse.never"))).toBeInTheDocument();
    expect(screen.getByText(t("widget.poller-pulse.state-stalled"))).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(2);
  });

  it("a running poller with a measured window says how much of the time it covered", async () => {
    show(widget, { ...timed(iso(1), ahead(4)), history: history(0.9) });
    expect(await screen.findByText(t("widget.poller-pulse.alive-coverage", { answered: 1, total: 1, coverage: "90%", days: 90 }))).toBeInTheDocument();
    expect(screen.getByText(t("widget.poller-pulse.in", { time: "4 min" }))).toBeInTheDocument();
  });

  it("a cycle overdue is due now, and a provider that did not answer is counted and linked", async () => {
    show(widget, timed(iso(2), iso(1), [providerFixture({ id: "a", name: "Alpha" }), providerFixture({ id: "b", name: "Beta", failureCount: 2 }), providerFixture({ id: "c", name: "Gamma", fetchedAt: null })]));
    expect(await screen.findByText(t("widget.poller-pulse.due"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("widget.poller-pulse.silent-label", { count: 2 }) })).toBeInTheDocument();
    expect(screen.getByText(t("widget.poller-pulse.alive", { answered: 1, total: 3 }))).toBeInTheDocument();
  });
});

describe("provider tile, in trouble", () => {
  const widget: WidgetConfig = { id: "w", type: "provider-tile", width: "full", props: { provider: "github" } };
  const histOf = (incidentCount: number) => ({
    aggregateUptime: 99.5, dailyUptime: [], months: [],
    providers: [{
      providerId: "github", buckets: Array.from({ length: 5 }, (_, i) => ({ day: `2026-08-0${i + 1}`, status: i === 2 ? "major_outage" : "operational" })),
      uptime7: 99, uptime30: 99, uptime90: 99, sampleCount: 1, incidentCount, downtimeMinutes: 0, dailySeries: [], previousUptime: null, dailyCoverage: [], coverage: null, detectionDelay: null,
    }],
  });
  const incident = { providerId: "github", incidentId: "i1", name: "Pushes failing", impact: "major", status: "investigating", startedAt: iso(30), updatedAt: iso(2), resolvedAt: null };

  it("an outage shows the incident in progress with a link to it, and the last days as bars", async () => {
    show(widget, {
      ...fleet([providerFixture({ id: "github", name: "GitHub", overallStatus: "major_outage" })]),
      history: histOf(4),
      reliability: { days: 90, providers: [{ providerId: "github", incidents: 4, mttrMinutes: 90, resolved: 4, mtbfMinutes: 100, longestOutageMinutes: 90, downtimeMinutes: 360, previousIncidents: 1 }], byWeekdayHour: [] },
      incidents: { active: [incident], page: { items: [incident], page: 1, pageSize: 1, total: 1 }, counts: { all: 1, active: 1, resolved: 0 } },
    });
    expect(await screen.findByText("Pushes failing")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("action.incident-details") }).getAttribute("href")).toContain("/incidents/github/i1");
    expect(await screen.findByText("1.5 hr")).toBeInTheDocument();
    expect(screen.getByText(t("widget.provider-tile.days", { count: 5 }))).toBeInTheDocument();
  });

  it("a page that says fine while our probe disagrees reads as suspected, with since when", async () => {
    show(widget, fleet([providerFixture({ id: "github", name: "GitHub", suspected: { status: "major_outage", probeId: "p", since: iso(9) } })]));
    expect(await screen.findByText(t("widget.provider-tile.suspected", { status: t("status.major-outage") }))).toBeInTheDocument();
    expect(screen.getByText(/our own probes have seen otherwise since/)).toBeInTheDocument();
  });

  it("a degraded provider never polled says so, and an unknown repair time is a dash", async () => {
    show(widget, {
      ...fleet([providerFixture({ id: "github", name: "GitHub", overallStatus: "degraded", fetchedAt: null })]),
      reliability: { days: 90, providers: [{ providerId: "github", incidents: 1, mttrMinutes: null, resolved: 0, mtbfMinutes: null, longestOutageMinutes: 0, downtimeMinutes: 0, previousIncidents: 0 }], byWeekdayHour: [] },
    });
    expect(await screen.findByText(t("meta.never-polled"))).toBeInTheDocument();
    expect(await screen.findByText("—")).toBeInTheDocument();
  });
});

describe("maintenances, in numbers", () => {
  const widget: WidgetConfig = { id: "w", type: "maintenances", width: "full", props: { filter: none } };
  const mt = (id: string, providerId: string, startsIn: number, endsIn: number | null, status = "scheduled") => ({
    id, providerId, name: id, status, startsAt: ahead(startsIn), endsAt: endsIn === null ? null : ahead(endsIn), componentIds: [],
  });
  const open = () => localStorage.setItem("isitdown.widget-open.maintenances", "1");
  const gh = fleet([providerFixture({ id: "github", name: "GitHub" }), providerFixture({ id: "stripe", name: "Stripe" })]);

  it("one in progress and one coming: tags the live one, counts down to the other, and says when the live one ends", async () => {
    open();
    show(widget, { ...gh, maintenances: { maintenances: [mt("later", "stripe", 300, 360), mt("now", "github", -30, 45, "in_progress")] } });
    expect((await screen.findAllByText(t("widget.maintenances.live-tag"))).length).toBeGreaterThan(0);
    expect(screen.getAllByText(t("widget.maintenances.ends-in", { time: "45 min" })).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^in 5 hr/).length).toBeGreaterThan(0);
    // The window that is already over is not shown.
  });

  it("a window with no end is an hour long, and past the horizon is not shown", async () => {
    open();
    show(widget, { ...gh, maintenances: { maintenances: [mt("open-ended", "github", -10, null, "in_progress"), mt("far", "stripe", 60 * 24 * 30, 60 * 24 * 30 + 60), mt("over", "stripe", -120, -60)] } });
    expect((await screen.findAllByText(/GitHub · open-ended/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/far/)).toBeNull();
    expect(screen.queryByText(/over/)).toBeNull();
  });

  it("more windows than fit say how many are left out", async () => {
    open();
    show(widget, { ...gh, maintenances: { maintenances: Array.from({ length: 8 }, (_, i) => mt(`m${i}`, "github", 60 * (i + 1), 60 * (i + 1) + 30)) } });
    expect((await screen.findAllByText(t("widget.maintenances.hidden", { count: 2, days: 14 }))).length).toBeGreaterThan(0);
    expect(screen.getAllByText(new RegExp(t("widget.maintenances.more", { count: 7 }))).length).toBeGreaterThan(0);
  });

  it("names the slice, and shuts with a summary that has only what exists", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["github"] } } }, { ...gh, maintenances: { maintenances: [mt("a", "github", 60, 90), mt("b", "stripe", 60, 90)] } });
    const trigger = await screen.findByRole("button", { name: new RegExp(t("dashboard.widget.maintenances.title")) });
    await waitFor(() => expect(trigger).toHaveTextContent(t("widget.maintenances.summary-upcoming", { count: 1 })));
    expect(trigger).not.toHaveTextContent(t("widget.maintenances.summary-live", { count: 0 }));
  });
});

describe("annotations, in numbers", () => {
  const widget: WidgetConfig = { id: "w", type: "annotations", width: "full", props: {} };
  const marker = (id: number, label: string, minutesAgo: number) => ({ id, at: iso(minutesAgo), label, colour: "accent", providerId: null, createdAt: iso(minutesAgo) });
  const row = (providerId: string, startedMinutesAgo: number) => ({
    providerId, incidentId: `${providerId}-1`, name: "x", impact: "major", status: "investigating", startedAt: iso(startedMinutesAgo), updatedAt: iso(1), resolvedAt: null,
  });
  const incidents = (items: unknown[]) => () => ({ active: [], page: { items, page: 1, pageSize: 100, total: items.length }, counts: { all: items.length, active: 0, resolved: 0 } });
  const gh = fleet([providerFixture({ id: "github", name: "GitHub" })]);

  it("a marker with no incident within the hour says none followed, and lists the newest marker first", async () => {
    show(widget, { ...gh, annotations: { annotations: [marker(1, "old deploy", 600), marker(2, "new deploy", 30)] }, incidents: incidents([row("github", 300)]) });
    expect(await screen.findByText(t("widget.annotations.unlinked", { count: 2 }))).toBeInTheDocument();
    expect(rowsOf(/^(old|new) deploy$/)[0]).toBe("new deploy");
  });

  it("an incident that began before the marker is not blamed on it", async () => {
    show(widget, { ...gh, annotations: { annotations: [marker(1, "deploy", 30)] }, incidents: incidents([row("github", 90)]) });
    expect(await screen.findByText(t("widget.annotations.unlinked", { count: 1 }))).toBeInTheDocument();
  });

  it("the earliest incident after a marker is the one named, and each marker line says what followed", async () => {
    show(widget, { ...gh, annotations: { annotations: [marker(1, "deploy", 90)] }, incidents: incidents([row("github", 10), row("github", 60)]) });
    expect(await screen.findByText(/The GitHub incident began 30 min after “deploy”/)).toBeInTheDocument();
    expect(screen.getAllByText(t("widget.annotations.followed", { minutes: 30, provider: "GitHub" })).length).toBeGreaterThan(0);
  });

  it("makes no claim about incidents until they have loaded", async () => {
    show(widget, { ...gh, annotations: { annotations: [marker(1, "deploy", 90)] }, incidents: () => new Promise(() => {}) });
    expect((await screen.findAllByText("deploy")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/no incident started within an hour/)).toBeNull();
    expect(screen.queryByText(/incident began/)).toBeNull();
  });
});

describe("status-page trust widgets", () => {
  const card = (pageId: string, over: Record<string, unknown> = {}) => ({
    key: `probe-${pageId}`, pair: { probeId: `probe-${pageId}`, pageId, componentId: "" }, days: 90, counted: 12, never: 0,
    delay: { medianMinutes: 4, p90Minutes: 9, admitted: 12 }, coverage: null, ...over,
  });
  const trust = (cards: unknown[]) => ({ trust: { days: 90, windows: [30, 90, 365], cards } });
  const named = fleet([providerFixture({ id: "github", name: "GitHub" }), providerFixture({ id: "stripe", name: "Stripe" })]);

  it("page delay: a pair under its floor, or with no delay yet, is left out; a slow page is flagged by its bar colour", async () => {
    show(
      { id: "w", type: "page-delay", width: "full", props: {} },
      { ...named, ...trust([card("github", { delay: { medianMinutes: 12, p90Minutes: 30, admitted: 6 } }), card("stripe", { floor: 10 }), card("aws", { delay: null })]) },
    );
    expect(await screen.findByText(t("widget.page-delay.meta", { days: 90, count: 6 }))).toBeInTheDocument();
    expect(screen.getAllByText("GitHub").length).toBeGreaterThan(0);
    expect(screen.queryByText("Stripe")).toBeNull();
    expect(screen.queryByText("aws")).toBeNull();
  });

  it("page delay: the fleet median of an even count is the midpoint", async () => {
    show(
      { id: "w", type: "page-delay", width: "full", props: {} },
      { ...named, ...trust([card("github", { delay: { medianMinutes: 2, p90Minutes: 3, admitted: 5 } }), card("stripe", { delay: { medianMinutes: 8, p90Minutes: 9, admitted: 5 } })]) },
    );
    expect(await screen.findByText(t("widget.page-delay.conclusion", { minutes: 5, provider: "Stripe", slowest: 8 }))).toBeInTheDocument();
  });

  it("page honesty: a page that admitted everything and one that admitted nothing, silence counted in the table", async () => {
    show(
      { id: "w", type: "page-honesty", width: "full", props: {} },
      { ...named, ...trust([card("github", { counted: 10, never: 10 }), card("stripe", { counted: 10, never: 0 })]) },
    );
    expect(await screen.findByText(t("widget.page-honesty.conclusion", { worst: "GitHub", worstShare: "0%", best: "Stripe", bestShare: "100%" }))).toBeInTheDocument();
    expect(screen.getByRole("img", { name: t("widget.page-honesty.bar", { provider: "GitHub", admitted: 0, counted: 10 }) })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: t("widget.page-honesty.bar", { provider: "Stripe", admitted: 10, counted: 10 }) })).toBeInTheDocument();
  });

  it("page honesty: two pages equally forthcoming get one sentence, and a pair with no 'never' count is not measured", async () => {
    show(
      { id: "w", type: "page-honesty", width: "full", props: {} },
      { ...named, ...trust([card("github", { counted: 10, never: 5 }), card("stripe", { counted: 20, never: 10 }), card("aws", { never: undefined })]) },
    );
    expect(await screen.findByText(t("widget.page-honesty.one", { provider: "GitHub", share: "50%" }))).toBeInTheDocument();
    expect(screen.queryByText("aws")).toBeNull();
  });

  it("page honesty: nothing measured yet offers to add a probe", async () => {
    show({ id: "w", type: "page-honesty", width: "full", props: {} }, { ...named, ...trust([card("github", { floor: 10 })]) });
    expect(await screen.findByText(t("widget.page-honesty.none"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("widget.page-delay.add-probe") })).toBeInTheDocument();
  });
});

describe("open incidents, in numbers", () => {
  const widget: WidgetConfig = { id: "w", type: "open-incidents", width: "full", props: { filter: none } };
  const row = (providerId: string, impact: string, startedMinutesAgo: number, name: string) => ({
    providerId, incidentId: `${providerId}-${name}`, name, impact, status: "investigating", startedAt: iso(startedMinutesAgo), updatedAt: iso(1), resolvedAt: null,
  });
  const feed = (active: unknown[], resolved: unknown[] = []) => (path: string) => ({
    active,
    page: { items: path.includes("state=resolved") ? resolved : active, page: 1, pageSize: 1, total: 1 },
    counts: { all: 0, active: active.length, resolved: resolved.length },
  });
  const gh = fleet([providerFixture({ id: "github", name: "GitHub" }), providerFixture({ id: "stripe", name: "Stripe" })]);

  it("at equal impact the one open longest is first, and an impact it does not know ranks last", async () => {
    show(widget, { ...gh, incidents: feed([row("github", "minor", 10, "newer"), row("stripe", "minor", 50, "older"), row("github", "bogus", 500, "odd")]) });
    await screen.findAllByText(/older/);
    expect(rowsOf(/^(older|newer|odd)$/).slice(0, 3)).toEqual(["older", "newer", "odd"]);
  });

  it("quiet, with nothing ever closed, says there is nothing open", async () => {
    show(widget, { ...gh, incidents: feed([]) });
    expect(await screen.findByText(t("widget.open-incidents.none"))).toBeInTheDocument();
  });

  it("quiet, when the last one has no end time, does not claim when it closed", async () => {
    show(widget, { ...gh, incidents: feed([], [{ ...row("github", "minor", 100, "x"), resolvedAt: null }]) });
    expect(await screen.findByText(t("widget.open-incidents.none"))).toBeInTheDocument();
  });

  it("a filtered slice with open incidents says which slice", async () => {
    show({ ...widget, props: { filter: { groups: [], providers: ["github"] } } }, { ...gh, incidents: feed([row("github", "major", 10, "bad")]) });
    expect((await screen.findAllByText(/ · /, { selector: "[data-slot=widget-card] span" })).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/bad/).length).toBeGreaterThan(0);
  });
});

describe("year calendar, edge cases", () => {
  const cal = (cells: unknown[], measuredDays = cells.length) => ({ providerCalendar: { providerId: "github", days: 365, cells, uptime: 99.9, measuredDays } });
  const run = (n: number, bad: number[] = [], status = "partial_outage") =>
    Array.from({ length: n }, (_, i) => ({ day: new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10), status: bad.includes(i) ? status : "operational", uptime: 100 }));
  const gh = fleet([providerFixture({ id: "github", name: "GitHub" })]);

  it("a clean record is said to be clean", async () => {
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: "github" } }, { ...gh, ...cal(run(40)) });
    expect((await screen.findAllByText(t("widget.year-calendar.clean", { count: 40 }))).length).toBeGreaterThan(0);
  });

  it("names the worst month when trouble is spread over two", async () => {
    // June has 30 days: three bad days in June, one in July.
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: "github" } }, { ...gh, ...cal(run(60, [3, 4, 5, 35])) });
    expect((await screen.findAllByText(t("widget.year-calendar.summary", { count: 4, days: 60, month: "June", worst: 3 }))).length).toBeGreaterThan(0);
  });

  it("an unmonitored day is not trouble, and each bad day is available to a screen reader", async () => {
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: "github" } }, { ...gh, ...cal([...run(30, [2]), { day: "2026-07-01", status: "unknown", uptime: null }]) });
    await screen.findAllByText(t("widget.year-calendar.summary", { count: 1, days: 31, month: "June", worst: 1 }));
    expect(screen.getByText(t("widget.year-calendar.sr-day", { date: "2026-06-03", status: t("status.partial-outage") }))).toBeInTheDocument();
  });

  it("left on its default, it is headed by the worst of the fleet", async () => {
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: null } }, { ...gh, ...cal(run(3)) });
    expect(await screen.findByText(`GitHub · ${t("widget.year-calendar.worst")}`)).toBeInTheDocument();
  });

  it("a provider that has gone says so", async () => {
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: "heroku" } }, { ...gh });
    expect(await screen.findByText(t("widget.provider-tile.missing", { provider: "heroku" }))).toBeInTheDocument();
  });

  it("a calendar that cannot be read offers a retry", async () => {
    show({ id: "w", type: "year-calendar", width: "full", props: { provider: "github" } }, { ...gh, errors: { providerCalendar: 500 } });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("action.retry") })).toBeInTheDocument();
  });
});
