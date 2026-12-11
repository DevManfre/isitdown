import { ArgsError, DEFAULT_URL } from "../watch/args.ts";

export const WRITE_COMMANDS = ["mute", "unmute", "poll", "annotate"] as const;
export type WriteCommand = (typeof WRITE_COMMANDS)[number];

export const isWriteCommand = (command: string | undefined): command is WriteCommand =>
  (WRITE_COMMANDS as readonly string[]).includes(command ?? "");

/** What one invocation asks the instance to do — one shape per command. */
export type WriteAction =
  | { command: "mute"; provider: string; minutes?: number | undefined }
  | { command: "unmute"; provider: string }
  | { command: "poll"; provider?: string | undefined }
  | { command: "annotate"; label: string; provider?: string | undefined; at: string };

export interface WriteArgs {
  url: string;
  token: string;
  /** Skip the y/N question — what a script passes. */
  yes: boolean;
  action: WriteAction;
}

/**
 * `90m`, `2h`, `1d`, `1h30m`, or a bare number of minutes. Null for anything
 * else, and for zero: a mute that ends before it starts is a typo.
 */
export function parseDuration(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text) || null;
  const match = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/.exec(text);
  if (match === null || text === "") return null;
  const minutes = Number(match[1] ?? 0) * 1440 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return minutes > 0 ? minutes : null;
}

/**
 * `isitdown mute|unmute|poll|annotate …` (roadmap 12.1). The connection comes
 * from the same flags and variables `status` reads, so a script that already
 * reads the fleet can act on it with the same environment.
 */
export function parseWriteArgs(
  command: WriteCommand,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  now: () => Date = () => new Date(),
): WriteArgs {
  let url = (env["ISITDOWN_URL"] ?? "").trim() || DEFAULT_URL;
  let token = (env["ISITDOWN_TOKEN"] ?? "").trim() || (env["API_TOKEN"] ?? "").trim();
  let yes = false;
  let provider: string | undefined;
  let at: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--yes" || arg === "-y") {
      yes = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const takesValue = arg === "--url" || arg === "--token" || (command === "annotate" && (arg === "--provider" || arg === "--at"));
    if (!takesValue) throw new ArgsError("cli.error.unknownOption", { option: arg });
    const value = argv[i + 1];
    if (value === undefined) throw new ArgsError("cli.error.missingValue", { option: arg });
    i++;
    if (arg === "--url") url = value;
    else if (arg === "--token") token = value.trim();
    else if (arg === "--provider") provider = value.trim();
    else at = value;
  }

  try {
    new URL(url);
  } catch {
    throw new ArgsError("cli.error.invalidUrl", { value: url });
  }

  const tooMany = (max: number): void => {
    if (positional.length > max) throw new ArgsError("cli.write.error.unexpected", { value: positional[max] ?? "" });
  };
  let action: WriteAction;
  switch (command) {
    case "mute": {
      tooMany(2);
      const [id, duration] = positional;
      if (id === undefined) throw new ArgsError("cli.write.error.missingProvider", {});
      let minutes: number | undefined;
      if (duration !== undefined) {
        const parsed = parseDuration(duration);
        if (parsed === null) throw new ArgsError("cli.write.error.invalidDuration", { value: duration });
        minutes = parsed;
      }
      action = { command, provider: id, minutes };
      break;
    }
    case "unmute": {
      tooMany(1);
      const [id] = positional;
      if (id === undefined) throw new ArgsError("cli.write.error.missingProvider", {});
      action = { command, provider: id };
      break;
    }
    case "poll":
      tooMany(1);
      action = { command, provider: positional[0] };
      break;
    case "annotate": {
      tooMany(1);
      const label = (positional[0] ?? "").trim();
      if (label === "") throw new ArgsError("cli.write.error.missingLabel", {});
      let when = now();
      if (at !== undefined) {
        when = new Date(at);
        if (Number.isNaN(when.getTime())) throw new ArgsError("cli.write.error.invalidAt", { value: at });
      }
      action = { command, label, provider: provider === "" ? undefined : provider, at: when.toISOString() };
      break;
    }
  }
  return { url, token, yes, action };
}
