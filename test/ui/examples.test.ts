import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "../../src/core/logger.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";

/**
 * The layouts and rule sets shared in `examples/` (roadmap 14.11) are imported
 * by people who never read the schema, so each goes through the API the
 * dashboard's own import calls, and has to come back out as it went in.
 */
const EXAMPLES = join(import.meta.dirname, "..", "..", "examples");
const silent = createLogger("error", () => {});

async function withApi(run: (send: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>) => Promise<void>): Promise<void> {
  const runtime = await buildUiRuntime({ dbPath: ":memory:", env: {}, logger: silent, seedProviders: false });
  const server = createServer(runtime.app).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    await run(async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
  }
}

const load = async (folder: string): Promise<{ file: string; content: any }[]> =>
  Promise.all(
    (await readdir(join(EXAMPLES, folder))).sort().map(async (file) => ({
      file,
      content: JSON.parse(await readFile(join(EXAMPLES, folder, file), "utf8")),
    })),
  );

test("every shared layout imports, and exports back unchanged", async () => {
  const examples = await load("dashboards");
  assert.ok(examples.length >= 3);
  await withApi(async (send) => {
    for (const { file, content } of examples) {
      const created = await send("POST", "/dashboards/import", content);
      assert.equal(created.status, 201, `${file}: ${JSON.stringify(created.body)}`);
      assert.deepEqual((await send("GET", `/dashboards/${created.body.id}/export`)).body, content, file);
      // One installation's provider and group ids mean nothing in another.
      for (const { props } of content.layout.widgets) {
        assert.deepEqual([props.filter?.groups ?? [], props.filter?.providers ?? [], props.provider ?? null], [[], [], null], file);
      }
    }
  });
});

test("every shared rule set is accepted as it stands", async () => {
  const examples = await load("routing");
  assert.ok(examples.length >= 3);
  await withApi(async (send) => {
    for (const { file, content } of examples) {
      assert.deepEqual(Object.keys(content), ["format", "version", "name", "rules"], file);
      assert.equal(content.format, "isitdown.routing", file);
      assert.equal(content.version, 1, file);
      const saved = await send("PUT", "/config/routing", { rules: content.rules });
      assert.equal(saved.status, 200, `${file}: ${JSON.stringify(saved.body)}`);
      assert.deepEqual(saved.body.rules, content.rules, file);
      for (const { provider } of content.rules) assert.match(provider, /^(\*|tag:[a-z0-9-]+)$/, `${file}: ${provider} exists only in one installation`);
    }
  });
});
