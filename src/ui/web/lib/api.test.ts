import { afterEach, describe, expect, it, vi } from "vitest";
import { getStatus, putDashboard } from "./api.ts";
import { DEFAULT_LAYOUT } from "../../dashboardLayout.ts";

type FakeResponse = { ok: boolean; status: number; text: () => Promise<string>; headers?: Headers };

function stubFetch(response: FakeResponse): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ headers: new Headers(), ...response }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("request", () => {
  it("surfaces the server's own error.message when the failure body is JSON", async () => {
    stubFetch({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { message: "provider unknown: github" } }),
    });
    await expect(getStatus()).rejects.toThrow("provider unknown: github");
  });

  it("falls back to the HTTP status, not a raw SyntaxError, when a failure body isn't JSON", async () => {
    stubFetch({
      ok: false,
      status: 502,
      text: async () => "<html>Bad Gateway</html>",
    });
    await expect(getStatus()).rejects.toThrow("HTTP 502");
  });

  it("does not turn a 200 with a non-JSON body into an error", async () => {
    stubFetch({
      ok: true,
      status: 200,
      text: async () => "not json",
    });
    await expect(getStatus()).resolves.toBeUndefined();
  });
});

describe("getStatus", () => {
  // Roadmap 8.3: after a 304 the browser hands back the body it cached,
  // whose `serverNow` is as old as that body; the countdown would read the
  // whole gap as clock skew.
  it("takes the server's clock from the response header over the cached body", async () => {
    stubFetch({
      ok: true,
      status: 200,
      headers: new Headers({ "x-server-now": "2026-12-07T10:05:00.000Z" }),
      text: async () => JSON.stringify({ providers: [], serverNow: "2026-12-07T10:00:00.000Z" }),
    });
    await expect(getStatus()).resolves.toMatchObject({ serverNow: "2026-12-07T10:05:00.000Z" });
  });

  it("keeps the body's clock when an older server sends no header", async () => {
    stubFetch({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ providers: [], serverNow: "2026-12-07T10:00:00.000Z" }),
    });
    await expect(getStatus()).resolves.toMatchObject({ serverNow: "2026-12-07T10:00:00.000Z" });
  });
});

describe("putDashboard", () => {
  it("answers a 409 with the dashboard someone else saved, instead of throwing", async () => {
    const current = { id: "default", name: "Overview", layout: DEFAULT_LAYOUT, isDefault: true, updatedAt: "b" };
    stubFetch({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({ error: { message: "saved elsewhere" }, current }),
    });
    await expect(putDashboard("default", DEFAULT_LAYOUT, "a")).resolves.toEqual({ kind: "conflict", current });
  });

  it("still throws the server's message on any other failure", async () => {
    stubFetch({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { message: "layout.widgets: too many" } }),
    });
    await expect(putDashboard("default", DEFAULT_LAYOUT, "a")).rejects.toThrow("layout.widgets: too many");
  });
});
