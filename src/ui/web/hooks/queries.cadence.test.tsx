import { QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_REFRESH_MS, REFRESH_MS } from "@/lib/statusRefetch.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { providerFixture, stubApi } from "@/test/harness.tsx";
import { useConfig, useStatus, useStatusChrome } from "./queries.ts";
import { BusyProvider, useBusyControls } from "./useBusy.tsx";
import { LiveProvider } from "./useLive.tsx";

/** Just enough of EventSource to say "the stream is delivering". */
class Stream {
  static last: Stream | undefined;
  private readonly listeners = new Map<string, (() => void)[]>();
  constructor() {
    Stream.last = this;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {}
  hello(): void {
    for (const listener of this.listeners.get("hello") ?? []) listener();
  }
}

const status = { providers: [providerFixture()], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null };

function Probes() {
  useConfig();
  useStatus();
  useStatusChrome();
  return null;
}

function Editing() {
  const { setEditing } = useBusyControls();
  return <button onClick={() => setEditing(true)}>edit</button>;
}

const mount = (extra?: ReactNode) =>
  render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <BusyProvider>
        <LiveProvider>
          <Probes />
          {extra}
        </LiveProvider>
      </BusyProvider>
    </QueryClientProvider>,
  );

const asked = (path: string): number =>
  (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) => String(call[0]) === path).length;

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
const elapse = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  stubApi({ status, config: { services: [], polling: {}, channels: [] } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Stream.last = undefined;
});

describe("how often the queries ask on their own", () => {
  it("asks again after the idle rhythm while nothing pushes to the dashboard", async () => {
    mount();
    await settle();
    expect(asked("/config")).toBe(1);
    await elapse(REFRESH_MS + 100);
    expect(asked("/config")).toBe(2);
  });

  it("falls back to the slow safety net while the stream is delivering", async () => {
    vi.stubGlobal("EventSource", Stream);
    mount();
    await settle();
    act(() => Stream.last?.hello());
    const before = asked("/config");
    await elapse(REFRESH_MS + 100);
    expect(asked("/config")).toBe(before);
    expect(asked("/status")).toBeLessThanOrEqual(2);
    await elapse(LIVE_REFRESH_MS);
    expect(asked("/config")).toBeGreaterThan(before);
  });

  it("does not ask at all under an operator who is mid-edit", async () => {
    const view = mount(<Editing />);
    await settle();
    const before = asked("/config");
    await act(async () => view.getByText("edit").click());
    await elapse(REFRESH_MS * 3);
    expect(asked("/config")).toBe(before);
  });
});
