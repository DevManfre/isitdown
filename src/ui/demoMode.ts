import type { NextFunction, Request, Response } from "express";

/**
 * The public demo — roadmap 10.12. `DEMO_MODE=true` is one switch for an
 * instance strangers can open: it seeds the demo history (`demoSeed.ts`),
 * refuses every write, and the entrypoint closes the way out of the process
 * (`refuseHttp` in `src/core/proxy.ts`).
 *
 * Every visitor shares the one instance, so nothing one of them does may be
 * seen by the next. Refusing by method rather than by a list of routes means a
 * route added tomorrow is closed without anyone remembering to.
 */
export const demoMode = (env: Record<string, string | undefined>): boolean => env["DEMO_MODE"] === "true";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Written by any method, a plain GET included: a cron job calls them with curl. */
const WRITTEN_BY_GET = ["/push/", "/heartbeat/"];

/**
 * The one write let through to its route, which answers it without storing it
 * (`preferences.routes.ts`): the theme, the language and "I have seen this" are
 * the visitor's own, and the browser keeps what it needs of them.
 */
const PREFERENCES = "/api/preferences";

export function refusedInDemo(method: string, path: string): boolean {
  const lower = path.toLowerCase();
  if (WRITTEN_BY_GET.some((prefix) => lower.startsWith(prefix))) return true;
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  return !(method.toUpperCase() === "PATCH" && path === PREFERENCES);
}

/** The preferences a visitor may change for their own tab; the rest are the instance's. */
export const VISITOR_PREFERENCES: ReadonlySet<string> = new Set([
  "theme",
  "uiLocale",
  "timeZone",
  "density",
  "mapView",
  "wizardDone",
  "tourSeen",
  "lastSeenAt",
  "seenVersion",
]);

export const DEMO_REFUSAL = "This is a read-only demo: nothing can be changed here";

export function demoGuard() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!refusedInDemo(req.method, req.path)) return next();
    res.status(403).json({ error: { message: DEMO_REFUSAL } });
  };
}
