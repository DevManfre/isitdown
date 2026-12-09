import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { drillEnded, drillReadings, drillStarted, type DrillReadings } from "../core/drill.ts";
import { t } from "../core/i18n/index.ts";
import type { Logger } from "../core/logger.ts";
import { normalizedStatusSchema } from "../core/status.schema.ts";
import type { NormalizedStatus, StatusChange } from "../core/types.ts";

/** How long a drill runs when nobody says, and the longest one may. */
export const DRILL_DEFAULT_MINUTES = 15;
export const DRILL_MAX_MINUTES = 120;

/**
 * Sends after a drill's end still counted as its own: the all-clear is handed to
 * the dispatcher at the end, and a channel retrying it lands a little later.
 */
const REACHED_GRACE_MS = 5 * 60_000;

export interface FireDrill {
  id: number;
  providerId: string;
  startedAt: string;
  endsAt: string;
  /** Null while it runs. */
  endedAt: string | null;
}

/** Who a drill reached, per channel, read off the delivery log. */
export interface DrillReach {
  channel: string;
  sent: number;
  failed: number;
}

export type StartDrillResult =
  | { kind: "started"; drill: FireDrill }
  | { kind: "busy"; drill: FireDrill };

export interface FireDrills {
  start(providerId: string, minutes: number): Promise<StartDrillResult>;
  /** Ends a running drill now. Null when there is no such drill, or it is over. */
  end(id: number): Promise<FireDrill | null>;
  /** Ends every drill whose time is up. Asked after every cycle and at boot. */
  sweep(): Promise<void>;
  /** The running drill, or else the last one, with who it reached. */
  current(): { drill: FireDrill; reached: DrillReach[] } | null;
  /** Whether a drill is running for the provider — what keeps escalation going. */
  isRunning(providerId: string): boolean;
  /** Stops the end-of-drill timer. */
  stop(): void;
}

export interface FireDrillDeps {
  db: DatabaseSync;
  logger: Logger;
  /** The provider's last real reading, which the drill starts from. */
  lastReading(providerId: string): Promise<NormalizedStatus | null>;
  /** The notification locale, for the pretend incident's name. */
  locale(): Promise<string>;
  /** The real dispatcher, with the context a cycle would use. */
  dispatch(changes: StatusChange[]): Promise<unknown>;
  now?: (() => number) | undefined;
}

const rowSchema = z.object({
  id: z.number(),
  provider_id: z.string(),
  started_at: z.string(),
  ends_at: z.string(),
  ended_at: z.string().nullable(),
  baseline: z.string(),
  reading: z.string(),
});

const toDrill = (row: z.infer<typeof rowSchema>): FireDrill => ({
  id: row.id,
  providerId: row.provider_id,
  startedAt: row.started_at,
  endsAt: row.ends_at,
  endedAt: row.ended_at,
});

const readingsOf = (row: z.infer<typeof rowSchema>): DrillReadings => ({
  baseline: normalizedStatusSchema.parse(JSON.parse(row.baseline)) as NormalizedStatus,
  reading: normalizedStatusSchema.parse(JSON.parse(row.reading)) as NormalizedStatus,
});

/**
 * Fire drills for the UI edition — roadmap 15.10. The pretend outage and its
 * all-clear are the diff engine's (`core/drill.ts`); this keeps the drill in
 * SQLite and hands what it says to the real dispatcher, so routing, quiet
 * hours, escalation and every channel treat it as they would a real outage.
 *
 * Nothing here touches `provider_state`, the samples or the incidents table: a
 * drill leaves no trace in the history, the uptime or the poller's baseline.
 * Its messages are in the delivery log, marked, which is where "who did it
 * reach" is answered from.
 *
 * One drill at a time, across the fleet: two overlapping drills are two pages
 * that each make the other harder to judge.
 */
export function createFireDrills(deps: FireDrillDeps): FireDrills {
  const { db, logger } = deps;
  const now = deps.now ?? Date.now;
  let timer: NodeJS.Timeout | undefined;

  const selectRunning = db.prepare("SELECT * FROM fire_drills WHERE ended_at IS NULL ORDER BY id LIMIT 1");
  const selectLatest = db.prepare("SELECT * FROM fire_drills ORDER BY id DESC LIMIT 1");
  const selectById = db.prepare("SELECT * FROM fire_drills WHERE id = ?");
  const selectDue = db.prepare("SELECT * FROM fire_drills WHERE ended_at IS NULL AND ends_at <= ?");
  const insert = db.prepare(
    "INSERT INTO fire_drills (provider_id, started_at, ends_at, baseline, reading) VALUES (?, ?, ?, ?, ?)",
  );
  const markEnded = db.prepare("UPDATE fire_drills SET ended_at = ? WHERE id = ? AND ended_at IS NULL");
  const selectReach = db.prepare(
    `SELECT channel, SUM(ok) AS sent, SUM(1 - ok) AS failed FROM notifications
     WHERE drill = 1 AND provider_id = ? AND sent_at >= ? AND sent_at <= ?
     GROUP BY channel ORDER BY channel`,
  );

  const running = (): z.infer<typeof rowSchema> | null => {
    const raw = selectRunning.get();
    return raw === undefined ? null : rowSchema.parse(raw);
  };

  /** Arms one timer for the running drill's end; the sweep after each cycle is the fallback. */
  function arm(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const row = running();
    if (row === null) return;
    const delay = Math.max(0, Date.parse(row.ends_at) - now());
    timer = setTimeout(() => {
      void sweep();
    }, delay);
    timer.unref();
  }

  async function finish(row: z.infer<typeof rowSchema>): Promise<FireDrill> {
    const at = new Date(now()).toISOString();
    // Marked first: a second sweep landing while the all-clear is being sent
    // must find nothing left to end, or the all-clear goes out twice.
    if (markEnded.run(at, row.id).changes === 0) return toDrill(rowSchema.parse(selectById.get(row.id)));
    logger.info("fire drill ended", { providerId: row.provider_id, id: row.id });
    try {
      await deps.dispatch(drillEnded(readingsOf(row), at));
    } catch (error) {
      logger.error("a fire drill's all-clear could not be sent", {
        providerId: row.provider_id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { ...toDrill(row), endedAt: at };
  }

  async function sweep(): Promise<void> {
    const due = selectDue.all(new Date(now()).toISOString()).map((raw) => rowSchema.parse(raw));
    for (const row of due) await finish(row);
    arm();
  }

  return {
    async start(providerId, minutes) {
      const busy = running();
      if (busy !== null) return { kind: "busy", drill: toDrill(busy) };
      const startedAt = new Date(now()).toISOString();
      const endsAt = new Date(now() + minutes * 60_000).toISOString();
      const readings = drillReadings(
        providerId,
        await deps.lastReading(providerId),
        startedAt,
        t(await deps.locale(), "notification.drill-incident"),
      );
      const { lastInsertRowid } = insert.run(
        providerId,
        startedAt,
        endsAt,
        JSON.stringify(readings.baseline),
        JSON.stringify(readings.reading),
      );
      const drill: FireDrill = { id: Number(lastInsertRowid), providerId, startedAt, endsAt, endedAt: null };
      logger.warn("fire drill started — real messages are going out, marked as a drill", { providerId, endsAt });
      arm();
      await deps.dispatch(drillStarted(readings));
      return { kind: "started", drill };
    },

    async end(id) {
      const raw = selectById.get(id);
      if (raw === undefined) return null;
      const row = rowSchema.parse(raw);
      if (row.ended_at !== null) return null;
      const ended = await finish(row);
      arm();
      return ended;
    },

    sweep,

    current() {
      const raw = selectLatest.get();
      if (raw === undefined) return null;
      const row = rowSchema.parse(raw);
      const until = new Date(Date.parse(row.ended_at ?? new Date(now()).toISOString()) + REACHED_GRACE_MS).toISOString();
      const reached = z
        .array(z.object({ channel: z.string(), sent: z.number(), failed: z.number() }))
        .parse(selectReach.all(row.provider_id, row.started_at, until));
      return { drill: toDrill(row), reached };
    },

    isRunning(providerId) {
      return running()?.provider_id === providerId;
    },

    stop() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
