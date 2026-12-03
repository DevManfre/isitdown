import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import {
  decidePassphrase,
  LOGIN_ATTEMPTS_PER_MINUTE,
  readCookie,
  SESSION_COOKIE,
  SESSION_DAYS,
  sessionKeys,
} from "../../src/ui/passphrase.ts";

/**
 * The dashboard passphrase — roadmap 9.2. The decision and the cookie are
 * tested as functions; the end-to-end cases below check the gate really is in
 * front of every route and really talks to the API token check.
 */

const silent = createLogger("error", () => {});
const PASSPHRASE = "correct horse battery staple";
const DAY = 24 * 60 * 60 * 1000;

test("a session issued under a passphrase verifies under it, and only until it expires", () => {
  const keys = sessionKeys(PASSPHRASE);
  const now = Date.UTC(2026, 11, 3);
  const cookie = keys.issue(now);
  assert.equal(keys.verify(cookie, now), true);
  assert.equal(keys.verify(cookie, now + (SESSION_DAYS - 1) * DAY), true);
  assert.equal(keys.verify(cookie, now + SESSION_DAYS * DAY), false);
});

test("changing the passphrase ends every session", () => {
  const now = Date.now();
  const cookie = sessionKeys(PASSPHRASE).issue(now);
  assert.equal(sessionKeys("another passphrase entirely").verify(cookie, now), false);
});

test("a cookie whose expiry was moved forward no longer verifies", () => {
  const keys = sessionKeys(PASSPHRASE);
  const now = Date.now();
  const [version, expiresAt, mac] = keys.issue(now).split(".");
  assert.equal(keys.verify(`${version}.${Number(expiresAt) + 365 * DAY}.${mac}`, now), false);
});

test("anything that is not a session cookie is refused, not thrown on", () => {
  const keys = sessionKeys(PASSPHRASE);
  for (const value of [undefined, "", "v1", "v1.x.y", "v2.1.abc", "v1.99999999999999.short"]) {
    assert.equal(keys.verify(value, Date.now()), false, String(value));
  }
});

test("the passphrase matches itself and nothing else", () => {
  const keys = sessionKeys(PASSPHRASE);
  assert.equal(keys.matches(PASSPHRASE), true);
  assert.equal(keys.matches(`${PASSPHRASE} `), false);
  assert.equal(keys.matches(""), false);
});

test("one cookie is read out of a header carrying several", () => {
  assert.equal(readCookie(`a=1; ${SESSION_COOKIE}=v1.2.x; b=3`, SESSION_COOKIE), "v1.2.x");
  assert.equal(readCookie("a=1", SESSION_COOKIE), undefined);
  assert.equal(readCookie(undefined, SESSION_COOKIE), undefined);
});

test("the gate opens the shell and what is public by construction, and nothing else without a credential", () => {
  const ask = (method: string, path: string, over: Partial<{ sessionValid: boolean; tokenValid: boolean }> = {}) =>
    decidePassphrase({ method, path, sessionValid: false, tokenValid: false, ...over });

  for (const path of ["/", "/index.html", "/assets/index-abc.js", "/icons/192.png", "/sw.js", "/manifest.webmanifest"]) {
    assert.equal(ask("GET", path), "open", path);
  }
  for (const path of ["/health", "/ready", "/push/abc", "/heartbeat/abc", "/public", "/auth/session"]) {
    assert.equal(ask("GET", path), "open", path);
  }
  assert.equal(ask("POST", "/auth/login"), "open");
  // The shell is only ever read.
  assert.equal(ask("POST", "/"), "deny");
  for (const path of ["/status", "/config", "/events", "/badge/github.svg", "/feeds/rss"]) {
    assert.equal(ask("GET", path), "deny", path);
  }
  assert.equal(ask("GET", "/status", { sessionValid: true }), "session");
  assert.equal(ask("GET", "/status", { tokenValid: true }), "token");
});

interface Reply {
  status: number;
  setCookie: string | null;
  body: unknown;
}

interface Api {
  runtime: UiRuntime;
  request: (method: string, path: string, init?: { headers?: Record<string, string>; body?: unknown }) => Promise<Reply>;
  close: () => Promise<void>;
}

async function api(env: NodeJS.ProcessEnv): Promise<Api> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-passphrase-"));
  const runtime = await buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env, logger: silent });
  const server: Server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    runtime,
    request: async (method, path, init = {}) => {
      const headers: Record<string, string> = { ...init.headers };
      if (init.body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: the shell, a badge.
      }
      return { status: res.status, setCookie: res.headers.get("set-cookie"), body };
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    },
  };
}

async function login(app: Api): Promise<string> {
  const reply = await app.request("POST", "/auth/login", { body: { passphrase: PASSPHRASE } });
  assert.equal(reply.status, 204);
  const cookie = /^([^;]+)/.exec(reply.setCookie ?? "")?.[1];
  assert.ok(cookie !== undefined, "a session cookie is set");
  return cookie;
}

test("without a passphrase nothing changes", async () => {
  const app = await api({});
  try {
    assert.equal((await app.request("GET", "/status")).status, 200);
    assert.deepEqual((await app.request("GET", "/auth/session")).body, { required: false, authenticated: false });
    assert.equal((await app.request("POST", "/auth/login", { body: { passphrase: "x" } })).status, 409);
  } finally {
    await app.close();
  }
});

test("with a passphrase, private routes answer 401 even from this machine, and the shell still loads", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE });
  try {
    const denied = await app.request("GET", "/status");
    assert.equal(denied.status, 401);
    assert.deepEqual(denied.body, {
      error: { message: "this dashboard asks for its passphrase", code: "passphrase_required" },
    });
    assert.equal((await app.request("GET", "/config")).status, 401);
    assert.equal((await app.request("POST", "/poll")).status, 401);
    assert.equal((await app.request("GET", "/health")).status, 200);
    assert.deepEqual((await app.request("GET", "/auth/session")).body, { required: true, authenticated: false });
  } finally {
    await app.close();
  }
});

test("the right passphrase sets a strict, HttpOnly cookie that opens every route", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE });
  try {
    const reply = await app.request("POST", "/auth/login", { body: { passphrase: PASSPHRASE } });
    assert.equal(reply.status, 204);
    assert.match(reply.setCookie ?? "", new RegExp(`^${SESSION_COOKIE}=v1\\.`));
    assert.match(reply.setCookie ?? "", /HttpOnly/);
    assert.match(reply.setCookie ?? "", /SameSite=Strict/);
    assert.match(reply.setCookie ?? "", /Path=\//);
    // Plain HTTP from no trusted proxy: Secure would make the browser drop it.
    assert.doesNotMatch(reply.setCookie ?? "", /Secure/);

    const cookie = /^([^;]+)/.exec(reply.setCookie ?? "")?.[1] ?? "";
    assert.equal((await app.request("GET", "/status", { headers: { cookie } })).status, 200);
    assert.deepEqual((await app.request("GET", "/auth/session", { headers: { cookie } })).body, {
      required: true,
      authenticated: true,
    });
  } finally {
    await app.close();
  }
});

test("the wrong passphrase is a 401 and sets no cookie", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE });
  try {
    const reply = await app.request("POST", "/auth/login", { body: { passphrase: "guess" } });
    assert.equal(reply.status, 401);
    assert.equal(reply.setCookie, null);
    assert.equal((await app.request("POST", "/auth/login", { body: {} })).status, 400);
  } finally {
    await app.close();
  }
});

test("logging out clears the cookie", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE });
  try {
    const reply = await app.request("POST", "/auth/logout", { headers: { cookie: await login(app) } });
    assert.equal(reply.status, 204);
    assert.match(reply.setCookie ?? "", new RegExp(`^${SESSION_COOKIE}=;.*Max-Age=0`));
  } finally {
    await app.close();
  }
});

test("guessing is limited, whatever RATE_LIMITS says", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE, RATE_LIMITS: "off" });
  try {
    for (let attempt = 0; attempt < LOGIN_ATTEMPTS_PER_MINUTE; attempt++) {
      assert.equal((await app.request("POST", "/auth/login", { body: { passphrase: "guess" } })).status, 401);
    }
    const limited = await app.request("POST", "/auth/login", { body: { passphrase: PASSPHRASE } });
    assert.equal(limited.status, 429);
  } finally {
    await app.close();
  }
});

test("an API token still works on its own, with its own scope", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE, API_TOKEN: "s3cret" });
  try {
    const bearer = { authorization: "Bearer s3cret" };
    assert.equal((await app.request("GET", "/status", { headers: bearer })).status, 200);
    // `API_TOKEN` grants read alone, passphrase or not.
    assert.equal((await app.request("POST", "/poll", { headers: bearer })).status, 403);
    // A wrong token is no credential, even from this machine.
    assert.equal((await app.request("GET", "/status", { headers: { authorization: "Bearer nope" } })).status, 401);
  } finally {
    await app.close();
  }
});

test("a session is the operator even when the token gate is on and bypass is off", async () => {
  const app = await api({ DASHBOARD_PASSPHRASE: PASSPHRASE, API_TOKEN: "s3cret", API_LOCAL_BYPASS: "false" });
  try {
    // The shell loads for the login screen, token gate or not.
    assert.notEqual((await app.request("GET", "/assets/missing.js")).status, 401);
    const cookie = await login(app);
    assert.equal((await app.request("GET", "/status", { headers: { cookie } })).status, 200);
    assert.equal((await app.request("GET", "/config/tokens", { headers: { cookie } })).status, 200);
  } finally {
    await app.close();
  }
});
