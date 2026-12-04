import { createHmac, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { createRateLimiter, type RateLimiter } from "./rateLimit.ts";
import { clientAddress, type ProxyTrust } from "./trustedProxy.ts";

/**
 * One shared passphrase for the dashboard — roadmap 9.2.
 *
 * Not accounts: one secret, no users, no roles. Whoever knows it is the
 * operator, which is exactly what reaching `127.0.0.1` meant before. It exists
 * for the installation that puts the dashboard on a network without an
 * authenticating reverse proxy in front.
 *
 * The rules, in order:
 *
 * 1. **No `DASHBOARD_PASSPHRASE`: nothing changes.** The gate is not mounted
 *    at all, and `/auth/session` says no passphrase is required.
 * 2. **What is public by construction stays public**: `/health`, `/ready`,
 *    `/push/`, `/heartbeat/`, `/public` — the same list the API token leaves
 *    open — and the dashboard's own shell (page, assets, icons), which holds
 *    no data and has to load for the login screen to exist.
 * 3. **A valid session cookie is the operator**, everywhere: the API token
 *    check downstream treats it like a request from this machine.
 * 4. **A valid API token passes**, and the token check then decides its
 *    scope. A script never logs in.
 * 5. **Everything else is `401`.** Loopback included: a reverse proxy on the
 *    same host makes every visitor look local, so "local" cannot mean
 *    "the operator" once a passphrase says who the operator is.
 *
 * The session is a stateless signed cookie, `v1.<expiresAt>.<mac>`. Its key
 * is derived from the passphrase with scrypt, so changing the passphrase ends
 * every session at once, a restart ends none, and a stolen cookie is a slow
 * offline guess at the passphrase rather than a fast one.
 */

export const SESSION_COOKIE = "isitdown_session";
/** Thirty days: long enough that the operator's own browser rarely asks, short enough that a forgotten one stops working. */
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
/** Shorter than this, a startup warning — not a refusal, which would stop monitoring over a policy. */
export const RECOMMENDED_MIN_LENGTH = 12;
/** Login attempts per minute per client, whatever `RATE_LIMITS` says: guessing the passphrase is never cheap. */
export const LOGIN_ATTEMPTS_PER_MINUTE = 10;

const OPEN_PATHS = new Set(["/health", "/ready", "/auth/session", "/auth/login", "/auth/logout"]);
const OPEN_PREFIXES = ["/push/", "/heartbeat/", "/public"];
/** The dashboard's shell: the page, its hashed bundle, and the files a browser asks for on its own. */
const SHELL_PATHS = new Set(["/", "/index.html", "/favicon.svg", "/manifest.webmanifest", "/sw.js"]);
const SHELL_PREFIXES = ["/assets/", "/icons/"];

export function readPassphrase(env: NodeJS.ProcessEnv): string {
  return (env["DASHBOARD_PASSPHRASE"] ?? "").trim();
}

export interface SessionKeys {
  /** A cookie value good until `now + SESSION_DAYS`. */
  issue(now: number): string;
  /** Whether a cookie value was issued under this passphrase and has not expired. */
  verify(value: string | undefined, now: number): boolean;
  /** Constant-time comparison with the passphrase. */
  matches(candidate: string): boolean;
}

export function sessionKeys(passphrase: string): SessionKeys {
  // Derived once, at startup: the cost is what makes a captured cookie slow to brute-force.
  const key = scryptSync(passphrase, "isitdown-session-v1", 32);
  const expected = createHash("sha256").update(passphrase).digest();
  const mac = (expiresAt: number): string => createHmac("sha256", key).update(`v1.${expiresAt}`).digest("base64url");
  return {
    issue(now) {
      const expiresAt = now + SESSION_MS;
      return `v1.${expiresAt}.${mac(expiresAt)}`;
    },
    verify(value, now) {
      const match = /^v1\.(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
      if (match === null) return false;
      const expiresAt = Number(match[1]);
      if (!(expiresAt > now)) return false;
      return timingSafeEqual(Buffer.from(match[2] ?? ""), Buffer.from(mac(expiresAt)));
    },
    matches(candidate) {
      return timingSafeEqual(createHash("sha256").update(candidate).digest(), expected);
    },
  };
}

/** One cookie's value out of a `Cookie` header; no dependency for a single name. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export type PassphraseVerdict = "open" | "session" | "token" | "deny";

/** The whole decision, without `express`, so the combinations are tested as data. */
export function decidePassphrase(input: {
  method: string;
  path: string;
  sessionValid: boolean;
  tokenValid: boolean;
}): PassphraseVerdict {
  const { method, path } = input;
  if (input.sessionValid) return "session";
  if (OPEN_PATHS.has(path) || OPEN_PREFIXES.some((prefix) => path.startsWith(prefix))) return "open";
  const read = method === "GET" || method === "HEAD";
  if (read && (SHELL_PATHS.has(path) || SHELL_PREFIXES.some((prefix) => path.startsWith(prefix)))) return "open";
  if (input.tokenValid) return "token";
  return "deny";
}

/** How the passphrase gate let a request through, for the token check downstream. */
export function passphraseAccess(res: Response): PassphraseVerdict | undefined {
  const access: unknown = res.locals["passphraseAccess"];
  return access === "open" || access === "session" || access === "token" ? access : undefined;
}

/**
 * Whether the request came over TLS — directly, or through a trusted proxy
 * that says so. A client's own `X-Forwarded-Proto` cannot turn `Secure` off.
 */
function overTls(req: Request, trust: ProxyTrust): boolean {
  if (req.secure) return true;
  return trust.trusts(req.socket.remoteAddress) && (req.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() === "https";
}

function cookieHeader(value: string, maxAgeSeconds: number, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Strict",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export interface PassphraseGate {
  keys: SessionKeys;
  trust: ProxyTrust;
  /** Whether a presented API token is one this instance would accept at all. */
  tokenValid: (req: Request) => boolean;
  now?: () => number;
}

/**
 * The middleware: mounted before the API token check, so that check can
 * read how the request got in (`passphraseAccess`).
 */
export function passphraseGate(gate: PassphraseGate) {
  const now = gate.now ?? Date.now;
  return (req: Request, res: Response, next: NextFunction): void => {
    const verdict = decidePassphrase({
      method: req.method.toUpperCase(),
      path: req.path,
      sessionValid: gate.keys.verify(readCookie(req.headers.cookie, SESSION_COOKIE), now()),
      tokenValid: gate.tokenValid(req),
    });
    if (verdict === "deny") {
      res.status(401).json({ error: { message: "this dashboard asks for its passphrase", code: "passphrase_required" } });
      return;
    }
    res.locals["passphraseAccess"] = verdict;
    next();
  };
}

const loginBody = z.object({ passphrase: z.string().max(1024) });

/**
 * `GET /auth/session`, `POST /auth/login`, `POST /auth/logout`. Registered
 * whether or not a passphrase is set, so the dashboard can always ask.
 */
export function authRoutes(input: { keys: SessionKeys | null; trust: ProxyTrust; now?: () => number; limiter?: RateLimiter }): Router {
  const router = Router();
  const now = input.now ?? Date.now;
  const limiter =
    input.limiter ?? createRateLimiter({ write: LOGIN_ATTEMPTS_PER_MINUTE, push: 1, outbound: 1 }, now);

  router.get("/auth/session", (req, res) => {
    const required = input.keys !== null;
    const authenticated = required && input.keys!.verify(readCookie(req.headers.cookie, SESSION_COOKIE), now());
    res.json({ required, authenticated });
  });

  router.post("/auth/login", (req, res) => {
    const body = loginBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: { message: "send the passphrase as { \"passphrase\": \"…\" }" } });
      return;
    }
    if (input.keys === null) {
      res.status(409).json({ error: { message: "this dashboard has no passphrase: set DASHBOARD_PASSPHRASE to turn it on" } });
      return;
    }
    const retryAfter = limiter.take("write", clientAddress(req, input.trust) ?? "unknown");
    if (retryAfter > 0) {
      res.setHeader("retry-after", String(retryAfter));
      res.status(429).json({ error: { message: `Too many attempts; retry in ${retryAfter}s` } });
      return;
    }
    if (!input.keys.matches(body.data.passphrase)) {
      res.status(401).json({ error: { message: "that is not this dashboard's passphrase", code: "passphrase_wrong" } });
      return;
    }
    res.setHeader("set-cookie", cookieHeader(input.keys.issue(now()), SESSION_DAYS * 24 * 60 * 60, overTls(req, input.trust)));
    res.status(204).end();
  });

  router.post("/auth/logout", (req, res) => {
    res.setHeader("set-cookie", cookieHeader("", 0, overTls(req, input.trust)));
    res.status(204).end();
  });

  return router;
}
