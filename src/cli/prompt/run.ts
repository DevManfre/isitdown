import { spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * `isitdown prompt` — the fleet's worst state as one symbol for a shell
 * prompt or a tmux status line (roadmap 12.3).
 *
 * A prompt runs this before every command line, so it has one rule above all:
 * **never slow, never noisy.** It reads a cache file and prints; it never
 * waits for the network. When the cache is older than `MAX_AGE_MS` it starts
 * a detached `isitdown prompt --refresh` (see `refresh.ts`) and answers with
 * what the cache says now — the prompt is one refresh behind, never late. An
 * instance that cannot be reached prints nothing at all: a prompt is no place
 * for an error message.
 *
 * This file imports node built-ins only — no zod, no i18n catalogs — because
 * everything it loads is paid on every prompt. It holds no human-readable
 * text either: what it prints is a symbol, a count and a provider's own name.
 */

/** How old the cache may be before a refresh is started. */
export const MAX_AGE_MS = 60_000;
/** A refresh still holding the lock after this long is presumed dead. */
const LOCK_STALE_MS = 30_000;
const DEFAULT_URL = "http://localhost:3000";

export interface PromptCache {
  url: string;
  /** Epoch milliseconds of the refresh that wrote it. */
  fetchedAt: number;
  /** True when that refresh could not read the instance: prints nothing. */
  unreachable: boolean;
  /** Providers not operational, in the instance's order. Empty when all is well. */
  troubled: { name: string; status: string }[];
}

export interface PromptArgs {
  url: string;
  token: string;
  /** `{symbol}`, `{count}` and `{name}`; absent means the built-in two shapes. */
  format: string | undefined;
}

/** Parses the fast path's flags; null for anything it does not know, left to the full command to explain. */
export function parsePromptArgs(argv: readonly string[], env: NodeJS.ProcessEnv): PromptArgs | null {
  let url = (env["ISITDOWN_URL"] ?? "").trim() || DEFAULT_URL;
  let token = (env["ISITDOWN_TOKEN"] ?? "").trim() || (env["API_TOKEN"] ?? "").trim();
  let format: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    if ((arg !== "--url" && arg !== "--token" && arg !== "--format") || value === undefined) return null;
    i++;
    if (arg === "--url") url = value;
    else if (arg === "--token") token = value.trim();
    else format = value;
  }
  try {
    new URL(url);
  } catch {
    return null;
  }
  return { url, token, format };
}

export function cacheDir(env: NodeJS.ProcessEnv): string {
  // The XDG base directory spec's cache, as every other CLI tool on the machine uses it.
  const base = (env["XDG_CACHE_HOME"] ?? "").trim() || join(homedir(), ".cache");
  return join(base, "isitdown");
}

export function readCache(dir: string): PromptCache | null {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "prompt.json"), "utf8")) as Partial<PromptCache>;
    if (typeof parsed.url !== "string" || typeof parsed.fetchedAt !== "number" || !Array.isArray(parsed.troubled)) return null;
    return {
      url: parsed.url,
      fetchedAt: parsed.fetchedAt,
      unreachable: parsed.unreachable === true,
      troubled: parsed.troubled.filter(
        (entry): entry is { name: string; status: string } => typeof entry?.name === "string" && typeof entry.status === "string",
      ),
    };
  } catch {
    return null;
  }
}

/**
 * Nothing when all is well (a prompt that always says "ok" is one nobody
 * reads); `◐ 2` when something is degraded; `● GitHub` when something is
 * down, `● GitHub +1` when more than one is.
 */
export function renderPrompt(cache: PromptCache, format: string | undefined): string {
  if (cache.unreachable || cache.troubled.length === 0) return "";
  const down = cache.troubled.filter((entry) => entry.status === "major_outage");
  const worst = down.length > 0 ? down : cache.troubled;
  const name = `${worst[0]?.name ?? ""}${worst.length > 1 ? ` +${worst.length - 1}` : ""}`;
  const symbol = down.length > 0 ? "●" : "◐";
  const template = format ?? (down.length > 0 ? "{symbol} {name}" : "{symbol} {count}");
  return template
    .replaceAll("{symbol}", symbol)
    .replaceAll("{count}", String(worst.length))
    .replaceAll("{name}", name);
}

/**
 * Takes the refresh lock, so a burst of prompts (a pane split, a loop of
 * commands) starts one refresh rather than one each. A lock older than
 * `LOCK_STALE_MS` belonged to a refresh that died, and is taken over.
 */
function takeLock(dir: string, now: number): boolean {
  const lock = join(dir, "prompt.lock");
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true; // no cache dir yet: the refresh makes it
    try {
      if (now - statSync(lock).mtimeMs < LOCK_STALE_MS) return false;
      writeFileSync(lock, String(process.pid));
      return true;
    } catch {
      return false;
    }
  }
}

/** Starts `isitdown prompt --refresh` detached, the token in its environment rather than on its command line. */
function spawnRefresh(args: PromptArgs, env: NodeJS.ProcessEnv): void {
  const script = process.argv[1];
  if (script === undefined) return;
  const child = spawn(process.execPath, [...process.execArgv, script, "prompt", "--refresh", "--url", args.url], {
    detached: true,
    stdio: "ignore",
    env: { ...env, ISITDOWN_TOKEN: args.token },
  });
  child.on("error", () => {});
  child.unref();
}

export interface PromptDeps {
  now: number;
  out(text: string): void;
  refresh(args: PromptArgs): void;
}

/**
 * The fast path. Returns the exit code — always 0 once the flags parsed, since
 * a prompt that exits non-zero turns some shells' prompt red — or null when
 * the flags need the full command's usage message.
 */
export function printPrompt(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  deps: PromptDeps = {
    now: Date.now(),
    out: (text) => process.stdout.write(text),
    refresh: (args) => spawnRefresh(args, env),
  },
): number | null {
  const args = parsePromptArgs(argv, env);
  if (args === null) return null;
  const dir = cacheDir(env);
  const cache = readCache(dir);
  const sameInstance = cache !== null && cache.url === args.url;
  if (!sameInstance || deps.now - cache.fetchedAt >= MAX_AGE_MS) {
    if (takeLock(dir, deps.now)) deps.refresh(args);
  }
  if (sameInstance) {
    const text = renderPrompt(cache, args.format);
    if (text !== "") deps.out(text);
  }
  return 0;
}
