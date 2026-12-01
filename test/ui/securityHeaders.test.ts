import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createLogger } from "../../src/core/logger.ts";
import { CSP_NONCE_PLACEHOLDER, dashboardCsp, pageCsp } from "../../src/ui/securityHeaders.ts";

const silent = createLogger("error", () => {});

const PAGE = `<!doctype html><html><head>
<script nonce="${CSP_NONCE_PLACEHOLDER}">/* theme */</script>
<meta property="csp-nonce" nonce="${CSP_NONCE_PLACEHOLDER}">
<script type="module" src="./assets/index-abc.js" nonce="${CSP_NONCE_PLACEHOLDER}"></script>
</head><body><div id="root"></div></body></html>`;

// WEB_DIR is read when the app module loads, so it is set before the import.
const web = await mkdtemp(join(tmpdir(), "isitdown-csp-web-"));
await mkdir(join(web, "assets"));
await writeFile(join(web, "index.html"), PAGE);
await writeFile(join(web, "assets", "index-abc.js"), "export {};");
await writeFile(join(web, "sw.js"), "/* worker */");
process.env["WEB_DIR"] = web;
const { buildUiRuntime } = await import("../../src/ui/runtime.ts");

async function serve(env: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-csp-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    get: (path: string) => fetch(`http://127.0.0.1:${port}${path}`),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

function assertBaseline(response: Response, path: string): void {
  assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer", path);
  assert.match(response.headers.get("permissions-policy") ?? "", /camera=\(\).*microphone=\(\)/, path);
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, path);
}

test("every main route carries the security headers; non-pages may load nothing", async () => {
  const api = await serve();
  try {
    for (const path of ["/status", "/history", "/metrics", "/openapi.json", "/health", "/assets/index-abc.js", "/nope"]) {
      const response = await api.get(path);
      assertBaseline(response, path);
      assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/, path);
      assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
    }
  } finally {
    await api.close();
  }
});

test("the service worker may fetch its own origin: a worker runs under its script's policy", async () => {
  const api = await serve();
  try {
    const response = await api.get("/sw.js");
    assert.equal(response.status, 200);
    assertBaseline(response, "/sw.js");
    assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; connect-src 'self'");
  } finally {
    await api.close();
  }
});

test("the dashboard page gets a fresh nonce, the same in its header and in every tag", async () => {
  const api = await serve();
  try {
    const nonces = new Set<string>();
    for (const path of ["/", "/index.html", "/"]) {
      const response = await api.get(path);
      assertBaseline(response, path);
      const csp = response.headers.get("content-security-policy") ?? "";
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
      assert.ok(nonce, `${path}: ${csp}`);
      assert.equal(csp, dashboardCsp(nonce));
      assert.match(csp, /frame-ancestors 'none'/);
      const html = await response.text();
      assert.ok(!html.includes(CSP_NONCE_PLACEHOLDER), "every placeholder replaced");
      assert.equal(html.split(`nonce="${nonce}"`).length - 1, 3);
      nonces.add(nonce);
    }
    assert.equal(nonces.size, 3, "never reused across responses");
  } finally {
    await api.close();
  }
});

test("the public page allows its own styles by hash and may be framed", async () => {
  const api = await serve({ PUBLIC_PAGE: "true" });
  try {
    const response = await api.get("/public");
    assert.equal(response.status, 200);
    assertBaseline(response, "/public");
    const html = await response.text();
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    const hash = createHash("sha256").update(css).digest("base64");
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.ok(csp.includes(`'sha256-${hash}'`), csp);
    assert.match(csp, /frame-ancestors \*/);
    assert.doesNotMatch(html, /\sstyle="/, "no inline style attribute the policy would refuse");
  } finally {
    await api.close();
  }
});

test("a page policy hashes each <style> block and refuses all styles when there is none", () => {
  assert.match(pageCsp("<p>no styles</p>", false), /style-src 'none'.*frame-ancestors 'none'/);
  const two = pageCsp("<style>a{}</style><style>b{}</style>", false);
  assert.equal(two.match(/'sha256-/g)?.length, 2);
});
