import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useIsMobile } from "./use-mobile.ts";

afterEach(() => vi.unstubAllGlobals());

/** A media query that can be told the screen changed. */
function stubScreen(width: number) {
  let listener: () => void = () => undefined;
  const removed = vi.fn();
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("matchMedia", () => ({
    addEventListener: (_type: string, next: () => void) => {
      listener = next;
    },
    removeEventListener: removed,
  }));
  return {
    resize(next: number) {
      vi.stubGlobal("innerWidth", next);
      listener();
    },
    removed,
  };
}

describe("useIsMobile", () => {
  it("is mobile below 768px and desktop at it", () => {
    stubScreen(767);
    expect(renderHook(() => useIsMobile()).result.current).toBe(true);
    stubScreen(768);
    expect(renderHook(() => useIsMobile()).result.current).toBe(false);
  });

  it("follows the screen across the breakpoint, and stops listening on unmount", () => {
    const screen = stubScreen(1000);
    const view = renderHook(() => useIsMobile());
    expect(view.result.current).toBe(false);
    act(() => screen.resize(500));
    expect(view.result.current).toBe(true);
    view.unmount();
    expect(screen.removed).toHaveBeenCalledTimes(1);
  });
});
