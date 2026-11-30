import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SOUND, isLoudEnough, parseSound, playAlert, readSound, resetSoundCache, writeSound } from "./sound.ts";

beforeEach(() => {
  window.localStorage.clear();
  resetSoundCache();
});
afterEach(() => vi.unstubAllGlobals());

describe("parseSound", () => {
  it("is off and mild when nothing was stored", () => {
    expect(parseSound(null)).toEqual(DEFAULT_SOUND);
    expect(DEFAULT_SOUND.enabled).toBe(false);
  });

  it("mends a damaged value field by field and never turns the sound on by accident", () => {
    expect(parseSound("not json")).toEqual(DEFAULT_SOUND);
    expect(parseSound("null")).toEqual(DEFAULT_SOUND);
    expect(parseSound(JSON.stringify({ enabled: "yes", volume: 999, minSeverity: "loud" }))).toEqual({
      enabled: false,
      volume: 100,
      minSeverity: DEFAULT_SOUND.minSeverity,
    });
    expect(parseSound(JSON.stringify({ enabled: true, volume: -5, minSeverity: "major_outage" }))).toEqual({
      enabled: true,
      volume: 0,
      minSeverity: "major_outage",
    });
  });
});

describe("isLoudEnough", () => {
  const on = { enabled: true, volume: 50, minSeverity: "partial_outage" as const };

  it("makes no sound while off or muted, whatever happened", () => {
    expect(isLoudEnough({ ...on, enabled: false }, 3)).toBe(false);
    expect(isLoudEnough({ ...on, volume: 0 }, 3)).toBe(false);
  });

  it("sounds from the chosen severity upward and not below it", () => {
    expect(isLoudEnough(on, 1)).toBe(false);
    expect(isLoudEnough(on, 2)).toBe(true);
    expect(isLoudEnough(on, 3)).toBe(true);
    expect(isLoudEnough({ ...on, minSeverity: "degraded" }, 1)).toBe(true);
    expect(isLoudEnough({ ...on, minSeverity: "major_outage" }, 2)).toBe(false);
  });
});

describe("storage", () => {
  it("remembers a write across a fresh read", () => {
    writeSound({ enabled: true, volume: 25, minSeverity: "degraded" });
    resetSoundCache();
    expect(readSound()).toEqual({ enabled: true, volume: 25, minSeverity: "degraded" });
  });

  it("still holds the choice for this tab when storage refuses it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => writeSound({ enabled: true, volume: 50, minSeverity: "degraded" })).not.toThrow();
    expect(readSound().enabled).toBe(true);
    vi.restoreAllMocks();
  });
});

describe("playAlert", () => {
  it("reports silence, rather than throwing, where there is no audio at all", async () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(await playAlert({ enabled: true, volume: 50, minSeverity: "degraded" }, 3)).toBe(false);
  });
});

describe("playAlert with a working AudioContext", () => {
  interface FakeNode { connect: ReturnType<typeof vi.fn>; start?: ReturnType<typeof vi.fn>; stop?: ReturnType<typeof vi.fn>; frequency?: { value: number }; gain?: Record<string, ReturnType<typeof vi.fn>>; type?: string }

  /** A context that is `state` and records every oscillator it was asked to build. */
  const stubAudio = (state: "running" | "suspended" | "closed", resumesTo: "running" | "suspended" = "running") => {
    const oscillators: FakeNode[] = [];
    class FakeContext {
      state = state;
      currentTime = 0;
      destination = {};
      resume = vi.fn(async () => {
        this.state = resumesTo;
      });
      createGain = () => ({ connect: vi.fn(), gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } });
      createOscillator = () => {
        const node: FakeNode = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: { value: 0 } };
        oscillators.push(node);
        return node;
      };
    }
    vi.stubGlobal("AudioContext", FakeContext);
    return oscillators;
  };
  const prefs = { enabled: true, volume: 50, minSeverity: "degraded" as const };

  it("sounds one note per step of the severity, lower for worse", async () => {
    // Module state keeps the context, so each case loads a fresh copy of the module.
    vi.resetModules();
    const fresh = await import("./sound.ts");
    const oscillators = stubAudio("running");
    expect(await fresh.playAlert(prefs, 3)).toBe(true);
    expect(oscillators.map((node) => node.frequency?.value)).toEqual([660, 523, 392]);
  });

  it("clamps a rank outside one to three to the nearest tone", async () => {
    vi.resetModules();
    const fresh = await import("./sound.ts");
    const oscillators = stubAudio("running");
    expect(await fresh.playAlert(prefs, 99)).toBe(true);
    expect(oscillators).toHaveLength(3);
  });

  it("wakes a suspended context and sounds once it runs", async () => {
    vi.resetModules();
    const fresh = await import("./sound.ts");
    const oscillators = stubAudio("suspended", "running");
    expect(await fresh.playAlert(prefs, 1)).toBe(true);
    expect(oscillators).toHaveLength(1);
  });

  it("stays silent, and says so, when the browser keeps the context suspended", async () => {
    vi.resetModules();
    const fresh = await import("./sound.ts");
    const oscillators = stubAudio("suspended", "suspended");
    expect(await fresh.playAlert(prefs, 2)).toBe(false);
    expect(oscillators).toHaveLength(0);
  });

  it("reports silence when the audio engine throws", async () => {
    vi.resetModules();
    const fresh = await import("./sound.ts");
    vi.stubGlobal("AudioContext", class {
      constructor() {
        throw new Error("no audio device");
      }
    });
    expect(await fresh.playAlert(prefs, 2)).toBe(false);
  });
});

describe("useSoundPrefs", () => {
  it("follows a write made elsewhere, and stops following once unmounted", async () => {
    const { renderHook, act } = await import("@testing-library/react");
    // Earlier cases reset the module registry, so write through this very copy.
    const { useSoundPrefs, writeSound: writeHere, DEFAULT_SOUND: fallback } = await import("./sound.ts");
    const view = renderHook(() => useSoundPrefs());
    expect(view.result.current.enabled).toBe(false);
    act(() => writeHere({ enabled: true, volume: 100, minSeverity: "major_outage" }));
    expect(view.result.current).toEqual({ enabled: true, volume: 100, minSeverity: "major_outage" });
    view.unmount();
    expect(() => writeHere(fallback)).not.toThrow();
  });

  it("falls back to the default volume when the stored one is not a number", () => {
    expect(parseSound(JSON.stringify({ enabled: true, volume: "loud", minSeverity: "degraded" })).volume).toBe(DEFAULT_SOUND.volume);
  });
});
