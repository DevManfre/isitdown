import { afterEach, describe, expect, it, vi } from "vitest";
import { forget, recall, remember } from "./viewMemory.ts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("viewMemory", () => {
  it("keeps what a view was narrowed to, and forgets one value at a time", () => {
    remember("incidents", "state", "active");
    remember("incidents", "days", "7");
    expect(recall("incidents")).toEqual({ state: "active", days: "7" });
    remember("incidents", "state", null);
    expect(recall("incidents")).toEqual({ days: "7" });
  });

  it("leaves nothing behind for a view whose last value was cleared", () => {
    remember("history", "tab", "compare");
    remember("history", "tab", null);
    expect(JSON.parse(localStorage.getItem("isitdown.views") ?? "null")).toEqual({});
  });

  it("forgets a whole view without touching another", () => {
    remember("a", "k", "1");
    remember("b", "k", "2");
    forget("a");
    expect(recall("a")).toEqual({});
    expect(recall("b")).toEqual({ k: "2" });
  });

  it("recalls nothing from storage that is corrupt, not an object, or an array", () => {
    for (const raw of ["{broken", "7", "[1]", "null"]) {
      localStorage.setItem("isitdown.views", raw);
      expect(recall("incidents")).toEqual({});
    }
    localStorage.setItem("isitdown.views", JSON.stringify({ incidents: "oops" }));
    expect(recall("incidents")).toEqual({});
  });

  it("carries on when storage refuses a write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => remember("a", "k", "1")).not.toThrow();
    expect(() => forget("a")).not.toThrow();
  });
});
