import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readBackupState } from "./backupSchedule.ts";
import { readInstallEvent } from "./installHealth.ts";
import { FAILED_DELIVERY_WINDOW_MS } from "./selfMonitor.ts";

/**
 * Roadmap 12.5: the facts `isitdown doctor` needs that no other route answers —
 * disk, database integrity, delivery per channel, the dead-man's switch — read
 * in one place so the terminal does not have to piece them together from the
 * dashboard's own reads.
 *
 * Nothing here acts or judges: the CLI turns these facts into ✓ and ✗, the
 * same way the dashboard turns `/config/health` into its checklist.
 */
export interface DoctorChannel {
  id: string;
  /** The last message this channel took, drills left out; null if none ever. */
  lastOkAt: string | null;
}

export interface DoctorReport {
  /** Most recent finished poll cycle, and the interval it was meant to keep. */
  lastCycleAt: string | null;
  intervalMinutes: number;
  /** Enabled channels only: a switched-off channel has nothing to report. */
  channels: DoctorChannel[];
  /** Messages whose every attempt failed, in the last day. */
  deadLetters: number;
  storage: {
    dbBytes: number;
    /** Free bytes on the data volume; null for an in-memory database. */
    freeBytes: number | null;
    /** SQLite's own words: `ok`, or the problems `quick_check` found. */
    quickCheck: string;
  };
  /** Whether an outbound heartbeat URL is set (roadmap 10.5). */
  heartbeat: boolean;
  /**
   * The newest backup either way — the schedule's, or a download from
   * Settings, which the installation checklist counts too — and the schedule's
   * last error, if its most recent run failed.
   */
  backup: { lastOkAt: string | null; lastError: string | null };
}

export interface DoctorInputs {
  db: DatabaseSync;
  dbPath: string;
  intervalMinutes: number;
  enabledChannels: readonly string[];
  heartbeat: boolean;
  nowMs: number;
}

export function doctorReport(inputs: DoctorInputs): DoctorReport {
  const { db } = inputs;
  const lastCycle = db.prepare("SELECT MAX(finished_at) AS at FROM poll_cycles").get() as { at: string | null };
  const lastOk = db.prepare(
    "SELECT MAX(sent_at) AS at FROM notifications WHERE channel = ? AND ok = 1 AND drill = 0",
  );
  const dead = db
    .prepare("SELECT COUNT(*) AS n FROM notifications WHERE ok = 0 AND attempts > 1 AND drill = 0 AND sent_at >= ?")
    .get(new Date(inputs.nowMs - FAILED_DELIVERY_WINDOW_MS).toISOString()) as { n: number };
  const [pages] = db.prepare("PRAGMA page_count").all() as { page_count: number }[];
  const [size] = db.prepare("PRAGMA page_size").all() as { page_size: number }[];
  const findings = (db.prepare("PRAGMA quick_check").all() as { quick_check: string }[]).map((row) => row.quick_check);
  const backup = readBackupState(db);
  const downloaded = readInstallEvent(db, "backup");
  const newestBackup = [backup.lastOkAt, downloaded].filter((at): at is string => at !== null).sort().at(-1) ?? null;

  return {
    lastCycleAt: lastCycle.at,
    intervalMinutes: inputs.intervalMinutes,
    channels: inputs.enabledChannels.map((id) => ({
      id,
      lastOkAt: (lastOk.get(id) as { at: string | null }).at,
    })),
    deadLetters: dead.n,
    storage: {
      dbBytes: (pages?.page_count ?? 0) * (size?.page_size ?? 0),
      freeBytes: freeBytes(inputs.dbPath),
      quickCheck: findings.join("; "),
    },
    heartbeat: inputs.heartbeat,
    backup: { lastOkAt: newestBackup, lastError: backup.lastError },
  };
}

function freeBytes(dbPath: string): number | null {
  if (dbPath === ":memory:") return null;
  const stats = statfsSync(dirname(dbPath));
  return stats.bavail * stats.bsize;
}
