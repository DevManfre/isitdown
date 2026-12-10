import { ArgsError, DEFAULT_URL } from "../watch/args.ts";

export interface DoctorArgs {
  /** Base URL of the UI edition instance to examine. */
  url: string;
  token: string;
}

/**
 * `isitdown doctor [--url] [--token]` (roadmap 12.5). Same connection settings
 * as `status`, from the same environment variables, so a script that already
 * runs one can run the other.
 */
export function parseDoctorArgs(argv: readonly string[], env: NodeJS.ProcessEnv): DoctorArgs {
  let url = (env["ISITDOWN_URL"] ?? "").trim() || DEFAULT_URL;
  let token = (env["ISITDOWN_TOKEN"] ?? "").trim() || (env["API_TOKEN"] ?? "").trim();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg !== "--url" && arg !== "--token") throw new ArgsError("cli.error.unknownOption", { option: arg });
    const value = argv[i + 1];
    if (value === undefined) throw new ArgsError("cli.error.missingValue", { option: arg });
    i++;
    if (arg === "--url") url = value;
    else token = value.trim();
  }
  try {
    new URL(url);
  } catch {
    throw new ArgsError("cli.error.invalidUrl", { value: url });
  }
  return { url, token };
}
