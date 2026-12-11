import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import { createReadApi, type ReadApi } from "../mcp/api.ts";
import { ArgsError } from "../watch/args.ts";
import { HttpStatusError } from "../watch/client.ts";
import { parseDoctorArgs, type DoctorArgs } from "./args.ts";
import { doctorResponseSchema, installHealthSchema, type DoctorResponse, type InstallHealth } from "./schema.ts";

type Translate = (key: string, params?: Record<string, string | number>) => string;
const translate: Translate = (key, params) => t(SOURCE_LOCALE, key, params);

export const DOCTOR_USAGE = translate("cli.doctor.usage");

/** 0: every line passed. 1: at least one ✗. 64: the command line itself was wrong. */
export const EXIT = { HEALTHY: 0, PROBLEMS: 1, USAGE: 64 } as const;

/**
 * The UI edition's own self-monitor threshold (`LOW_DISK_BYTES` in
 * `src/ui/selfMonitor.ts`), repeated rather than imported: the CLI never
 * imports `src/ui`.
 */
export const LOW_DISK_BYTES = 256 * 1024 * 1024;
/** The readiness rule: a cycle older than three intervals means polling stopped. */
const STALE_CYCLE_INTERVALS = 3;
/** A backup older than a month protects a fleet that no longer exists. */
export const STALE_BACKUP_DAYS = 30;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const CORRUPTION_MANUAL = "https://github.com/DevManfre/isitdown/blob/main/docs/docker.md#48-a-database-that-will-not-open";

/** ✓ passed, ✗ failed, · could not be proven either way (and does not fail). */
export type Mark = "ok" | "fail" | "unknown";
const SYMBOL: Record<Mark, string> = { ok: "✓", fail: "✗", unknown: "·" };

export interface Finding {
  mark: Mark;
  text: string;
  /** What to do about it; only for ✗ and ·. */
  advice?: string | undefined;
}

function ago(at: string, nowMs: number): string {
  const ms = Math.max(0, nowMs - Date.parse(at));
  if (ms < 60 * MINUTE_MS) return translate("cli.doctor.ago.minutes", { count: Math.floor(ms / MINUTE_MS) });
  if (ms < DAY_MS) return translate("cli.doctor.ago.hours", { count: Math.floor(ms / (60 * MINUTE_MS)) });
  return translate("cli.doctor.ago.days", { count: Math.floor(ms / DAY_MS) });
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** Every line of the checklist, from the two reads. Pure, so each rule is testable on its own. */
export function diagnose(url: string, report: DoctorResponse, health: InstallHealth, nowMs: number): Finding[] {
  const findings: Finding[] = [{ mark: "ok", text: translate("cli.doctor.instance.ok", { url, version: report.version }) }];

  if (report.update.status === "available") {
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.update.available", { version: report.update.latestVersion ?? "?" }),
      advice: translate("cli.doctor.update.advice"),
    });
  } else if (report.update.status === "current") {
    findings.push({ mark: "ok", text: translate("cli.doctor.update.current") });
  } else {
    findings.push({ mark: "unknown", text: translate("cli.doctor.update.unknown"), advice: translate("cli.doctor.update.unknownAdvice") });
  }

  if (report.lastCycleAt === null) {
    findings.push({ mark: "fail", text: translate("cli.doctor.cycle.never"), advice: translate("cli.doctor.cycle.advice") });
  } else if (nowMs - Date.parse(report.lastCycleAt) > STALE_CYCLE_INTERVALS * report.intervalMinutes * MINUTE_MS) {
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.cycle.stale", { ago: ago(report.lastCycleAt, nowMs), minutes: report.intervalMinutes }),
      advice: translate("cli.doctor.cycle.advice"),
    });
  } else {
    findings.push({ mark: "ok", text: translate("cli.doctor.cycle.ok", { ago: ago(report.lastCycleAt, nowMs) }) });
  }

  if (report.channels.length === 0) {
    findings.push({ mark: "fail", text: translate("cli.doctor.channels.none"), advice: translate("cli.doctor.channels.advice") });
  }
  for (const channel of report.channels) {
    findings.push(
      channel.lastOkAt === null
        ? { mark: "unknown", text: translate("cli.doctor.channel.never", { id: channel.id }), advice: translate("cli.doctor.channel.neverAdvice") }
        : { mark: "ok", text: translate("cli.doctor.channel.ok", { id: channel.id, ago: ago(channel.lastOkAt, nowMs) }) },
    );
  }

  findings.push(
    report.deadLetters === 0
      ? { mark: "ok", text: translate("cli.doctor.deadLetters.none") }
      : { mark: "fail", text: translate("cli.doctor.deadLetters.some", { count: report.deadLetters }), advice: translate("cli.doctor.deadLetters.advice") },
  );

  const { storage } = report;
  const size = formatBytes(storage.dbBytes);
  if (storage.freeBytes === null) {
    findings.push({ mark: "unknown", text: translate("cli.doctor.disk.memory", { size }) });
  } else if (storage.freeBytes < LOW_DISK_BYTES) {
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.disk.low", { free: formatBytes(storage.freeBytes), size }),
      advice: translate("cli.doctor.disk.advice"),
    });
  } else {
    findings.push({ mark: "ok", text: translate("cli.doctor.disk.ok", { free: formatBytes(storage.freeBytes), size }) });
  }

  findings.push(
    storage.quickCheck === "ok"
      ? { mark: "ok", text: translate("cli.doctor.integrity.ok") }
      : {
          mark: "fail",
          text: translate("cli.doctor.integrity.fail", { findings: storage.quickCheck }),
          advice: translate("cli.doctor.integrity.advice", { url: CORRUPTION_MANUAL }),
        },
  );

  findings.push(
    report.heartbeat
      ? { mark: "ok", text: translate("cli.doctor.heartbeat.ok") }
      : { mark: "fail", text: translate("cli.doctor.heartbeat.missing"), advice: translate("cli.doctor.heartbeat.advice") },
  );

  const { backup } = report;
  if (backup.lastError !== null) {
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.backup.failed", { error: backup.lastError }),
      advice: translate("cli.doctor.backup.advice"),
    });
  } else if (backup.lastOkAt === null) {
    findings.push({ mark: "fail", text: translate("cli.doctor.backup.never"), advice: translate("cli.doctor.backup.advice") });
  } else if (nowMs - Date.parse(backup.lastOkAt) > STALE_BACKUP_DAYS * DAY_MS) {
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.backup.stale", { ago: ago(backup.lastOkAt, nowMs) }),
      advice: translate("cli.doctor.backup.advice"),
    });
  } else {
    findings.push({ mark: "ok", text: translate("cli.doctor.backup.ok", { ago: ago(backup.lastOkAt, nowMs) }) });
  }

  // Roadmap 5.16's health score, as Settings shows it: checks passed out of
  // checks run, with abandoned providers counted against it too.
  const attention = health.checks.filter((check) => check.state !== "ok");
  const score = { ok: health.checks.length - attention.length, total: health.checks.length };
  if (attention.length === 0 && health.abandoned.length === 0) {
    findings.push({ mark: "ok", text: translate("cli.doctor.score.ok", score) });
  } else {
    const items = [
      ...attention.map((check) => check.id),
      ...health.abandoned.map((provider) => translate("cli.doctor.score.abandoned", { name: provider.name })),
    ];
    findings.push({
      mark: "fail",
      text: translate("cli.doctor.score.attention", score),
      advice: translate("cli.doctor.score.advice", { items: items.join(", ") }),
    });
  }
  return findings;
}

export function render(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `${SYMBOL[finding.mark]} ${finding.text}${finding.advice === undefined ? "" : `\n    → ${finding.advice}`}\n`)
    .join("");
}

export interface DoctorDeps {
  api: ReadApi;
  out(text: string): void;
  now(): number;
}

function describeFailure(error: unknown): string {
  if (error instanceof HttpStatusError && error.status === 401) return translate("cli.watch.error.unauthorized");
  if (error instanceof HttpStatusError && error.status === 403) return translate("cli.watch.error.forbidden");
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reads `/config/doctor` and `/config/health`, prints the checklist, answers
 * the exit code. An instance that cannot be read is the checklist's first ✗,
 * not a different kind of failure: a script asking "is it healthy" gets the
 * same non-zero answer either way.
 */
export async function runDoctor(args: DoctorArgs, deps: DoctorDeps): Promise<number> {
  let report: DoctorResponse;
  let health: InstallHealth;
  try {
    [report, health] = await Promise.all([
      deps.api.get("/config/doctor", {}, doctorResponseSchema),
      deps.api.get("/config/health", {}, installHealthSchema),
    ]);
  } catch (error) {
    deps.out(
      render([
        {
          mark: "fail",
          text: translate("cli.doctor.instance.fail", { url: args.url, reason: describeFailure(error) }),
          advice: translate("cli.doctor.instance.advice"),
        },
      ]),
    );
    return EXIT.PROBLEMS;
  }
  const findings = diagnose(args.url, report, health, deps.now());
  deps.out(render(findings));
  return findings.some((finding) => finding.mark === "fail") ? EXIT.PROBLEMS : EXIT.HEALTHY;
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let args: DoctorArgs;
  try {
    args = parseDoctorArgs(argv, env);
  } catch (error) {
    if (error instanceof ArgsError) {
      process.stderr.write(`${translate(error.key, error.params)}\n\n${DOCTOR_USAGE}`);
      return EXIT.USAGE;
    }
    throw error;
  }
  return runDoctor(args, {
    api: createReadApi(args.url, args.token),
    out: (text) => process.stdout.write(text),
    now: () => Date.now(),
  });
}
