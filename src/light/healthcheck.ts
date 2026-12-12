import { stat } from "node:fs/promises";
import { readBindHost } from "../core/bindHost.ts";
import { loadConfig } from "./config/loadConfig.ts";
import { readLightHttpPort } from "./httpServer.ts";

/**
 * The image's HEALTHCHECK. With the optional HTTP port on (roadmap 11.1) it
 * asks `/ready`, the same reading a Kubernetes probe gets: a cycle within three
 * intervals, and not one in which every provider failed. Without it — the
 * default — there is no server to probe, so the state file's mtime is the proof
 * that a cycle completed, since every cycle writes it. Three intervals of slack
 * absorbs one slow or failed cycle without flapping.
 */
const CONFIG_PATH = process.env["CONFIG_PATH"] ?? "/app/config/config.yml";
const DATA_PATH = process.env["DATA_PATH"] ?? "/app/data/state.json";
const ALLOWED_INTERVALS = 3;

/** A wildcard bind is reached on loopback; a specific address on itself. */
function probeHost(env: NodeJS.ProcessEnv): string {
  const host = readBindHost(env);
  if (host === "0.0.0.0" || host === "::") return "127.0.0.1";
  return host.includes(":") ? `[${host}]` : host;
}

try {
  const port = readLightHttpPort(process.env);
  if (port !== null) {
    const response = await fetch(`http://${probeHost(process.env)}:${port}/ready`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      const { reason } = (await response.json().catch(() => ({}))) as { reason?: string };
      process.stderr.write(`unhealthy: /ready answered ${response.status}${reason === undefined ? "" : `: ${reason}`}\n`);
      process.exit(1);
    }
    process.exit(0);
  }

  const config = await loadConfig(CONFIG_PATH, process.env);
  const maxAgeMs = config.polling.intervalMinutes * 60_000 * ALLOWED_INTERVALS;
  const { mtimeMs } = await stat(DATA_PATH);
  const ageMs = Date.now() - mtimeMs;

  if (ageMs > maxAgeMs) {
    process.stderr.write(
      `unhealthy: ${DATA_PATH} last written ${Math.round(ageMs / 1000)}s ago, allowed ${Math.round(maxAgeMs / 1000)}s\n`,
    );
    process.exit(1);
  }
  process.exit(0);
} catch (error) {
  process.stderr.write(`unhealthy: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
