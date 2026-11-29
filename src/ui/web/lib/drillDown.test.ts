import { describe, expect, it } from "vitest";
import { deliveryHref, historyHref, incidentsHref, readDays, readRange, snapWindow } from "./drillDown.ts";

describe("readRange", () => {
  it("reads two real days in order", () => {
    expect(readRange("2026-10-01", "2026-10-07")).toEqual({ from: "2026-10-01", to: "2026-10-07" });
    expect(readRange("2026-10-01", "2026-10-01")).toEqual({ from: "2026-10-01", to: "2026-10-01" });
  });

  it("refuses a half-typed, malformed, impossible or reversed pair", () => {
    expect(readRange(null, "2026-10-07")).toBeNull();
    expect(readRange("2026-10-01", null)).toBeNull();
    expect(readRange("yesterday", "2026-10-07")).toBeNull();
    expect(readRange("2026-13-45", "2026-14-01")).toBeNull();
    expect(readRange("2026-10-07", "2026-10-01")).toBeNull();
  });
});

describe("the links Overview builds", () => {
  it("builds an incidents link that carries only what narrows it, and marks where it came from", () => {
    expect(incidentsHref()).toBe("/incidents?from=overview");
    expect(incidentsHref({ provider: "github", state: "active", days: 7 })).toBe(
      "/incidents?provider=github&state=active&days=7&from=overview",
    );
    // "all" is the default, and zero days is "every day": neither is worth a word in the address.
    expect(incidentsHref({ state: "all", days: 0, provider: "" })).toBe("/incidents?from=overview");
    expect(incidentsHref({ provider: null })).toBe("/incidents?from=overview");
  });

  it("builds a history link with the provider's drawer and the window", () => {
    expect(historyHref()).toBe("/history?from=overview");
    expect(historyHref({ provider: "github", days: 30 })).toBe("/history?provider=github&days=30&from=overview");
  });

  it("builds a delivery-log link for the state asked", () => {
    expect(deliveryHref()).toBe("/delivery-log?from=overview");
    expect(deliveryHref({ state: "sent" })).toBe("/delivery-log?state=sent&from=overview");
  });
});

describe("snapWindow", () => {
  it("takes the nearest window at least as wide, the widest when none is, and skips the every-day option", () => {
    expect(snapWindow(10, [7, 30, 90])).toBe(30);
    expect(snapWindow(500, [7, 30, 90])).toBe(90);
    expect(snapWindow(1, [0, 7, 30])).toBe(7);
    expect(snapWindow(5, [])).toBe(5);
  });
});

describe("readDays", () => {
  it("reads a positive whole number and nothing else", () => {
    expect(readDays("30")).toBe(30);
    expect(readDays(null)).toBeNull();
    expect(readDays("0")).toBeNull();
    expect(readDays("-3")).toBeNull();
    expect(readDays("2.5")).toBeNull();
    expect(readDays("many")).toBeNull();
  });
});
