import { describe, expect, it } from "vitest";
import { compareVersions, surfaceLabel, unseenReleases } from "./releaseNotes.ts";

const release = (version: string) => ({ version, date: null, sections: [] });

describe("release notes helpers (roadmap 10.15)", () => {
  it("compares versions by number", () => {
    expect(compareVersions("2.10.0", "2.9.0")).toBeGreaterThan(0);
    expect(compareVersions("2.68.0", "2.68.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
  });

  it("keeps what came after the version seen, up to the running one", () => {
    const releases = ["2.70.0", "2.69.0", "2.68.0", "2.67.0"].map(release);
    expect(unseenReleases(releases, "2.67.0", "2.69.0").map((r) => r.version)).toEqual(["2.69.0", "2.68.0"]);
  });

  it("labels a surface in sentence case, leaving acronyms alone", () => {
    expect(surfaceLabel("FEEDS")).toBe("Feeds");
    expect(surfaceLabel("DIFF ENGINE")).toBe("Diff engine");
    expect(surfaceLabel("UI")).toBe("UI");
    expect(surfaceLabel("API")).toBe("API");
    expect(surfaceLabel("MQTT")).toBe("MQTT");
  });
});
