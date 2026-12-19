import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";

const silent = createLogger("error", () => {});

interface Api {
  runtime: UiRuntime;
  dbPath: string;
  request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  close: () => Promise<void>;
}

async function api(dbPath?: string): Promise<Api> {
  const path = dbPath ?? join(await mkdtemp(join(tmpdir(), "isitdown-pref-")), "isitdown.db");
  const runtime = await buildUiRuntime({ dbPath: path, env: {}, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  return {
    runtime,
    dbPath: path,
    request: async (method, p, body) => {
      const response = await fetch(`${base}${p}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text === "" ? undefined : (JSON.parse(text) as unknown) };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

test("preferences default to following the system theme and English", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("GET", "/api/preferences");
    assert.equal(status, 200);
    assert.deepEqual(body, {
      theme: "system",
      accentColor: "",
      instanceName: "",
      logoUrl: "",
      uiLocale: "en",
      notificationLocale: "en",
      mapView: "off",
      // The layout the dashboard has always had: compact is a trade an
      // operator opts into once the fleet is big enough to want it (roadmap
      // 13.1), not one made for them.
      density: "comfortable",
        // Roadmap 4.24: the automatic order until one is arranged.
        fleetOrder: [],
        groupOrder: [],
        wizardDone: false,
        tourSeen: false,
      // "auto" rather than a zone name: the default has to stay per-browser.
      timeZone: "auto",
      // Roadmap 4.4: a fresh instance has never been looked at.
      lastSeenAt: null,
      // Roadmap 10.15: nor updated from anything.
      seenVersion: null,
    });
  } finally {
    await app.close();
  }
});

test("a preference change round-trips and survives a restart", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/api/preferences", {
      theme: "dark",
      uiLocale: "it",
    });
    assert.equal(status, 200);
    assert.deepEqual(body, {
      theme: "dark", accentColor: "", instanceName: "", logoUrl: "",
      uiLocale: "it", notificationLocale: "en", mapView: "off",
      density: "comfortable", fleetOrder: [], groupOrder: [], wizardDone: false, tourSeen: false, timeZone: "auto", lastSeenAt: null,
      seenVersion: null,
    });
    await app.close();

    const restarted = await api(app.dbPath);
    try {
      assert.deepEqual((await restarted.request("GET", "/api/preferences")).body, {
        theme: "dark",
        accentColor: "",
        instanceName: "",
        logoUrl: "",
        uiLocale: "it",
        notificationLocale: "en",
        mapView: "off",
        density: "comfortable",
        // Roadmap 4.24: the automatic order until one is arranged.
        fleetOrder: [],
        groupOrder: [],
        wizardDone: false,
        tourSeen: false,
        timeZone: "auto",
        lastSeenAt: null,
        seenVersion: null,
      });
    } finally {
      await restarted.close();
    }
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
});

test("the dashboard locale and the notification locale are independent", async () => {
  const app = await api();
  try {
    await app.request("PATCH", "/api/preferences", { uiLocale: "en", notificationLocale: "it" });
    const preferences = (await app.request("GET", "/api/preferences")).body as {
      uiLocale: string;
      notificationLocale: string;
    };
    assert.equal(preferences.uiLocale, "en");
    assert.equal(preferences.notificationLocale, "it");
    // The notification locale is what the notifiers render in.
    assert.equal((await app.runtime.configSource.load()).locale, "it");
  } finally {
    await app.close();
  }
});

test("an unknown theme or locale is refused", async () => {
  const app = await api();
  try {
    for (const patch of [{ theme: "sepia" }, { uiLocale: "xx" }, { notificationLocale: "klingon" }]) {
      const { status } = await app.request("PATCH", "/api/preferences", patch);
      assert.equal(status, 400, JSON.stringify(patch));
    }
  } finally {
    await app.close();
  }
});

test("a time zone can be chosen, survives a restart, and is refused when it is not a zone", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/api/preferences", { timeZone: "Europe/Rome" });
    assert.equal(status, 200);
    assert.equal((body as { timeZone: string }).timeZone, "Europe/Rome");

    // A name nothing can format would leave every timestamp on the dashboard
    // an Invalid Date, so it never reaches the database.
    assert.equal((await app.request("PATCH", "/api/preferences", { timeZone: "Mars/Olympus" })).status, 400);
    assert.equal(
      ((await app.request("GET", "/api/preferences")).body as { timeZone: string }).timeZone,
      "Europe/Rome",
    );

    await app.close();
    const restarted = await api(app.dbPath);
    try {
      assert.equal(
        ((await restarted.request("GET", "/api/preferences")).body as { timeZone: string }).timeZone,
        "Europe/Rome",
      );
    } finally {
      await restarted.close();
    }
  } finally {
    // Closed above on the happy path; closing twice is a no-op the harness allows.
  }
});

test("following the browser's own zone is expressible, not only a named zone", async () => {
  const app = await api();
  try {
    await app.request("PATCH", "/api/preferences", { timeZone: "UTC" });
    const { body } = await app.request("PATCH", "/api/preferences", { timeZone: "auto" });

    assert.equal((body as { timeZone: string }).timeZone, "auto");
  } finally {
    await app.close();
  }
});

test("the last visit is kept for the instance, cleared with null, and refused when it is not a date", async () => {
  const app = await api();
  try {
    const at = "2026-10-24T18:42:00.000Z";
    const { status, body } = await app.request("PATCH", "/api/preferences", { lastSeenAt: at });
    assert.equal(status, 200);
    assert.equal((body as { lastSeenAt: string | null }).lastSeenAt, at);

    assert.equal((await app.request("PATCH", "/api/preferences", { lastSeenAt: "last friday" })).status, 400);
    assert.equal(((await app.request("GET", "/api/preferences")).body as { lastSeenAt: string }).lastSeenAt, at);

    // Another preference written later must not touch it.
    await app.request("PATCH", "/api/preferences", { theme: "dark" });
    assert.equal(((await app.request("GET", "/api/preferences")).body as { lastSeenAt: string }).lastSeenAt, at);

    const cleared = await app.request("PATCH", "/api/preferences", { lastSeenAt: null });
    assert.equal((cleared.body as { lastSeenAt: string | null }).lastSeenAt, null);
  } finally {
    await app.close();
  }
});

test("the extra themes are accepted and an unknown one is refused", async () => {
  const app = await api();
  try {
    for (const theme of ["contrast", "colorblind", "oled"]) {
      const { status, body } = await app.request("PATCH", "/api/preferences", { theme });
      assert.equal(status, 200);
      assert.equal((body as { theme: string }).theme, theme);
    }
    const refused = await app.request("PATCH", "/api/preferences", { theme: "neon" });
    assert.equal(refused.status, 400);
  } finally {
    await app.close();
  }
});

test("the instance identity round-trips, and an empty value puts the default back", async () => {
  const app = await api();
  try {
    const set = await app.request("PATCH", "/api/preferences", {
      accentColor: "#0a84ff",
      instanceName: "  Office wallboard ",
      logoUrl: "https://example.com/logo.svg",
    });
    assert.equal(set.status, 200);
    assert.deepEqual(
      {
        accentColor: (set.body as Record<string, string>).accentColor,
        instanceName: (set.body as Record<string, string>).instanceName,
        logoUrl: (set.body as Record<string, string>).logoUrl,
      },
      { accentColor: "#0a84ff", instanceName: "Office wallboard", logoUrl: "https://example.com/logo.svg" },
    );
    const cleared = await app.request("PATCH", "/api/preferences", {
      accentColor: "",
      instanceName: "",
      logoUrl: "",
    });
    assert.equal((cleared.body as Record<string, string>).accentColor, "");
    assert.equal((cleared.body as Record<string, string>).logoUrl, "");
  } finally {
    await app.close();
  }
});

test("an accent that is not a hex colour and a logo that is not an image address are refused", async () => {
  const app = await api();
  try {
    for (const patch of [
      { accentColor: "red" },
      { accentColor: "#12345" },
      { accentColor: "var(--primary)" },
      { logoUrl: "javascript:alert(1)" },
      { logoUrl: "data:image/svg+xml;base64,AAAA" },
      { logoUrl: "//evil.example/logo.png" },
      { instanceName: "x".repeat(41) },
    ]) {
      const { status } = await app.request("PATCH", "/api/preferences", patch);
      assert.equal(status, 400, JSON.stringify(patch));
    }
    const root = await app.request("PATCH", "/api/preferences", { logoUrl: "/branding/logo.png" });
    assert.equal(root.status, 200);
  } finally {
    await app.close();
  }
});

test("the version whose news was read is kept for the instance, cleared with null, and refused when it is not a version", async () => {
  const app = await api();
  try {
    const { status, body } = await app.request("PATCH", "/api/preferences", { seenVersion: "2.68.0" });
    assert.equal(status, 200);
    assert.equal((body as { seenVersion: string | null }).seenVersion, "2.68.0");

    assert.equal((await app.request("PATCH", "/api/preferences", { seenVersion: "latest" })).status, 400);
    assert.equal(((await app.request("GET", "/api/preferences")).body as { seenVersion: string }).seenVersion, "2.68.0");

    const cleared = await app.request("PATCH", "/api/preferences", { seenVersion: null });
    assert.equal((cleared.body as { seenVersion: string | null }).seenVersion, null);
  } finally {
    await app.close();
  }
});
