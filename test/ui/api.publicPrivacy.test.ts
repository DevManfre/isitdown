import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import { listServices } from "../../src/ui/dbServices.ts";

const silent = createLogger("error", () => {});

/**
 * Roadmap 9.12: per-provider visibility, alias and detail on the public page.
 * Every case reads the two public bodies (HTML and JSON) as a stranger would
 * and looks for what must not be there.
 */

interface Api {
  runtime: UiRuntime;
  get: (path: string) => Promise<{ status: number; text: string }>;
  send: (method: string, path: string, body: unknown) => Promise<{ status: number; json: unknown }>;
  close: () => Promise<void>;
}

async function api(env: NodeJS.ProcessEnv = { PUBLIC_PAGE: "true" }): Promise<Api> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-public-privacy-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env, logger: silent });
  const server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  return {
    runtime,
    get: async (path) => {
      const response = await fetch(base + path);
      return { status: response.status, text: await response.text() };
    },
    send: async (method, path, body) => {
      const response = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: await response.json() };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

async function withIncident(app: Api): Promise<void> {
  await app.runtime.store.saveStatus({
    provider: "github",
    overallStatus: "degraded",
    activeIncidents: [
      { id: "i1", name: "GitHub secret incident title", impact: "major", status: "investigating", updatedAt: "2026-09-17T09:00:00.000Z" },
    ],
    components: [],
    maintenances: [],
    fetchedAt: "2026-09-17T10:00:00.000Z",
  });
}

const bodies = async (app: Api): Promise<string[]> => [
  (await app.get("/public")).text,
  (await app.get("/public/summary.json")).text,
];

const patch = (app: Api, publicPage: unknown) => app.send("PATCH", "/config/services/github", { publicPage });

test("with no setting the page is exactly what it was: real name, incidents, link", async () => {
  const app = await api();
  try {
    await withIncident(app);
    for (const body of await bodies(app)) {
      assert.match(body, /GitHub/);
      assert.match(body, /GitHub secret incident title/);
      assert.match(body, /githubstatus\.com/);
    }
  } finally {
    await app.close();
  }
});

test("a hidden provider appears in no public body, id and name included", async () => {
  const app = await api();
  try {
    await withIncident(app);
    assert.equal((await patch(app, { visible: false })).status, 200);
    for (const body of await bodies(app)) {
      assert.ok(!/github/i.test(body), "no trace of the hidden provider");
      assert.ok(!body.includes("secret incident title"));
    }
    const summary = JSON.parse((await app.get("/public/summary.json")).text) as {
      overall: string;
      providers: { id: string }[];
    };
    assert.ok(!summary.providers.some((provider) => provider.id === "github"));
    // Its degraded reading must not colour the banner of a page that omits it.
    assert.notEqual(summary.overall, "degraded");
  } finally {
    await app.close();
  }
});

test("hidden wins over a PUBLIC_PAGE_PROVIDERS list that names the provider", async () => {
  const app = await api({ PUBLIC_PAGE: "true", PUBLIC_PAGE_PROVIDERS: "github" });
  try {
    await patch(app, { visible: false });
    const summary = JSON.parse((await app.get("/public/summary.json")).text) as { providers: unknown[] };
    assert.equal(summary.providers.length, 0);
  } finally {
    await app.close();
  }
});

// Table-driven: what each detail level lets through for the same provider.
const LEVELS: { detail: "status" | "incidents" | "full"; incident: boolean; link: boolean }[] = [
  { detail: "status", incident: false, link: false },
  { detail: "incidents", incident: true, link: false },
  { detail: "full", incident: true, link: true },
];
for (const { detail, incident, link } of LEVELS) {
  test(`detail "${detail}": incident title ${incident ? "shown" : "withheld"}, vendor link ${link ? "shown" : "withheld"}`, async () => {
    const app = await api();
    try {
      await withIncident(app);
      await patch(app, { detail });
      for (const body of await bodies(app)) {
        assert.match(body, /GitHub/);
        assert.match(body, /degraded/i, "the status itself is always there");
        assert.equal(body.includes("secret incident title"), incident);
        assert.equal(body.includes("githubstatus.com"), link);
      }
    } finally {
      await app.close();
    }
  });
}

test("an alias replaces the real name everywhere, and takes the incident text and link with it", async () => {
  const app = await api();
  try {
    await withIncident(app);
    await patch(app, { alias: "Our code host", detail: "full" });
    for (const body of await bodies(app)) {
      assert.match(body, /Our code host/);
      assert.ok(!/github/i.test(body), "the real name, slug or link must not travel");
      assert.ok(!body.includes("secret incident title"));
    }
    // The status still reads, so the alias is useful.
    assert.match((await app.get("/public")).text, /pill--degraded/);
  } finally {
    await app.close();
  }
});

test("an alias is escaped like any other text on the page", async () => {
  const app = await api();
  try {
    await patch(app, { alias: "<script>alert(1)</script>" });
    const { text } = await app.get("/public");
    assert.ok(!text.includes("<script>alert(1)</script>"));
    assert.match(text, /&lt;script&gt;/);
  } finally {
    await app.close();
  }
});

test("the setting is validated and persisted", async () => {
  const app = await api();
  try {
    for (const bad of [{ detail: "everything" }, { alias: "" }, { alias: "x".repeat(81) }, { visible: "no" }]) {
      assert.equal((await patch(app, bad)).status, 400, JSON.stringify(bad).slice(0, 40));
    }
    assert.equal((await patch(app, { visible: false, alias: "A", detail: "incidents" })).status, 200);
    const stored = listServices(app.runtime.db).find((service) => service.id === "github");
    assert.deepEqual(stored?.publicPage, { visible: false, alias: "A", detail: "incidents" });
    // Null puts it back exactly as it was.
    assert.equal((await patch(app, null)).status, 200);
    assert.equal(listServices(app.runtime.db).find((service) => service.id === "github")?.publicPage, undefined);
  } finally {
    await app.close();
  }
});

test("a setting that says nothing is stored as nothing", async () => {
  const app = await api();
  try {
    await patch(app, { visible: true, detail: "full" });
    assert.equal(listServices(app.runtime.db).find((service) => service.id === "github")?.publicPage, undefined);
  } finally {
    await app.close();
  }
});

test("GET /config says whether the public page is on, so the dialog can say where a setting applies", async () => {
  for (const [env, enabled] of [[{ PUBLIC_PAGE: "true" }, true], [{}, false]] as const) {
    const app = await api({ ...env });
    try {
      const config = await app.get("/config");
      assert.equal(config.status, 200);
      assert.deepEqual((JSON.parse(config.text) as { publicPage: unknown }).publicPage, { enabled });
    } finally {
      await app.close();
    }
  }
});
