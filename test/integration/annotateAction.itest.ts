import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { insertService, listServices, purgeService } from "../../src/ui/dbServices.ts";
import { createLogger } from "../../src/core/logger.ts";

const SCRIPT = fileURLToPath(new URL("../../integrations/github-action/annotate.sh", import.meta.url));
const silent = createLogger("error", () => {});

/** The script needs jq, which every hosted CI runner has; a bare laptop may not. */
const jqMissing = ((): string | false => {
  try {
    execFileSync("jq", ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return "jq is not installed";
  }
})();

/** The script as a CI job runs it: a fresh shell with only the variables it is given. */
function annotate(env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("sh", [SCRIPT], { env: { PATH: process.env["PATH"] ?? "", ...env } }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
    });
  });
}

/**
 * Roadmap 7.5, end to end: the deploy-annotation script the GitHub Action and
 * the GitLab CI example share, against a real UI edition that requires a token
 * even from this machine — so what is proven is the path a remote runner
 * takes, with a token holding nothing but `annotations:write`.
 */
test("the deploy annotation script marks a real instance through a scoped token", { skip: jqMissing }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-annotate-"));
  const runtime = await buildUiRuntime({
    dbPath: join(dir, "isitdown.db"),
    env: { API_LOCAL_BYPASS: "false" },
    logger: silent,
  });
  let appServer: Server | undefined;
  try {
    for (const service of listServices(runtime.db)) purgeService(runtime.db, service.id);
    for (const id of ["github", "stripe"]) {
      insertService(runtime.db, { id, name: id, adapter: "statuspage", baseUrl: "http://127.0.0.1:9", enabled: false });
    }
    const { token } = runtime.apiTokens.create({ name: "ci", scopes: ["annotations:write"] });
    appServer = runtime.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => appServer?.once("listening", () => resolve()));
    const url = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}/`;
    const base = { ISITDOWN_URL: url, ISITDOWN_TOKEN: token };

    // The whole fleet, the default for a deploy.
    const fleet = await annotate({ ...base, ISITDOWN_ANNOTATION_TEXT: "acme/api@1a2b3c4 by maria" });
    assert.equal(fleet.code, 0, fleet.stderr);
    assert.match(fleet.stdout, /marked the whole fleet/);

    // One marker per provider named, comma or space separated; a commit
    // message's quotes and newlines survive, and a long one is cut to fit.
    const long = `fix "quoted" thing\nsecond line ${"x".repeat(200)}`;
    const each = await annotate({
      ...base,
      ISITDOWN_ANNOTATION_TEXT: long,
      ISITDOWN_ANNOTATION_PROVIDERS: "github, stripe",
      ISITDOWN_ANNOTATION_COLOUR: "warn",
      ISITDOWN_ANNOTATION_AT: "2026-12-17T10:00:00Z",
    });
    assert.equal(each.code, 0, each.stderr);

    const stored = await runtime.store.listAnnotations("2026-01-01T00:00:00.000Z", new Date(Date.now() + 60_000).toISOString());
    assert.equal(stored.length, 3);
    const fleetMarker = stored.find((entry) => entry.providerId === null);
    assert.equal(fleetMarker?.label, "acme/api@1a2b3c4 by maria");
    assert.equal(fleetMarker?.colour, "accent");
    const perProvider = stored.filter((entry) => entry.providerId !== null);
    assert.deepEqual(perProvider.map((entry) => entry.providerId).sort(), ["github", "stripe"]);
    for (const entry of perProvider) {
      assert.equal(entry.colour, "warn");
      assert.equal(entry.at, "2026-12-17T10:00:00.000Z");
      assert.equal(entry.label.length, 120);
      assert.ok(entry.label.startsWith('fix "quoted" thing\nsecond line'));
    }

    // A failure fails the step, in the instance's own words, and never prints the token.
    const anonymous = await annotate({ ISITDOWN_URL: url, ISITDOWN_ANNOTATION_TEXT: "x" });
    assert.notEqual(anonymous.code, 0);
    assert.match(anonymous.stderr, /HTTP 401 \(this instance requires an API token/);
    const unknown = await annotate({ ...base, ISITDOWN_ANNOTATION_TEXT: "x", ISITDOWN_ANNOTATION_PROVIDERS: "nope" });
    assert.notEqual(unknown.code, 0);
    assert.match(unknown.stderr, /nope: HTTP 404 \(unknown provider: nope\)/);
    assert.doesNotMatch(unknown.stderr + unknown.stdout, new RegExp(token));

    const missing = await annotate({ ISITDOWN_ANNOTATION_TEXT: "x" });
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /instance URL is required/);
  } finally {
    if (appServer !== undefined) {
      const server = appServer;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await runtime.close();
  }
});
