import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createHttp2Server } from "node:http2";
import { createServer, type AddressInfo, type Server } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { checkGrpc, checkSmtp, checkTls, checkWebSocket, type HandshakeTarget, type HandshakeOutcome } from "../../src/adapters/tcpChecks.ts";

/** The handshakes themselves, called directly: the failure shapes the adapter-level tests do not reach. */

const tlsMaterial = {
  key: readFileSync(new URL("../fixtures/tls/key.pem", import.meta.url)),
  cert: readFileSync(new URL("../fixtures/tls/cert.pem", import.meta.url)),
};

const target = (port: number, over: Partial<HandshakeTarget> = {}): HandshakeTarget => ({
  host: "127.0.0.1",
  port,
  secure: false,
  verify: false,
  path: "/",
  service: "",
  ...over,
});

const listening = async (server: Server | { listen: Server["listen"]; address: Server["address"] }): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

const reasonOf = (outcome: HandshakeOutcome): string => (outcome.connected ? "" : outcome.reason);

test("smtp: a server that hangs up before greeting, or right after it, reads down with the reason", async () => {
  const dropper = createServer((socket) => socket.destroy());
  const half = createServer((socket) => {
    socket.write("220 hi\r\n");
    socket.once("data", () => socket.destroy());
  });
  const [a, b] = [await listening(dropper), await listening(half)];
  try {
    assert.match(reasonOf(await checkSmtp(target(a), 1000)), /closed before the reply was complete|ECONNRESET|socket hang up/);
    assert.match(reasonOf(await checkSmtp(target(b), 1000)), /closed before the reply was complete|ECONNRESET/);
  } finally {
    dropper.close();
    half.close();
  }
});

test("smtp: a reply split across packets is reassembled, and over TLS the days left are reported", async () => {
  const server = createTlsServer(tlsMaterial, (socket) => {
    socket.write("22");
    setTimeout(() => socket.write("0 hello\r\n"), 20);
    socket.on("data", (chunk) => {
      if (chunk.toString().startsWith("EHLO")) socket.write("250 ok\r\n");
    });
  });
  const port = await listening(server);
  try {
    const outcome = await checkSmtp(target(port, { secure: true }), 2000);
    assert.equal(outcome.connected, true);
    assert.ok(outcome.connected && (outcome.tlsDaysLeft ?? 0) > 365);
  } finally {
    server.close();
  }
});

test("smtp: nothing listening is a refusal, and a socket that never speaks times out", async () => {
  const closed = createServer();
  const dead = await listening(closed);
  closed.close();
  assert.match(reasonOf(await checkSmtp(target(dead), 1000)), /ECONNREFUSED/);
  const mute = createServer();
  const port = await listening(mute);
  try {
    assert.equal(reasonOf(await checkSmtp(target(port), 150)), "timed out");
  } finally {
    mute.close();
  }
});

test("tls: a refused connection and a handshake that never completes both read down", async () => {
  const closed = createServer();
  const dead = await listening(closed);
  closed.close();
  assert.match(reasonOf(await checkTls(target(dead), 1000)), /ECONNREFUSED/);
  const mute = createServer();
  const port = await listening(mute);
  try {
    assert.equal(reasonOf(await checkTls(target(port), 150)), "timed out");
  } finally {
    mute.close();
  }
});

test("websocket: over TLS, a plain answer, a silent server and a dead port each say what happened", async () => {
  const secure = createHttpsServer(tlsMaterial, (_req, res) => res.writeHead(403).end());
  const mute = createHttpServer(() => {});
  const closed = createServer();
  const [s, m, c] = [await listening(secure), await listening(mute), await listening(closed)];
  closed.close();
  try {
    assert.match(reasonOf(await checkWebSocket(target(s, { secure: true }), 2000)), /answered HTTP 403 instead of upgrading/);
    assert.equal(reasonOf(await checkWebSocket(target(m), 150)), "timed out");
    assert.match(reasonOf(await checkWebSocket(target(c), 1000)), /ECONNREFUSED/);
    // The runtime refuses the self-signed certificate when asked to verify it.
    assert.match(reasonOf(await checkWebSocket(target(s, { secure: true, verify: true }), 2000)), /self.signed|certificate/i);
  } finally {
    secure.close();
    mute.close();
    secure.closeAllConnections();
    mute.closeAllConnections();
  }
});

/** An HTTP/2 server whose answer to the health check is whatever the test hands it. */
function grpcAnswering(answer: { body: Buffer; trailers?: Record<string, string>; headers?: Record<string, string> }) {
  const server = createHttp2Server();
  server.on("stream", (stream) => {
    stream.resume();
    stream.on("end", () => {
      const trailers = answer.trailers;
      stream.respond({ ":status": 200, "content-type": "application/grpc", ...(answer.headers ?? {}) }, { waitForTrailers: trailers !== undefined });
      if (trailers !== undefined) stream.on("wantTrailers", () => stream.sendTrailers(trailers));
      stream.end(answer.body);
    });
  });
  return server;
}

const framed = (message: number[]): Buffer => Buffer.concat([Buffer.from([0, 0, 0, 0, message.length]), Buffer.from(message)]);

test("grpc: what a health response says, however oddly it is encoded", async () => {
  const cases: { name: string; body: Buffer; trailers?: Record<string, string>; headers?: Record<string, string>; expect: RegExp | "up" }[] = [
    { name: "no grpc-status at all", body: Buffer.alloc(0), expect: /without a grpc-status/ },
    { name: "an error status with no message", body: Buffer.alloc(0), trailers: { "grpc-status": "14" }, expect: /^grpc-status 14$/ },
    { name: "status sent in the headers, not the trailers", body: framed([0x08, 1]), headers: { "grpc-status": "0" }, expect: "up" },
    { name: "a body too short to be a message", body: Buffer.from([0, 0]), trailers: { "grpc-status": "0" }, expect: /not one/ },
    { name: "an empty message is the enum's zero", body: framed([]), trailers: { "grpc-status": "0" }, expect: /UNKNOWN, not SERVING/ },
    { name: "a status outside the enum", body: framed([0x08, 9]), trailers: { "grpc-status": "0" }, expect: /health status 9, not SERVING/ },
    { name: "an unknown varint field is skipped", body: framed([0x10, 0x81, 0x01, 0x08, 1]), trailers: { "grpc-status": "0" }, expect: "up" },
    { name: "an unknown length-delimited field is skipped", body: framed([0x12, 0x02, 0x61, 0x62, 0x08, 1]), trailers: { "grpc-status": "0" }, expect: "up" },
    { name: "an unknown wire type is refused", body: framed([0x0d, 0, 0, 0, 0]), trailers: { "grpc-status": "0" }, expect: /not one/ },
    { name: "only unknown fields leave the enum's zero", body: framed([0x10, 0x05]), trailers: { "grpc-status": "0" }, expect: /UNKNOWN/ },
  ];
  for (const entry of cases) {
    const server = grpcAnswering(entry);
    const port = await listening(server);
    try {
      const outcome = await checkGrpc(target(port), 2000);
      if (entry.expect === "up") assert.equal(outcome.connected, true, entry.name);
      else assert.match(reasonOf(outcome), entry.expect, entry.name);
    } finally {
      server.close();
    }
  }
});

test("grpc: a service name over 127 bytes is sent with a multi-byte length", async () => {
  const seen: Buffer[] = [];
  const server = createHttp2Server();
  server.on("stream", (stream) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      seen.push(Buffer.concat(chunks));
      stream.respond({ ":status": 200 }, { waitForTrailers: true });
      stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
      stream.end(framed([0x08, 1]));
    });
  });
  const port = await listening(server);
  const name = "s".repeat(200);
  try {
    assert.equal((await checkGrpc(target(port, { service: name }), 2000)).connected, true);
  } finally {
    server.close();
  }
  const request = seen[0] as Buffer;
  // 5-byte frame header, field tag 0x0a, then 200 as the varint c8 01, then the name.
  assert.deepEqual([...request.subarray(5, 8)], [0x0a, 0xc8, 0x01]);
  assert.equal(request.subarray(8).toString(), name);
});

test("grpc: TLS to a cleartext port, and a server that never answers, both read down", async () => {
  const plain = createServer((socket) => socket.on("data", () => socket.destroy()));
  const mute = createServer();
  const [p, m] = [await listening(plain), await listening(mute)];
  try {
    assert.equal((await checkGrpc(target(p, { secure: true }), 1000)).connected, false);
    assert.equal(reasonOf(await checkGrpc(target(m), 150)), "timed out");
  } finally {
    plain.close();
    mute.close();
  }
});
