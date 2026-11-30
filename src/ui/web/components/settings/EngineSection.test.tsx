import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { RuntimeConfigResponse } from "@/lib/types.ts";
import { EngineSection } from "./EngineSection.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

type Call = { method: string; path: string; body: any };

const config = (polling: Partial<RuntimeConfigResponse["polling"]> = {}): RuntimeConfigResponse =>
  ({
    polling: {
      intervalMinutes: 5,
      requestTimeoutSeconds: 10,
      maxRetries: 3,
      failureThreshold: 3,
      adaptivePolling: true,
      adaptiveIntervalMinutes: 2,
      confirmSamples: 2,
      ...polling,
    },
    retention: { days: 120 },
    locale: "en",
    services: [],
    channels: [],
    routing: { rules: [], invalidRules: 0 },
  }) as unknown as RuntimeConfigResponse;

function mount(cfg: RuntimeConfigResponse, status = 200, message = "") {
  const view = renderWithProviders(
    <SettingsToastsProvider>
      <EngineSection config={cfg} />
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
  return { calls, view };
}

const patches = (calls: Call[]) => calls.filter((call) => call.method === "PATCH").map((call) => call.body);
const step = (key: string, direction: "increase" | "decrease") =>
  userEvent.click(screen.getByRole("button", { name: i18n.t(`action.${direction}`, { field: i18n.t(key) }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("EngineSection steppers", () => {
  it.each([
    ["field.interval", "increase", { intervalMinutes: 6, requestTimeoutSeconds: 10, maxRetries: 3 }],
    ["field.timeout", "decrease", { intervalMinutes: 5, requestTimeoutSeconds: 9, maxRetries: 3 }],
    ["field.retries", "increase", { intervalMinutes: 5, requestTimeoutSeconds: 10, maxRetries: 4 }],
  ] as const)("stepping %s %s sends the whole polling triple once, with the new value", async (key, direction, expected) => {
    const { calls } = mount(config());
    await step(key, direction);
    await waitFor(() => expect(patches(calls)).toEqual([expected]));
    expect(await screen.findByText(i18n.t("settings.saved"))).toBeInTheDocument();
  });

  it("sends only the adaptive cadence for its own stepper, and only the confirm count for that one", async () => {
    const { calls } = mount(config());
    await step("field.adaptive-interval", "increase");
    await step("field.confirm-samples", "increase");
    await waitFor(() => expect(patches(calls)).toEqual([{ adaptiveIntervalMinutes: 3 }, { confirmSamples: 3 }]));
  });

  it("switches adaptive polling off with just that flag", async () => {
    const { calls } = mount(config());
    await userEvent.click(screen.getByRole("switch", { name: i18n.t("field.adaptive") }));
    await waitFor(() => expect(patches(calls)).toEqual([{ adaptivePolling: false }]));
  });

  it("reads a server from before adaptive polling and flap damping as adaptive on, cadence 1, one sample", () => {
    const old = config();
    delete old.polling.adaptivePolling;
    delete old.polling.adaptiveIntervalMinutes;
    delete old.polling.confirmSamples;
    mount(old);
    expect(screen.getByRole("switch", { name: i18n.t("field.adaptive") })).toBeChecked();
    expect(screen.getByLabelText(i18n.t("field.adaptive-interval"))).toHaveValue(1);
    expect(screen.getByLabelText(i18n.t("field.confirm-samples"))).toHaveValue(1);
  });

  it("reports a refused write with the server's reason", async () => {
    mount(config(), 400, "interval too short for this plan");
    await step("field.interval", "increase");
    expect(await screen.findByText("interval too short for this plan")).toBeInTheDocument();
  });

  it("reports a refused adaptive cadence and a refused confirm count", async () => {
    mount(config(), 400, "nope");
    await step("field.adaptive-interval", "increase");
    expect(await screen.findByText("nope")).toBeInTheDocument();
    await step("field.confirm-samples", "increase");
    await waitFor(() => expect(screen.getAllByText("nope").length).toBeGreaterThan(0));
  });
});

describe("EngineSection typed values", () => {
  const rangeMessage = (key: string, min: number, max: number) => i18n.t("settings.out-of-range", { field: i18n.t(key), min, max });

  it("refuses a confirm count above the ceiling, with the range, and sends nothing", async () => {
    const { calls } = mount(config());
    const field = screen.getByLabelText(i18n.t("field.confirm-samples"));
    await userEvent.clear(field);
    await userEvent.type(field, "11");
    await userEvent.tab();
    expect(await screen.findByText(rangeMessage("field.confirm-samples", 1, 10))).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("refuses an adaptive cadence of zero", async () => {
    const { calls } = mount(config());
    const field = screen.getByLabelText(i18n.t("field.adaptive-interval"));
    await userEvent.clear(field);
    await userEvent.type(field, "0");
    await userEvent.tab();
    expect(await screen.findByText(rangeMessage("field.adaptive-interval", 1, 1440))).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("refuses an out-of-range timeout on blur", async () => {
    const { calls } = mount(config());
    const field = screen.getByLabelText(i18n.t("field.timeout"));
    await userEvent.clear(field);
    await userEvent.type(field, "500");
    await userEvent.tab();
    expect(await screen.findByText(rangeMessage("field.timeout", 1, 120))).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("waits out a pause in typing and sends one save, not one per keystroke", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = mount(config());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const field = screen.getByLabelText(i18n.t("field.retries"));
    await user.clear(field);
    await user.type(field, "7");
    expect(patches(calls)).toEqual([]);
    await vi.advanceTimersByTimeAsync(700);
    await waitFor(() => expect(patches(calls)).toEqual([{ intervalMinutes: 5, requestTimeoutSeconds: 10, maxRetries: 7 }]));
  });

  it("drops a pending save when the section is left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls, view } = mount(config());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const field = screen.getByLabelText(i18n.t("field.interval"));
    await user.clear(field);
    await user.type(field, "9");
    view.unmount();
    await vi.advanceTimersByTimeAsync(2000);
    expect(patches(calls)).toEqual([]);
  });
});
