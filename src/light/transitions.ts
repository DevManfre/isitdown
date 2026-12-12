import { appendFile, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import type { NormalizedStatus, OverallStatus } from "../core/types.ts";

/**
 * The Light edition's memory — roadmap 11.3.
 *
 * The state file holds the present and nothing else. This is the past, kept as
 * small as it can be and still answer "what happened this month": one JSON line
 * per *transition* — a provider or one of its components moving from one status
 * to another — never per sample. A quiet provider writes nothing at all, so a
 * year of a calm fleet is a few kilobytes.
 *
 * Written by the Light edition's file state store, which already sees every
 * reading replace the one before it; the core never knows the file exists.
 *
 * One file per month: the active `transitions.jsonl`, and once a record for a
 * new month arrives, the finished month moves aside to
 * `transitions-YYYY-MM.jsonl`. The newest `keep` months are kept, the current
 * one included. A month a file is what `isitdown report --month` reads, and
 * what an operator deletes when they want a month gone.
 *
 * Appended, never rewritten, so a crash mid-write leaves at worst a truncated
 * last line, which the reader skips.
 */

const STATUSES = ["operational", "degraded", "partial_outage", "major_outage", "unknown"] as const;

export const transitionSchema = z.object({
  /** Format version, so a later shape can be told apart from this one. */
  v: z.literal(1),
  /** ISO 8601, UTC: when the reading that changed was taken. */
  at: z.string().datetime(),
  provider: z.string(),
  /** Absent for the provider's overall status; a component's id otherwise. */
  component: z.string().optional(),
  /** The component's name, so a report reads without the provider's page. */
  name: z.string().optional(),
  /** `null` the first time this provider or component is ever read. */
  from: z.enum(STATUSES).nullable(),
  to: z.enum(STATUSES),
  /** Incidents open on the page at the time, by id and title. */
  incidents: z.array(z.object({ id: z.string(), name: z.string() })),
});

export type Transition = z.infer<typeof transitionSchema>;

/** The default `history.keep`: a year of months. */
export const DEFAULT_KEEP_MONTHS = 12;

/**
 * Every transition between one reading of a provider and the next. A
 * component present in only one of the two is a transition from or to
 * nothing only when it appears — one that disappears is a page that stopped
 * listing it, not a status, and is left out.
 */
export function transitionsBetween(previous: NormalizedStatus | null, next: NormalizedStatus): Transition[] {
  const incidents = next.activeIncidents.map((incident) => ({ id: incident.id, name: incident.name }));
  const base = { v: 1 as const, at: next.fetchedAt, provider: next.provider, incidents };
  const found: Transition[] = [];

  const before: OverallStatus | null = previous?.overallStatus ?? null;
  if (before !== next.overallStatus) found.push({ ...base, from: before, to: next.overallStatus });

  const earlier = new Map((previous?.components ?? []).map((component) => [component.id, component.status]));
  for (const component of next.components) {
    const was = earlier.get(component.id) ?? null;
    if (was === component.status) continue;
    found.push({ ...base, component: component.id, name: component.name, from: was, to: component.status });
  }
  return found;
}

const monthOf = (iso: string): string => iso.slice(0, 7);

/** `transitions.jsonl` → `transitions-2026-10.jsonl`. */
export function rotatedName(activePath: string, month: string): string {
  const extension = extname(activePath);
  return join(dirname(activePath), `${basename(activePath, extension)}-${month}${extension}`);
}

/** The month files beside `activePath`, oldest first, as `{ month, path }`. */
export async function rotatedFiles(activePath: string): Promise<{ month: string; path: string }[]> {
  const extension = extname(activePath);
  const stem = basename(activePath, extension);
  const pattern = new RegExp(`^${escapeRegExp(stem)}-(\\d{4}-\\d{2})${escapeRegExp(extension)}$`);
  let names: string[];
  try {
    names = await readdir(dirname(activePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => ({ name, match: pattern.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({ month: match[1] as string, path: join(dirname(activePath), name) }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Reads one file's transitions. A line that is not a whole, valid record — the
 * one a crash cut short, or one a person broke by hand — is counted and
 * skipped rather than costing the rest of the file.
 */
export async function readTransitions(path: string): Promise<{ transitions: Transition[]; skipped: number }> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { transitions: [], skipped: 0 };
    throw error;
  }
  const transitions: Transition[] = [];
  let skipped = 0;
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    const result = transitionSchema.safeParse(parsed);
    if (result.success) transitions.push(result.data);
    else skipped += 1;
  }
  return { transitions, skipped };
}

/** Every month file and then the active one, in time order. */
export async function readAllTransitions(activePath: string): Promise<{ transitions: Transition[]; skipped: number }> {
  const paths = [...(await rotatedFiles(activePath)).map((file) => file.path), activePath];
  const transitions: Transition[] = [];
  let skipped = 0;
  for (const path of paths) {
    const read = await readTransitions(path);
    transitions.push(...read.transitions);
    skipped += read.skipped;
  }
  transitions.sort((a, b) => a.at.localeCompare(b.at));
  return { transitions, skipped };
}

export interface TransitionLog {
  append(transitions: readonly Transition[]): Promise<void>;
}

export function createTransitionLog(options: { path: string; keep: () => number }): TransitionLog {
  const { path } = options;
  /** The month the active file holds; `undefined` until it has been looked at. */
  let activeMonth: string | null | undefined;

  async function monthOnDisk(): Promise<string | null> {
    // A crash can leave the last line cut short. Appending straight after it
    // would glue the next record onto it and lose both, so it is ended first.
    const raw = await readFile(path, "utf8").catch(() => "");
    if (raw !== "" && !raw.endsWith("\n")) await appendFile(path, "\n", "utf8");
    const { transitions } = await readTransitions(path);
    const first = transitions[0];
    return first === undefined ? null : monthOf(first.at);
  }

  async function rotate(finished: string): Promise<void> {
    const target = rotatedName(path, finished);
    // A month file already there — a clock set back, or a restore — gets the
    // active file appended rather than overwritten.
    const existing = await readFile(target, "utf8").catch(() => null);
    if (existing === null) await rename(path, target);
    else {
      await appendFile(target, await readFile(path, "utf8"), "utf8");
      await rm(path);
    }
    const files = await rotatedFiles(path);
    // `keep` counts the active month too.
    const surplus = files.length - Math.max(0, options.keep() - 1);
    for (const file of files.slice(0, Math.max(0, surplus))) await rm(file.path, { force: true });
  }

  return {
    async append(transitions) {
      if (transitions.length === 0) return;
      await mkdir(dirname(path), { recursive: true });
      if (activeMonth === undefined) activeMonth = await monthOnDisk();

      // Grouped by month, so a flush straddling midnight on the 1st still
      // lands each record in its own month's file.
      let batch: string[] = [];
      const flushBatch = async (): Promise<void> => {
        if (batch.length === 0) return;
        await appendFile(path, batch.join(""), "utf8");
        batch = [];
      };
      for (const transition of transitions) {
        const month = monthOf(transition.at);
        if (activeMonth !== null && month > activeMonth) {
          await flushBatch();
          await rotate(activeMonth);
          activeMonth = null;
        }
        if (activeMonth === null) activeMonth = month;
        batch.push(`${JSON.stringify(transition)}\n`);
      }
      await flushBatch();
    },
  };
}
