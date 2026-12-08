import { test } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import express from "express";
import { compression, negotiateEncoding } from "../../src/ui/compression.ts";

interface Raw {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/**
 * `fetch` decompresses on its own and hides `content-encoding`, which is the
 * thing under test — so a bare `node:http` request reads the bytes as sent.
 */
function raw(port: number, path: string, headers: Record<string, string>, method = "GET"): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

const big = { rows: Array.from({ length: 400 }, (_, i) => ({ id: `provider-${i}`, status: "operational" })) };

async function withApp(run: (port: number) => Promise<void>): Promise<void> {
  const app = express();
  app.use(compression());
  // Sent as text, not `res.json`: the OpenAPI contract check (roadmap 13.3)
  // reads every `res.json` and these routes are no part of the spec.
  const json = (body: unknown) => (_req: express.Request, res: express.Response) =>
    res.type("application/json").send(JSON.stringify(body));
  app.get("/big", json(big));
  app.get("/small", json({ ok: true }));
  app.post("/big", json(big));
  app.get("/png", (_req, res) => res.type("image/png").send(Buffer.alloc(4096)));
  app.get("/stream", (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    res.write(`data: ${"x".repeat(4096)}\n\n`);
    res.end();
  });
  app.get("/chunked", (_req, res) => {
    res.type("text/plain");
    for (let i = 0; i < 200; i += 1) res.write(`line ${i} ${"y".repeat(40)}\n`);
    res.end();
  });
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("a large JSON response is compressed with the encoding the client prefers", async () => {
  await withApp(async (port) => {
    const br = await raw(port, "/big", { "accept-encoding": "gzip, br" });
    assert.equal(br.headers["content-encoding"], "br");
    assert.match(String(br.headers.vary), /accept-encoding/i);
    assert.equal(br.headers["content-length"], undefined, "the uncompressed length would be a lie");
    assert.deepEqual(JSON.parse(brotliDecompressSync(br.body).toString()), big);
    assert.ok(br.body.length < JSON.stringify(big).length / 4, "it actually shrank");

    const gzip = await raw(port, "/big", { "accept-encoding": "gzip" });
    assert.equal(gzip.headers["content-encoding"], "gzip");
    assert.deepEqual(JSON.parse(gunzipSync(gzip.body).toString()), big);
  });
});

test("a response that never says its length is compressed as it streams", async () => {
  await withApp(async (port) => {
    const res = await raw(port, "/chunked", { "accept-encoding": "gzip" });
    assert.equal(res.headers["content-encoding"], "gzip");
    const text = gunzipSync(res.body).toString();
    assert.ok(text.startsWith("line 0 "));
    assert.ok(text.includes("line 199 "));
  });
});

test("what is not worth compressing goes out as it is", async () => {
  await withApp(async (port) => {
    const cases: Array<{ path: string; headers: Record<string, string>; method?: string; why: string }> = [
      { path: "/small", headers: { "accept-encoding": "br, gzip" }, why: "under the threshold" },
      { path: "/big", headers: {}, why: "the client asked for no encoding" },
      { path: "/big", headers: { "accept-encoding": "identity" }, why: "identity only" },
      { path: "/big", headers: { "accept-encoding": "br;q=0, gzip;q=0" }, why: "every encoding refused" },
      { path: "/big", headers: { "accept-encoding": "br, gzip" }, method: "POST", why: "a write's answer can reflect what was sent (BREACH)" },
      { path: "/png", headers: { "accept-encoding": "br, gzip" }, why: "already compressed bytes" },
      { path: "/stream", headers: { "accept-encoding": "br, gzip" }, why: "an event stream must flush each frame" },
    ];
    for (const { path, headers, method, why } of cases) {
      const res = await raw(port, path, headers, method);
      assert.equal(res.status, 200, why);
      assert.equal(res.headers["content-encoding"], undefined, why);
      assert.ok(res.body.length > 0, why);
    }
  });
});

test("a 304 carries no body to compress", async () => {
  await withApp(async (port) => {
    const first = await raw(port, "/big", { "accept-encoding": "br" });
    const etag = String(first.headers.etag);
    const again = await raw(port, "/big", { "accept-encoding": "br", "if-none-match": etag });
    assert.equal(again.status, 304);
    assert.equal(again.headers["content-encoding"], undefined);
    assert.equal(again.body.length, 0);
  });
});

test("encoding negotiation honours preference and weight", () => {
  const cases: Array<[string | undefined, "br" | "gzip" | null]> = [
    [undefined, null],
    ["", null],
    ["identity", null],
    ["gzip", "gzip"],
    ["br", "br"],
    ["gzip, deflate, br", "br"],
    ["br;q=0.5, gzip", "gzip"],
    ["br;q=0, gzip;q=0", null],
    ["*", "br"],
    ["*;q=0, gzip", "gzip"],
    ["GZIP", "gzip"],
    ["deflate", null],
  ];
  for (const [header, expected] of cases) {
    assert.equal(negotiateEncoding(header), expected, String(header));
  }
});
