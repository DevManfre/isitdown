import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { writeSettings } from "../../src/ui/dbSettings.ts";
import { createLogger } from "../../src/core/logger.ts";
import type { UpdateCheckState } from "../../src/ui/updateCheck.ts";

const silent = createLogger("error", () => {});

async function api(): Promise<{
  runtime: UiRuntime;
  get: (path: string) => Promise<{ status: number; body: unknown }>;
  close: () => Promise<void>;
}> {
  const dbPath = join(await mkdtemp(join(tmpdir(), "isitdown-notes-")), "isitdown.db");
  const runtime = await buildUiRuntime({ dbPath, env: {}, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    runtime,
    get: async (path) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: response.status, body: (await response.json()) as unknown };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

/** Pretends the daily GHCR check found `latest`, without asking GHCR. */
function found(runtime: UiRuntime, latest: string): void {
  const state: UpdateCheckState = {
    status: "available",
    currentVersion: runtime.updateCheck.state().currentVersion,
    latestVersion: latest,
    checkedAt: "2026-12-19T12:00:00.000Z",
  };
  runtime.updateCheck.state = () => state;
}

/** Answers the GitHub release request from `body`, counting calls; everything else goes through. */
function stubGitHub(respond: () => Response): { calls: number; restore: () => void } {
  const original = globalThis.fetch;
  const stub = { calls: 0, restore: () => (globalThis.fetch = original) };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.github.com/")) return original(input, init);
    stub.calls += 1;
    return respond();
  }) as typeof fetch;
  return stub;
}

test("the running version's notes come from the shipped changelog", async () => {
  const app = await api();
  try {
    const { status, body } = await app.get("/config/release-notes");
    assert.equal(status, 200);
    const { currentVersion, releases } = body as { currentVersion: string; releases: { version: string }[] };
    assert.equal(currentVersion, app.runtime.updateCheck.state().currentVersion);
    assert.ok(releases.length > 0 && releases.length <= 10);
  } finally {
    await app.close();
  }
});

test("with the update check off, the newer version's notes are never asked for", async () => {
  const app = await api();
  const github = stubGitHub(() => new Response("{}"));
  try {
    found(app.runtime, "99.0.0");
    assert.equal((await app.get("/config/update-check/notes")).status, 404);
    assert.equal(github.calls, 0);
  } finally {
    github.restore();
    await app.close();
  }
});

test("with no newer version known there is nothing to fetch", async () => {
  const app = await api();
  const github = stubGitHub(() => new Response("{}"));
  try {
    writeSettings(app.runtime.db, { updateCheckEnabled: true });
    assert.equal((await app.get("/config/update-check/notes")).status, 404);
    assert.equal(github.calls, 0);
  } finally {
    github.restore();
    await app.close();
  }
});

test("a newer version's notes are read from its GitHub release once, then kept", async () => {
  const app = await api();
  const github = stubGitHub(
    () =>
      new Response(JSON.stringify({ body: "### FEEDS\n\n- ✨ publish maintenance windows\n", published_at: "2026-12-20T08:00:00Z" }), {
        status: 200,
      }),
  );
  try {
    writeSettings(app.runtime.db, { updateCheckEnabled: true });
    found(app.runtime, "99.0.0");
    const first = await app.get("/config/update-check/notes");
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, {
      version: "99.0.0",
      url: "https://github.com/DevManfre/isitdown/releases/tag/v99.0.0",
      date: "2026-12-20",
      sections: [{ surface: "FEEDS", items: [{ emoji: "✨", text: "Publish maintenance windows" }] }],
    });
    await app.get("/config/update-check/notes");
    assert.equal(github.calls, 1);
  } finally {
    github.restore();
    await app.close();
  }
});

test("GitHub not answering leaves the link alone, and is asked again next time", async () => {
  const app = await api();
  const github = stubGitHub(() => new Response("nope", { status: 502 }));
  try {
    writeSettings(app.runtime.db, { updateCheckEnabled: true });
    found(app.runtime, "99.0.0");
    const { status, body } = await app.get("/config/update-check/notes");
    assert.equal(status, 200);
    assert.deepEqual(body, {
      version: "99.0.0",
      url: "https://github.com/DevManfre/isitdown/releases/tag/v99.0.0",
      date: null,
      sections: null,
    });
    await app.get("/config/update-check/notes");
    assert.equal(github.calls, 2);
  } finally {
    github.restore();
    await app.close();
  }
});
