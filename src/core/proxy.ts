import http from "node:http";
import { Agent, EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import type { Logger } from "./logger.ts";

/**
 * The one dispatcher every `fetch` in the process goes through — set here,
 * once, by each edition's entrypoint. Status pages, notifiers, update check,
 * catalog and heartbeat all end up in it, which is why it is a process switch
 * rather than an option on `src/core/http.ts`: the helper is not the only
 * caller of `fetch`, and a setting some requests ignore is a bug report that
 * reads "Slack works, Telegram does not". Two things live in it.
 *
 * Corporate proxies — roadmap 10.7. A network where the only way out is an
 * HTTP proxy is a network where IsItDown read nothing: Node's `fetch` ignores
 * `HTTP_PROXY` unless told otherwise. `HTTP_PROXY`, `HTTPS_PROXY` and
 * `NO_PROXY`, upper or lower case (lower wins, as in Node), credentials in the
 * proxy URL included. TCP, ICMP and DNS probes are not HTTP and never go
 * through it.
 *
 * Connections kept between cycles — roadmap 8.6. Node's own dispatcher drops an
 * idle connection after four seconds, so with a poll every three minutes every
 * provider cost a fresh TCP and TLS handshake on every cycle. Twenty public
 * status pages measured on 2026-12-06 all held an idle connection open for at
 * least 239 seconds; keeping ours for {@link KEEP_ALIVE_MS} lets the next
 * cycle's read reuse it. A server that closes first is no harm: the pool
 * notices the close and opens a new connection, as it did every time before.
 */

/**
 * How long an idle connection is kept. Longer than a default cycle can take to
 * come round — three minutes, plus the scheduler's tenth of jitter and the
 * poller's stagger — and shorter than the 239 seconds the most impatient
 * measured server allowed, so the pool rarely reaches for a socket the other
 * side is closing at that very moment.
 */
export const KEEP_ALIVE_MS = 230_000;

const POOLED = { keepAliveTimeout: KEEP_ALIVE_MS, keepAliveMaxTimeout: KEEP_ALIVE_MS } as const;

const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"] as const;

let active = false;

/**
 * Whether this process is sending its requests through a proxy right now —
 * what the egress policy asks, rather than re-reading the environment, so the
 * two can never disagree.
 */
export function proxyActive(): boolean {
  return active;
}

/** True when any proxy variable is set, in either case. */
export function proxyConfigured(env: Record<string, string | undefined>): boolean {
  return PROXY_VARS.some((name) => (env[name]?.trim() ?? "") !== "");
}

/** `http://user:secret@proxy:3128` → `http://proxy:3128`: the log never carries the credential. */
function redact(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}`;
  } catch {
    return "(not a URL)";
  }
}

/**
 * Installs the process's dispatcher: pooled connections always, and the proxy
 * the environment names when it names one — said once in the log. With no
 * proxy variable nothing is logged. Returns what puts the process back as it
 * was: the entrypoints never need it, a test does.
 */
export function useHttpDispatcher(env: Record<string, string | undefined>, logger: Logger): () => void {
  const previous = getGlobalDispatcher();
  if (!proxyConfigured(env)) {
    const pooled = new Agent(POOLED);
    setGlobalDispatcher(pooled);
    return () => {
      setGlobalDispatcher(previous);
      void pooled.close();
    };
  }
  const pick = (lower: string): string | undefined => {
    const value = env[lower] ?? env[lower.toUpperCase()];
    return value === undefined || value.trim() === "" ? undefined : value.trim();
  };
  const httpProxy = pick("http_proxy");
  const httpsProxy = pick("https_proxy");
  const noProxy = pick("no_proxy");
  // Node's switch, for what goes through `node:http` and `node:https` rather
  // than `fetch`; the `fetch` dispatcher it also installs is replaced just
  // below by one that pools, reading the same three variables.
  const resetNodeAgents = http.setGlobalProxyFromEnv(env);
  // Empty rather than absent: undici falls back on `process.env` for a missing
  // one, and the variables this function was handed are the ones that count.
  const proxied = new EnvHttpProxyAgent({
    ...POOLED,
    httpProxy: httpProxy ?? "",
    httpsProxy: httpsProxy ?? "",
    noProxy: noProxy ?? "",
  });
  setGlobalDispatcher(proxied);
  active = true;
  logger.info("requests go through an HTTP proxy", {
    ...(httpProxy === undefined ? {} : { http: redact(httpProxy) }),
    ...(httpsProxy === undefined ? {} : { https: redact(httpsProxy) }),
    noProxy: noProxy ?? "",
  });
  return () => {
    resetNodeAgents();
    setGlobalDispatcher(previous);
    void proxied.close();
    active = false;
  };
}

/**
 * Closes the way out: every `fetch` from here on fails before a name is
 * resolved or a socket opened. For the UI edition's public demo (roadmap
 * 10.12), whose promise is that it calls nobody. In the dispatcher rather than
 * in the egress policy, because the update check, the catalog and the notifiers
 * call `fetch` without asking the policy. Returns what puts the process back.
 */
export function refuseHttp(): () => void {
  const previous = getGlobalDispatcher();
  const closed = new Agent({
    connect: (_options, callback) => callback(new Error("outgoing requests are off in this process"), null),
  });
  setGlobalDispatcher(closed);
  return () => {
    setGlobalDispatcher(previous);
    void closed.close();
  };
}
