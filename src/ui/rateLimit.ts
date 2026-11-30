import type { NextFunction, Request, Response } from "express";
import { clientAddress, type ProxyTrust } from "./trustedProxy.ts";

/**
 * Rate limiting — roadmap 9.9. An in-memory token bucket per client address
 * and per kind of request, with no dependency.
 *
 * Three kinds, because they cost different things:
 *
 * - `push`: `/push/:id` and `/heartbeat/:id`, public by construction (the
 *   operator's job calls them). A leaked URL must not be able to hammer the
 *   instance, every method included — a heartbeat GET asks for a provider read.
 * - `outbound`: the writes that make this instance read something elsewhere —
 *   a manual poll, a channel test, an adapter probe, a detection or preview,
 *   an AI summary. Each one is a request to someone else's server.
 * - `write`: every other state-changing request.
 *
 * Reads are never limited: the dashboard polls them, and a read costs a query.
 *
 * The client is `clientAddress` from roadmap 9.3: the socket's peer, and
 * `X-Forwarded-For` only when that peer is listed in `TRUSTED_PROXY` — so a
 * client cannot pick a fresh address per request by writing the header itself.
 *
 * Limits are per minute, refilled continuously; a bucket holds one minute's
 * worth, which is also the burst. `RATE_LIMITS` overrides them, e.g.
 * `write=60,push=300,outbound=5`, and `RATE_LIMITS=off` turns the limiter off.
 */

export type RateLimitKind = "push" | "outbound" | "write";

export const RATE_LIMIT_KINDS: readonly RateLimitKind[] = ["push", "outbound", "write"];

/** Per minute. Generous for a person, a dashboard and a fleet of cron jobs; not for a loop. */
export const DEFAULT_RATE_LIMITS: Readonly<Record<RateLimitKind, number>> = {
  push: 120,
  outbound: 10,
  write: 120,
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Writes that turn into a request to a provider, a channel or the AI provider. */
const OUTBOUND = [
  /^\/poll$/,
  /^\/config\/channels\/[^/]+\/test$/,
  /^\/debug\/adapters\/[^/]+\/probe$/,
  /^\/config\/discover$/,
  /^\/config\/services\/(detect|preview-components|preview-read)$/,
  /^\/incidents\/[^/]+\/[^/]+\/summary$/,
];

/** Which bucket a request draws from; `undefined` when it is not limited at all. */
export function classify(method: string, path: string): RateLimitKind | undefined {
  if (path.startsWith("/push/") || path.startsWith("/heartbeat/")) return "push";
  if (SAFE_METHODS.has(method.toUpperCase())) return undefined;
  if (OUTBOUND.some((pattern) => pattern.test(path))) return "outbound";
  return "write";
}

export interface RateLimitsReading {
  /** `null` when `RATE_LIMITS=off`. */
  limits: Record<RateLimitKind, number> | null;
  /** Entries that are not `kind=number` with a known kind — left at the default. */
  unusable: string[];
}

export function readRateLimits(env: Record<string, string | undefined>): RateLimitsReading {
  const raw = (env["RATE_LIMITS"] ?? "").trim();
  if (/^(off|false|0)$/i.test(raw)) return { limits: null, unusable: [] };
  const limits = { ...DEFAULT_RATE_LIMITS };
  const unusable: string[] = [];
  for (const entry of raw.split(/[\s,]+/).filter((e) => e !== "")) {
    const match = /^(\w+)=(\d+)$/.exec(entry);
    const kind = match?.[1] as RateLimitKind | undefined;
    const value = Number(match?.[2]);
    if (kind === undefined || !RATE_LIMIT_KINDS.includes(kind) || !(value > 0)) {
      unusable.push(entry);
      continue;
    }
    limits[kind] = value;
  }
  return { limits, unusable };
}

interface Bucket {
  tokens: number;
  at: number;
}

/** Above this many tracked clients, full buckets are forgotten; above it still, the oldest. */
const MAX_TRACKED = 10_000;

export interface RateLimiter {
  /** Takes one token; returns 0 when allowed, otherwise the seconds until one is back. */
  take(kind: RateLimitKind, client: string): number;
}

export function createRateLimiter(
  limits: Record<RateLimitKind, number>,
  now: () => number = Date.now,
): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const perMs = (kind: RateLimitKind): number => limits[kind] / 60_000;

  const refill = (bucket: Bucket, kind: RateLimitKind, at: number): void => {
    bucket.tokens = Math.min(limits[kind], bucket.tokens + (at - bucket.at) * perMs(kind));
    bucket.at = at;
  };

  const sweep = (at: number): void => {
    for (const [key, bucket] of buckets) {
      const kind = key.slice(0, key.indexOf(" ")) as RateLimitKind;
      refill(bucket, kind, at);
      if (bucket.tokens >= limits[kind]) buckets.delete(key);
    }
    for (const key of buckets.keys()) {
      if (buckets.size <= MAX_TRACKED) break;
      buckets.delete(key);
    }
  };

  return {
    take(kind, client) {
      const at = now();
      const key = `${kind} ${client}`;
      let bucket = buckets.get(key);
      if (bucket === undefined) {
        if (buckets.size >= MAX_TRACKED) sweep(at);
        bucket = { tokens: limits[kind], at };
        buckets.set(key, bucket);
      } else {
        refill(bucket, kind, at);
      }
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return 0;
      }
      return Math.max(1, Math.ceil((1 - bucket.tokens) / perMs(kind) / 1000));
    },
  };
}

/**
 * Middleware, mounted before the API token check so that guessing a token
 * spends the same bucket as any other write.
 */
export function rateLimit(
  limiter: RateLimiter,
  trust: ProxyTrust,
  onLimited: (kind: RateLimitKind) => void,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const kind = classify(req.method, req.path);
    if (kind === undefined) {
      next();
      return;
    }
    const retryAfter = limiter.take(kind, clientAddress(req, trust) ?? "unknown");
    if (retryAfter === 0) {
      next();
      return;
    }
    onLimited(kind);
    res.setHeader("retry-after", String(retryAfter));
    res.status(429).json({ error: { message: `Too many requests; retry in ${retryAfter}s` } });
  };
}
