import { dirname, join } from "node:path";
import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import type { OverallStatus } from "../../core/types.ts";
import { readAllTransitions, type Transition } from "../../light/transitions.ts";
import { ArgsError } from "../watch/args.ts";
import { renderMonthlyReport } from "./report.ts";

/**
 * `isitdown history` and `isitdown report` — roadmap 11.3.
 *
 * The Light edition's transitions log, read where it lies: no instance to ask,
 * no server, just the file the Light edition appends to and the month files
 * beside it. Read-only, like every command here but the four that write.
 */

type Translate = (key: string, params?: Record<string, string>) => string;
const translate: Translate = (key, params) => t(SOURCE_LOCALE, key, params);

export const HISTORY_USAGE = translate("cli.history.usage");
export const REPORT_USAGE = translate("cli.report.usage");

const EXIT = { OK: 0, FAILED: 1, USAGE: 64 } as const;

const STATUS_KEY: Record<OverallStatus, string> = {
  operational: "status.operational",
  degraded: "status.degraded",
  partial_outage: "status.partial-outage",
  major_outage: "status.major-outage",
  unknown: "status.unknown",
};

/**
 * The log the Light edition writes: beside `DATA_PATH` when it is set — the
 * same variable the edition reads, so `docker exec` needs no flag — and
 * otherwise `data/transitions.jsonl` under the folder the command runs in.
 */
export function defaultFile(env: NodeJS.ProcessEnv): string {
  const dataPath = env["DATA_PATH"]?.trim();
  return dataPath === undefined || dataPath === "" ? join("data", "transitions.jsonl") : join(dirname(dataPath), "transitions.jsonl");
}

export interface HistoryArgs {
  file: string;
  providers: string[];
  /** ISO instant; transitions before it are left out. `null` keeps all. */
  since: string | null;
  json: boolean;
}

/** `30d`, `12h`, `90m`, or a date / instant; anything else is a usage error. */
export function parseSince(value: string, now: Date): string {
  const relative = /^(\d+)([dhm])$/.exec(value);
  if (relative !== null) {
    const unit = { d: 86_400_000, h: 3_600_000, m: 60_000 }[relative[2] as "d" | "h" | "m"];
    return new Date(now.getTime() - Number(relative[1]) * unit).toISOString();
  }
  const absolute = Date.parse(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(absolute)) return new Date(absolute).toISOString();
  throw new ArgsError("cli.history.error.invalidSince", { value });
}

/** Reads `--file`, `--provider a,b` (repeatable) and `--json` — shared by both commands. */
function readCommon(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  extra: Record<string, (value: string) => void>,
  flags: Record<string, () => void> = {},
): { file: string; providers: string[] } {
  let file = defaultFile(env);
  const providers: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const flag = flags[arg];
    if (flag !== undefined) {
      flag();
      continue;
    }
    if (arg !== "--file" && arg !== "--provider" && extra[arg] === undefined) {
      throw new ArgsError("cli.error.unknownOption", { option: arg });
    }
    const value = argv[i + 1];
    if (value === undefined) throw new ArgsError("cli.error.missingValue", { option: arg });
    i++;
    if (arg === "--file") file = value;
    else if (arg === "--provider") providers.push(...value.split(",").map((id) => id.trim()).filter((id) => id !== ""));
    else extra[arg]?.(value);
  }
  return { file, providers };
}

export function parseHistoryArgs(argv: readonly string[], env: NodeJS.ProcessEnv, now: Date): HistoryArgs {
  let since: string | null = null;
  let json = false;
  const common = readCommon(argv, env, { "--since": (value) => (since = parseSince(value, now)) }, { "--json": () => (json = true) });
  return { ...common, since, json };
}

export interface ReportArgs {
  file: string;
  providers: string[];
  month: string;
}

export function parseReportArgs(argv: readonly string[], env: NodeJS.ProcessEnv, now: Date): ReportArgs {
  // The month so far, when none is named: what "how is this month going" asks.
  let month = now.toISOString().slice(0, 7);
  const common = readCommon(argv, env, {
    "--month": (value) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new ArgsError("cli.report.error.invalidMonth", { value });
      month = value;
    },
  });
  return { ...common, month };
}

export interface HistoryDeps {
  out(text: string): void;
  err(text: string): void;
  now(): Date;
}

/** `2026-10-03 14:02 UTC` — the log is UTC, and says so. */
const when = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

async function load(file: string, providers: readonly string[], deps: HistoryDeps): Promise<Transition[] | null> {
  let read: Awaited<ReturnType<typeof readAllTransitions>>;
  try {
    read = await readAllTransitions(file);
  } catch (error) {
    deps.err(`${translate("cli.history.error.read", { file, reason: error instanceof Error ? error.message : String(error) })}\n`);
    return null;
  }
  // Said, never fatal: one cut-short line is what a crash leaves behind.
  if (read.skipped > 0) deps.err(`${translate("cli.history.skipped", { count: String(read.skipped), file })}\n`);
  const keep = new Set(providers);
  return keep.size === 0 ? read.transitions : read.transitions.filter((entry) => keep.has(entry.provider));
}

export async function runHistory(args: HistoryArgs, deps: HistoryDeps): Promise<number> {
  const all = await load(args.file, args.providers, deps);
  if (all === null) return EXIT.FAILED;
  const shown = args.since === null ? all : all.filter((entry) => entry.at >= (args.since as string));

  if (args.json) {
    deps.out(`${JSON.stringify(shown, null, 2)}\n`);
    return EXIT.OK;
  }
  if (shown.length === 0) {
    deps.out(`${translate("cli.history.none", { file: args.file })}\n`);
    return EXIT.OK;
  }
  for (const entry of shown) {
    const subject = entry.component === undefined ? entry.provider : `${entry.provider} / ${entry.name ?? entry.component}`;
    const to = translate(STATUS_KEY[entry.to]);
    const line =
      entry.from === null
        ? translate("cli.history.first", { at: when(entry.at), subject, to })
        : translate("cli.history.line", { at: when(entry.at), subject, from: translate(STATUS_KEY[entry.from]), to });
    const incidents = entry.incidents.map((incident) => incident.name || incident.id).join("; ");
    deps.out(incidents === "" ? `${line}\n` : `${line} — ${incidents}\n`);
  }
  return EXIT.OK;
}

export async function runReport(args: ReportArgs, deps: HistoryDeps): Promise<number> {
  const all = await load(args.file, args.providers, deps);
  if (all === null) return EXIT.FAILED;
  deps.out(renderMonthlyReport(all, args.month, deps.now()));
  return EXIT.OK;
}

function stdio(): HistoryDeps {
  return {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    now: () => new Date(),
  };
}

function usageError(error: unknown, usage: string): number {
  if (!(error instanceof ArgsError)) throw error;
  process.stderr.write(`${translate(error.key, error.params)}\n\n${usage}`);
  return EXIT.USAGE;
}

export async function historyMain(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let args: HistoryArgs;
  try {
    args = parseHistoryArgs(argv, env, new Date());
  } catch (error) {
    return usageError(error, HISTORY_USAGE);
  }
  return runHistory(args, stdio());
}

export async function reportMain(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let args: ReportArgs;
  try {
    args = parseReportArgs(argv, env, new Date());
  } catch (error) {
    return usageError(error, REPORT_USAGE);
  }
  return runReport(args, stdio());
}
