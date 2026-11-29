import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { DeliveryPolicy, RuntimeConfigResponse } from "@/lib/types.ts";
import { DELIVERY_OFF } from "./deliveryDefaults.ts";
import { DeliverySection } from "./DeliverySection.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

type Call = { method: string; path: string; body: any };

/** Every switch on, so every control a switch reveals is on the page. */
const ALL_ON: DeliveryPolicy = {
  quietHours: { enabled: true, start: "22:00", end: "06:00", timeZone: "auto", minSeverity: "major_outage" },
  digest: { enabled: true, windowMinutes: 15, immediateFloor: "major_outage" },
  cap: { enabled: true, maxPerHour: 10 },
  updateInPlace: true,
  maintenanceNotice: { enabled: true, leadMinutes: 120 },
  escalation: { enabled: true, afterMinutes: 15, channel: "slack", minSeverity: "major_outage" },
  channelHealth: { enabled: true, afterFailures: 3 },
  incidentSummary: { enabled: true },
  coalesce: { enabled: true, windowMinutes: 2 },
  knownOutage: { enabled: true },
  report: { enabled: true, frequency: "weekly", channel: "slack" },
  onCall: { enabled: true, minSeverity: "major_outage", rotation: ["ann", "bob"], startsOn: "2026-01-05" },
  deliveryTest: { enabled: true },
  attachChart: true,
};

const config = (over: Partial<RuntimeConfigResponse> = {}): RuntimeConfigResponse =>
  ({
    polling: { intervalMinutes: 5, requestTimeoutSeconds: 10, maxRetries: 3, failureThreshold: 3 },
    retention: { days: 120 },
    locale: "en",
    services: [],
    channels: [
      { id: "slack", enabled: true, fields: [], locale: "", template: "" },
      { id: "telegram", enabled: true, fields: [], locale: "", template: "" },
      { id: "discord", enabled: false, fields: [], locale: "", template: "" },
    ],
    routing: { rules: [], invalidRules: 0 },
    recipients: [
      { id: "ann", name: "Ann", channels: ["slack"] },
      { id: "bob", name: "Bob", channels: ["telegram"] },
    ],
    ...over,
  }) as RuntimeConfigResponse;

function mount(delivery: DeliveryPolicy, cfg: RuntimeConfigResponse = config(), status = 200, message = "") {
  renderWithProviders(
    <SettingsToastsProvider>
      <DeliverySection config={cfg} delivery={delivery} />
    </SettingsToastsProvider>,
  );
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", path: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      const text = status === 200 ? "{}" : JSON.stringify({ error: { message } });
      return { ok: status === 200, status, text: async () => text };
    }),
  );
  return calls;
}

const patches = (calls: Call[]) => calls.filter((call) => call.method === "PATCH").map((call) => call.body.delivery);
const toggle = (key: string) => userEvent.click(screen.getByRole("switch", { name: i18n.t(key) }));
const pick = async (name: string, option: string) => {
  await userEvent.click(screen.getByRole("combobox", { name }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
};

afterEach(() => vi.unstubAllGlobals());

describe("DeliverySection switches", () => {
  it.each([
    ["field.quiet-hours", { quietHours: { enabled: false } }],
    ["field.digest", { digest: { enabled: false } }],
    ["field.cap", { cap: { enabled: false } }],
    ["field.update-in-place", { updateInPlace: false }],
    ["field.maintenance-notice", { maintenanceNotice: { enabled: false } }],
    ["field.escalation", { escalation: { enabled: false } }],
    ["field.channel-health", { channelHealth: { enabled: false } }],
    ["field.incident-summary", { incidentSummary: { enabled: false } }],
    ["field.coalesce", { coalesce: { enabled: false } }],
    ["field.known-outage", { knownOutage: { enabled: false } }],
    ["field.on-call", { onCall: { enabled: false } }],
    ["field.delivery-test", { deliveryTest: { enabled: false } }],
    ["field.attach-chart", { attachChart: false }],
    ["field.report", { report: { enabled: false } }],
  ])("switching %s off sends exactly that one field", async (key, expected) => {
    const calls = mount(ALL_ON);
    await toggle(key);
    await waitFor(() => expect(patches(calls)).toEqual([expected]));
    expect(await screen.findByText(i18n.t("settings.saved"))).toBeInTheDocument();
  });

  it("reads a server without the newer policy blocks as everything off, and shows none of the revealed rows", () => {
    const old = { quietHours: DELIVERY_OFF.quietHours, digest: DELIVERY_OFF.digest, cap: DELIVERY_OFF.cap, updateInPlace: false } as DeliveryPolicy;
    const { recipients: _omitted, ...withoutRecipients } = config();
    mount(old, withoutRecipients as RuntimeConfigResponse);
    for (const key of ["field.maintenance-notice", "field.escalation", "field.channel-health", "field.known-outage", "field.delivery-test", "field.attach-chart", "field.report"]) {
      expect(screen.getByRole("switch", { name: i18n.t(key) })).not.toBeChecked();
    }
    expect(screen.queryByLabelText(i18n.t("field.escalation.after"))).toBeNull();
  });

  it("reports a refused write as an error toast", async () => {
    mount(ALL_ON, config(), 400, "delivery is locked");
    await toggle("field.coalesce");
    expect(await screen.findByText("delivery is locked")).toBeInTheDocument();
  });
});

describe("DeliverySection numbers", () => {
  it.each([
    ["field.digest.window", { digest: { windowMinutes: 16 } }],
    ["field.cap.max", { cap: { maxPerHour: 11 } }],
    ["field.maintenance-notice.lead", { maintenanceNotice: { leadMinutes: 121 } }],
    ["field.escalation.after", { escalation: { afterMinutes: 16 } }],
    ["field.channel-health.after", { channelHealth: { afterFailures: 4 } }],
    ["field.coalesce.window", { coalesce: { windowMinutes: 3 } }],
  ])("stepping %s up sends the new value for that field only", async (key, expected) => {
    const calls = mount(ALL_ON);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.increase", { field: i18n.t(key) }) }));
    await waitFor(() => expect(patches(calls)).toEqual([expected]));
  });

  it("refuses a typed value outside the bounds with the range, and sends nothing", async () => {
    const calls = mount(ALL_ON);
    const field = screen.getByLabelText(i18n.t("field.channel-health.after"));
    await userEvent.clear(field);
    await userEvent.type(field, "1");
    await userEvent.tab();
    expect(
      await screen.findByText(i18n.t("settings.out-of-range", { field: i18n.t("field.channel-health.after"), min: 2, max: 100 })),
    ).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });
});

describe("DeliverySection selects and fields", () => {
  it("changes quiet hours times, and ignores a cleared time", async () => {
    const calls = mount(ALL_ON);
    fireEvent.change(screen.getByLabelText(i18n.t("field.quiet-hours.from")), { target: { value: "21:30" } });
    fireEvent.change(screen.getByLabelText(i18n.t("field.quiet-hours.to")), { target: { value: "05:45" } });
    fireEvent.change(screen.getByLabelText(i18n.t("field.quiet-hours.from")), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(i18n.t("field.quiet-hours.to")), { target: { value: "" } });
    await waitFor(() => expect(patches(calls)).toEqual([{ quietHours: { start: "21:30" } }, { quietHours: { end: "05:45" } }]));
  });

  it.each([
    ["field.quiet-hours.zone", "settings.timezone.utc", { quietHours: { timeZone: "UTC" } }],
    ["field.quiet-hours.floor", "severity.floor.any", { quietHours: { minSeverity: "any" } }],
    ["field.digest.floor", "severity.floor.degraded", { digest: { immediateFloor: "degraded" } }],
    ["field.escalation.floor", "severity.floor.partial_outage", { escalation: { minSeverity: "partial_outage" } }],
    ["field.on-call.floor", "severity.floor.any", { onCall: { minSeverity: "any" } }],
    ["field.escalation.channel", "channel.name.telegram", { escalation: { channel: "telegram" } }],
    ["field.report.channel", "channel.name.telegram", { report: { channel: "telegram" } }],
    ["field.report.frequency", "field.report.monthly", { report: { frequency: "monthly" } }],
  ])("choosing from %s sends that field", async (field, option, expected) => {
    const calls = mount(ALL_ON);
    await pick(i18n.t(field), i18n.t(option));
    await waitFor(() => expect(patches(calls)).toEqual([expected]));
  });

  it("offers only channels that can send, plus the one an escalation still names", async () => {
    mount({ ...ALL_ON, escalation: { ...ALL_ON.escalation!, channel: "discord" } });
    await userEvent.click(screen.getByRole("combobox", { name: i18n.t("field.escalation.channel") }));
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(names).toEqual(expect.arrayContaining([i18n.t("channel.name.slack"), i18n.t("channel.name.telegram"), i18n.t("channel.name.discord")]));
  });

  it("shows a placeholder for an escalation with no channel yet", () => {
    mount({ ...ALL_ON, escalation: { ...ALL_ON.escalation!, channel: "" } });
    expect(screen.getByRole("combobox", { name: i18n.t("field.escalation.channel") })).toHaveTextContent(i18n.t("field.escalation.channel.placeholder"));
  });
});

describe("DeliverySection on-call rotation", () => {
  it("changes the start date", async () => {
    const calls = mount(ALL_ON);
    fireEvent.change(screen.getByLabelText(i18n.t("field.on-call.starts-on")), { target: { value: "2026-02-02" } });
    await waitFor(() => expect(patches(calls)).toEqual([{ onCall: { startsOn: "2026-02-02" } }]));
  });

  it("reassigns one week of the rotation, leaving the others", async () => {
    const calls = mount(ALL_ON);
    await pick(i18n.t("field.on-call.week", { number: 2 }), "Ann");
    await waitFor(() => expect(patches(calls)).toEqual([{ onCall: { rotation: ["ann", "ann"] } }]));
  });

  it("adds a week with the first recipient, and removes one", async () => {
    const calls = mount(ALL_ON);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("field.on-call.add") }));
    await userEvent.click(screen.getAllByRole("button", { name: i18n.t("field.on-call.remove") })[0]!);
    await waitFor(() =>
      expect(patches(calls)).toEqual([{ onCall: { rotation: ["ann", "bob", "ann"] } }, { onCall: { rotation: ["bob"] } }]),
    );
  });

  it("says nobody is on call for an empty rotation", () => {
    mount({ ...ALL_ON, onCall: { ...ALL_ON.onCall!, rotation: [] } });
    expect(screen.getByRole("status")).toHaveTextContent(i18n.t("field.on-call.nobody"));
  });

  it("without recipients, explains why and keeps the switch off-limits", () => {
    mount(ALL_ON, config({ recipients: [] }));
    expect(screen.getByText(i18n.t("field.on-call.no-recipients"))).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: i18n.t("field.on-call") })).toBeDisabled();
    expect(screen.queryByLabelText(i18n.t("field.on-call.starts-on"))).toBeNull();
  });
});
