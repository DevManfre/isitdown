import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import userEvent from "@testing-library/user-event";
import { ReplayPanel } from "@/components/ReplayPanel.tsx";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";

afterEach(() => vi.unstubAllGlobals());

const base = {
  notification: { id: 7, providerId: "github", channel: "telegram", kind: "status_change", sentAt: "2026-11-01T10:06:05.000Z", ok: true },
  replayedWith: "current-settings",
  replayable: true,
  available: true,
  reproduced: true,
  previous: { fetchedAt: "2026-11-01T10:03:00.000Z", overallStatus: "operational" },
  trigger: { fetchedAt: "2026-11-01T10:06:00.000Z", overallStatus: "major_outage" },
  path: [
    { step: "diff", outcome: "change", detail: { kind: "status_change", from: "operational", to: "major_outage", severity: "major_outage" } },
    { step: "damping", outcome: "confirmed", detail: { required: 3, held: ["2026-11-01T10:00:00.000Z", "2026-11-01T10:03:00.000Z"] } },
    {
      step: "routing",
      outcome: "rule",
      detail: {
        winner: 1,
        outcomes: [{ kind: "skipped", because: "provider" }, { kind: "won" }],
        rule: { provider: "*", minSeverity: "any", channels: ["*"] },
        severity: "major_outage",
      },
    },
    { step: "channel", outcome: "included", detail: { channel: "telegram", routed: ["telegram", "slack"] } },
    { step: "quiet-hours", outcome: "suppressed", detail: { start: "23:00", end: "07:00", timeZone: "UTC", minSeverity: "major_outage" } },
    { step: "cap", outcome: "at-limit", detail: { maxPerHour: 3, alertsInPreviousHour: 4 } },
  ],
};

async function ask(replay: unknown, id: number | undefined = 7): Promise<HTMLElement> {
  renderWithProviders(<ReplayPanel notificationId={id} />, { replay });
  await userEvent.click(screen.getByRole("button", { name: i18n.t("replay.action") }));
  return await screen.findByRole("region", { name: i18n.t("replay.title") });
}

const steps = (panel: HTMLElement) =>
  within(within(panel).getByRole("list")).getAllByRole("listitem").map((item) => item.textContent ?? "");

describe("ReplayPanel (roadmap 5.12)", () => {
  it("asks nothing until it is asked: the row alone costs no request", () => {
    renderWithProviders(<ReplayPanel notificationId={7} />, { replay: base });
    expect(screen.getByRole("button", { name: i18n.t("replay.action") })).toBeTruthy();
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([path]) => String(path));
    expect(calls.some((path) => path.endsWith("/replay"))).toBe(false);
  });

  it("walks the decision in the order it was made, with every status as a word", async () => {
    const panel = await ask(base);
    const [diff, damping, routing, channel, quiet, cap] = steps(panel);

    expect(diff).toContain(i18n.t("status.operational"));
    expect(diff).toContain(i18n.t("status.major-outage"));
    expect(damping).toContain(i18n.t("replay.step.damping-confirmed", { required: 3 }));
    // Rule number two of the table (index 1), sending to every enabled channel.
    expect(routing).toContain(
      i18n.t("replay.step.routing-rule", { number: 2, target: i18n.t("replay.target.any"), channels: i18n.t("replay.channels.all") }),
    );
    expect(channel).toContain(i18n.t("replay.step.channel-included", { channel: "telegram" }));
    // The exact sentence, not just the window: all four quiet-hours outcomes name it.
    expect(quiet).toBe(
      i18n.t("replay.step.quiet-suppressed", { start: "23:00", end: "07:00", zone: "UTC", floor: i18n.t("status.major-outage") }),
    );
    expect(cap).toBe(i18n.t("replay.step.cap-at-limit", { count: 4, max: 3 }));
  });

  it("says it was replayed with today's settings, because that is what it did", async () => {
    const panel = await ask(base);
    expect(within(panel).getByText(i18n.t("replay.with-today"))).toBeTruthy();
  });

  it("says plainly when today's settings would not have sent it, rather than inventing a path", async () => {
    const panel = await ask({ ...base, reproduced: false, trigger: null, previous: null, path: [{ step: "diff", outcome: "no-change", detail: { readings: 5 } }] });
    expect(within(panel).getByText(i18n.t("replay.not-reproduced"))).toBeTruthy();
    expect(within(panel).queryByRole("list")).toBeNull();
  });

  it("says the readings are gone once they have been trimmed", async () => {
    const panel = await ask({ ...base, available: false, reproduced: false, trigger: null, previous: null, path: [] });
    expect(within(panel).getByText(i18n.t("replay.unavailable"))).toBeTruthy();
  });

  it("says a report or a failing channel has nothing to replay", async () => {
    const panel = await ask({ ...base, replayable: false, reproduced: false, trigger: null, previous: null, path: [] });
    expect(within(panel).getByText(i18n.t("replay.not-replayable"))).toBeTruthy();
  });

  it("offers no button for a row with no id, such as one from before the log carried them", () => {
    renderWithProviders(<ReplayPanel notificationId={undefined} />, { replay: base });
    expect(screen.queryByRole("button", { name: i18n.t("replay.action") })).toBeNull();
  });

  it("reports a failed replay inline, where the question was asked", async () => {
    renderWithProviders(<ReplayPanel notificationId={7} />, { replay: base, errors: { replay: 500 } });
    await userEvent.click(screen.getByRole("button", { name: i18n.t("replay.action") }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/./);
  });
});

describe("ReplayPanel — every outcome a step can have", () => {
  const withPath = (path: unknown[], over: Record<string, unknown> = {}) => ({ ...base, ...over, path });
  const only = async (step: unknown, over: Record<string, unknown> = {}) => steps(await ask(withPath([step], over)))[0];
  const quiet = { start: "23:00", end: "07:00", timeZone: "UTC", minSeverity: "degraded" };
  const quietText = (key: string) => i18n.t(key, { start: "23:00", end: "07:00", zone: "UTC", floor: i18n.t("status.degraded") });

  it("holds the question on screen while the answer is on its way", async () => {
    renderWithProviders(<ReplayPanel notificationId={7} />, { replay: () => new Promise(() => {}) });
    await userEvent.click(screen.getByRole("button", { name: i18n.t("replay.action") }));
    expect(await screen.findByText(i18n.t("replay.loading"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("replay.action") })).toBeNull();
  });

  // The app's own query client sends a first failure to the view's error
  // boundary; this is the panel's own message, for a client that does not.
  it("offers to ask again after a failure, and shows the answer when it works", async () => {
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        fail
          ? { ok: false, status: 500, text: async () => JSON.stringify({ error: { message: "boom" } }) }
          : { ok: true, status: 200, text: async () => JSON.stringify(base) },
      ),
    );
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ReplayPanel notificationId={7} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: i18n.t("replay.action") }));
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: i18n.t("replay.action") }));
    expect(await screen.findByRole("region", { name: i18n.t("replay.title") })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says damping was off, and does not list held readings when there were none", async () => {
    expect(await only({ step: "damping", outcome: "off", detail: { held: [] } })).toBe(i18n.t("replay.step.damping-off"));
  });

  it("lists nothing held when damping confirmed on the first reading", async () => {
    const text = await only({ step: "damping", outcome: "confirmed", detail: { required: 1, held: [] } });
    expect(text).toBe(i18n.t("replay.step.damping-confirmed", { required: 1 }));
  });

  it("says no routing rule matched", async () => {
    expect(await only({ step: "routing", outcome: "no-rule", detail: {} })).toBe(i18n.t("replay.step.routing-none"));
  });

  it("names a rule's own provider and channel list, and its floor", async () => {
    const text = await only({
      step: "routing",
      outcome: "rule",
      detail: { winner: 0, rule: { provider: "github", minSeverity: "degraded", channels: ["telegram", "slack"] }, severity: "major_outage" },
    });
    expect(text).toContain(i18n.t("replay.step.routing-rule", { number: 1, target: "github", channels: "telegram, slack" }));
    expect(text).toContain(i18n.t("replay.step.routing-floor", { severity: i18n.t("status.major-outage"), floor: i18n.t("status.degraded") }));
  });

  it("says a rule that sends nowhere sends to no channel, and an 'any' floor is shown as unknown", async () => {
    const text = await only({
      step: "routing",
      outcome: "rule",
      detail: { winner: 0, rule: { provider: "*", minSeverity: "any", channels: [] }, severity: "degraded" },
    });
    expect(text).toContain(i18n.t("replay.step.routing-rule", { number: 1, target: i18n.t("replay.target.any"), channels: i18n.t("replay.channels.none") }));
    expect(text).toContain(i18n.t("status.unknown"));
  });

  it("says a channel was left out of the routed set", async () => {
    expect(await only({ step: "channel", outcome: "excluded", detail: { channel: "slack", routed: ["telegram"] } })).toBe(
      i18n.t("replay.step.channel-not-included", { channel: "slack" }),
    );
  });

  it.each([
    ["off", "replay.step.quiet-off"],
    ["passed-floor", "replay.step.quiet-passed"],
    ["outside", "replay.step.quiet-outside"],
  ])("explains quiet hours when the outcome is %s", async (outcome, key) => {
    expect(await only({ step: "quiet-hours", outcome, detail: quiet })).toBe(quietText(key));
  });

  it.each([
    ["off", "replay.step.cap-off"],
    ["under", "replay.step.cap-under"],
  ])("explains the hourly cap when the outcome is %s", async (outcome, key) => {
    expect(await only({ step: "cap", outcome, detail: { maxPerHour: 5, alertsInPreviousHour: 1 } })).toBe(i18n.t(key, { count: 1, max: 5 }));
  });

  it("draws a first reading as coming from nothing, with no time when the trigger is gone", async () => {
    const text = await only(
      { step: "diff", outcome: "change", detail: { kind: "status_change", from: null, to: "major_outage", severity: "major_outage" } },
      { trigger: null },
    );
    expect(text).toBe(i18n.t("replay.step.diff", { when: "", from: "", to: i18n.t("status.major-outage") }));
  });
});
