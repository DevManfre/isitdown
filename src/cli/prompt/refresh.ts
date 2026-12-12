import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import { createReadApi, type ReadApi } from "../mcp/api.ts";
import { statusResponseSchema } from "../watch/schema.ts";
import { cacheDir, parsePromptArgs, printPrompt, type PromptCache } from "./run.ts";

/**
 * The slow half of `isitdown prompt` (roadmap 12.3): what the detached
 * `prompt --refresh` runs. Reads `/status` once, writes the cache the fast
 * path reads, releases the lock. Every failure becomes a cache that says
 * "unreachable" — so the prompt prints nothing, and does not start another
 * refresh on every keystroke until the cache ages again.
 *
 * Also where a mistyped `isitdown prompt --colour` lands, since the fast path
 * hands back anything it does not recognise: this side has the i18n
 * catalogs to explain it with.
 */

export const PROMPT_USAGE = t(SOURCE_LOCALE, "cli.prompt.usage");

/** A hung instance must not keep a background process alive past a few prompts. */
const REFRESH_TIMEOUT_MS = 10_000;

export async function refreshCache(url: string, api: ReadApi, dir: string, now: () => number = Date.now): Promise<PromptCache> {
  let cache: PromptCache;
  try {
    const body = await api.get("/status", {}, statusResponseSchema);
    cache = {
      url,
      fetchedAt: now(),
      unreachable: false,
      troubled: body.providers
        .filter((provider) => provider.enabled && provider.overallStatus !== "operational")
        .map((provider) => ({ name: provider.name, status: provider.overallStatus })),
    };
  } catch {
    cache = { url, fetchedAt: now(), unreachable: true, troubled: [] };
  }
  mkdirSync(dir, { recursive: true });
  // Written aside and renamed over, so a prompt never reads half a file.
  const temp = join(dir, `prompt.json.${process.pid}`);
  writeFileSync(temp, JSON.stringify(cache));
  renameSync(temp, join(dir, "prompt.json"));
  rmSync(join(dir, "prompt.lock"), { force: true });
  return cache;
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const refresh = argv.includes("--refresh");
  const args = parsePromptArgs(
    argv.filter((arg) => arg !== "--refresh"),
    env,
  );
  if (args === null) {
    process.stderr.write(`${t(SOURCE_LOCALE, "cli.prompt.error.usage")}\n\n${PROMPT_USAGE}`);
    return 64;
  }
  if (!refresh) return printPrompt(argv, env) ?? 64;
  setTimeout(() => process.exit(0), REFRESH_TIMEOUT_MS).unref();
  await refreshCache(args.url, createReadApi(args.url, args.token), cacheDir(env));
  return 0;
}
