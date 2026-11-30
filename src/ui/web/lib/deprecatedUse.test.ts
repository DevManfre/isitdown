import { afterEach, describe, expect, it, vi } from "vitest";
import { deprecatedUse, noteDeprecatedUse } from "./deprecatedUse.ts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("deprecatedUse", () => {
  it("remembers each deprecated surface once", () => {
    noteDeprecatedUse("wallboard");
    noteDeprecatedUse("wallboard");
    noteDeprecatedUse("installed-app");
    expect(deprecatedUse()).toEqual(["wallboard", "installed-app"]);
  });

  it("reads corrupt or foreign storage as nothing used", () => {
    localStorage.setItem("isitdown.deprecated-use", "{nope");
    expect(deprecatedUse()).toEqual([]);
    localStorage.setItem("isitdown.deprecated-use", JSON.stringify({ a: 1 }));
    expect(deprecatedUse()).toEqual([]);
    localStorage.setItem("isitdown.deprecated-use", JSON.stringify(["wallboard", 7]));
    expect(deprecatedUse()).toEqual(["wallboard"]);
  });

  it("carries on when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => noteDeprecatedUse("wallboard")).not.toThrow();
  });
});
