import { renderHook } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStill } from "./still.ts";

afterEach(() => {
  MotionGlobalConfig.skipAnimations = false;
  vi.unstubAllGlobals();
});

const prefersReduced = (reduced: boolean): void => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
};

describe("useStill", () => {
  // motion reads the media query once, on the first hook call of the file, so
  // this case has to be the first to render one.
  it("stands still for an operator who asked for reduced motion", () => {
    prefersReduced(true);
    expect(renderHook(() => useStill()).result.current).toBe(true);
  });

  it("stands still when animations are switched off globally", () => {
    MotionGlobalConfig.skipAnimations = true;
    prefersReduced(false);
    expect(renderHook(() => useStill()).result.current).toBe(true);
  });

  it("stands still for the whole session, whatever the query says later, once motion has read it", () => {
    prefersReduced(false);
    expect(renderHook(() => useStill()).result.current).toBe(true);
  });
});
