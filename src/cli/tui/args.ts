import { ArgsError, DEFAULT_URL } from "../watch/args.ts";

export const DEFAULT_REFRESH_SECONDS = 30;

export interface TuiArgs {
  url: string;
  /** Empty string means unauthenticated — the TUI then reads only and hides its write keys. */
  token: string;
  refreshMs: number;
}

/**
 * `isitdown tui [--url <url>] [--token <token>] [--refresh <seconds>]`
 * (roadmap 12.4). The connection comes from the same environment `status`
 * and the write commands read — `ISITDOWN_URL`, `ISITDOWN_TOKEN`, then
 * `API_TOKEN` — so a shell set up for one is set up for all of them.
 */
export function parseTuiArgs(argv: readonly string[], env: NodeJS.ProcessEnv): TuiArgs {
  let url = (env["ISITDOWN_URL"] ?? "").trim() || DEFAULT_URL;
  let token = (env["ISITDOWN_TOKEN"] ?? "").trim() || (env["API_TOKEN"] ?? "").trim();
  let refreshSeconds = DEFAULT_REFRESH_SECONDS;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg !== "--url" && arg !== "--token" && arg !== "--refresh") {
      throw new ArgsError("cli.error.unknownOption", { option: arg });
    }
    const value = argv[++i];
    if (value === undefined) throw new ArgsError("cli.error.missingValue", { option: arg });
    if (arg === "--url") url = value;
    else if (arg === "--token") token = value.trim();
    else {
      refreshSeconds = Number(value);
      if (!Number.isFinite(refreshSeconds) || refreshSeconds <= 0) {
        throw new ArgsError("cli.error.invalidInterval", { value });
      }
    }
  }

  try {
    new URL(url);
  } catch {
    throw new ArgsError("cli.error.invalidUrl", { value: url });
  }

  return { url, token, refreshMs: refreshSeconds * 1000 };
}
