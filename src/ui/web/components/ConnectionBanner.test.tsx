import { act, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { LOST_AFTER_MS, LiveProvider } from "@/hooks/useLive.tsx";
import { ConnectionBanner } from "./ConnectionBanner.tsx";

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly listeners = new Map<string, (() => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {}
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient({ retry: false })}>
        <LiveProvider>
          <ConnectionBanner />
        </LiveProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );

describe("ConnectionBanner", () => {
  it("says nothing while the stream is healthy", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    mount();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("warns once the stream has been down too long, and leaves when it is back", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    mount();
    act(() => FakeEventSource.last!.emit("error"));
    act(() => {
      vi.advanceTimersByTime(LOST_AFTER_MS + 1_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent(i18n.t("connection.lost"));
    act(() => FakeEventSource.last!.emit("hello"));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
