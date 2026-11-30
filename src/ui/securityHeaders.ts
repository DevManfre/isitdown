import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { NextFunction, Request, Response } from "express";

/**
 * Security headers — roadmap 9.10. A few lines rather than `helmet`.
 *
 * Every response gets the restrictive defaults below. The three routes that
 * answer with an HTML page (the dashboard, the public status page, the monthly
 * report) replace the Content-Security-Policy with their own — the dashboard
 * with a fresh nonce, the other two with the hash of their inline styles: none
 * of them needs `unsafe-inline` or `unsafe-eval`.
 */

/** Stamped by Vite on every tag it writes (vite.config.ts `html.cspNonce`). */
export const CSP_NONCE_PLACEHOLDER = "__ISITDOWN_CSP_NONCE__";

/** A JSON body, an SVG badge or a CSV is not a page: it may load nothing and run nothing. */
const DEFAULT_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * The service worker. A worker runs under the policy its own script arrived
 * with, not the page's, and this one only ever fetches its own origin — the
 * document and the shell assets it caches (public/sw.js).
 */
const WORKER_CSP = "default-src 'none'; connect-src 'self'";
const SERVICE_WORKER_PATH = "/sw.js";

/** Every powerful feature off: the dashboard asks for none of them. */
const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "camera=()",
  "geolocation=()",
  "gyroscope=()",
  "magnetometer=()",
  "microphone=()",
  "payment=()",
  "usb=()",
].join(", ");

export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

const policy = (directives: Record<string, string>): string =>
  Object.entries(directives)
    .map(([name, value]) => `${name} ${value}`)
    .join("; ");

/**
 * The dashboard. Scripts and stylesheets are its own files plus the nonce'd
 * pre-paint theme script; styles are also Google Fonts' stylesheet (and its
 * font files) and the few `<style>` tags libraries write at runtime, which
 * carry the nonce (lib/cspNonce.ts). Images are any https origin, because each
 * provider tile asks the provider's own domain, then DuckDuckGo, for a favicon.
 * Never framed: every control in it is a write.
 */
export function dashboardCsp(nonce: string): string {
  return policy({
    "default-src": "'self'",
    "script-src": `'self' 'nonce-${nonce}'`,
    "style-src": `'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
    "font-src": "'self' https://fonts.gstatic.com",
    "img-src": "'self' data: https:",
    "connect-src": "'self'",
    "worker-src": "'self'",
    "manifest-src": "'self'",
    "object-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'self'",
    "frame-ancestors": "'none'",
  });
}

/**
 * A server-rendered page: its own `<style>` blocks, allowed by their hash, and
 * nothing else to load. A hash rather than a nonce because the page builders
 * stay pure functions of their data. The public status page is read-only and
 * public by construction, so anybody may frame it (a wiki, an intranet home);
 * the monthly report is the operator's.
 */
export function pageCsp(html: string, framable: boolean): string {
  const hashes = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(
    ([, css = ""]) => `'sha256-${createHash("sha256").update(css).digest("base64")}'`,
  );
  return policy({
    "default-src": "'none'",
    "style-src": hashes.length === 0 ? "'none'" : hashes.join(" "),
    "img-src": "'self' data:",
    "base-uri": "'none'",
    "form-action": "'none'",
    "frame-ancestors": framable ? "*" : "'none'",
  });
}

/** Mounted first: the defaults every response leaves with unless a page route sets its own. */
export function securityHeaders() {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("content-security-policy", req.path === SERVICE_WORKER_PATH ? WORKER_CSP : DEFAULT_CSP);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("permissions-policy", PERMISSIONS_POLICY);
    next();
  };
}

/**
 * `GET /` and `GET /index.html`: the built page with a fresh nonce in every
 * place Vite put the placeholder, and the policy naming it. Read per request,
 * not once: `dev:docker` rewrites the bundle under a running server, and the
 * page is a few kilobytes. Anything else falls through to the static files.
 */
export function dashboardPage(publicDir: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (req.path !== "/" && req.path !== "/index.html") return next();
    let html: string;
    try {
      html = await readFile(join(publicDir, "index.html"), "utf8");
    } catch {
      return next();
    }
    const nonce = newNonce();
    res.setHeader("content-security-policy", dashboardCsp(nonce));
    // The nonce changes every response, so a cached copy would carry a stale
    // one — and the service worker keeps its own offline copy anyway.
    res.setHeader("cache-control", "no-cache");
    res.type("html").send(html.replaceAll(CSP_NONCE_PLACEHOLDER, nonce));
  };
}
