import type { ProviderGroupStatus, ProviderStatus, StatusResponse } from "./types.ts";

/**
 * What a cycle event says moved in `/status` (roadmap 8.7) — the server's
 * `StatusPatch` in `src/ui/statusDiff.ts`, as it arrives over the wire.
 */
export interface StatusPatch {
  resync?: boolean;
  providers?: ProviderStatus[];
  /** Rows read again without changing: an instant, then each row's offset from it in ms, in fleet order. */
  reads?: { base: string; offsets: (number | null)[] } | null;
  groups?: ProviderGroupStatus[];
  pollIntervalMinutes?: number;
  lastPollAt?: string | null;
  backfilling?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads a patch off the wire, or `null` when it is not one this tab can
 * apply — the caller then re-reads `/status` in full. A wrong guess here costs
 * one request; a patch applied half-right would leave a tile lying until the
 * next full read, so anything unexpected is refused rather than repaired.
 *
 * A hand check rather than zod: the dashboard ships no schema library, and
 * the shape is this server's own `/status` row.
 */
export function readStatusPatch(raw: unknown): StatusPatch | null {
  if (!isRecord(raw) || raw.resync === true) return null;
  const { providers, reads, groups, pollIntervalMinutes, lastPollAt, backfilling } = raw;
  if (!Array.isArray(providers) || !providers.every((row) => isRecord(row) && typeof row.id === "string")) return null;
  if (reads !== null && (!isRecord(reads) || typeof reads.base !== "string" || !Array.isArray(reads.offsets))) return null;
  if (groups !== undefined && !Array.isArray(groups)) return null;
  if (typeof pollIntervalMinutes !== "number" || typeof backfilling !== "boolean") return null;
  if (lastPollAt !== null && typeof lastPollAt !== "string") return null;
  return raw as StatusPatch;
}

/**
 * `/status` with the patch applied, or `null` when it does not fit the copy
 * the tab holds — a row it has never seen — and a full re-read is the only
 * honest answer.
 */
export function applyStatusPatch(
  old: StatusResponse,
  patch: StatusPatch,
  serverNow: string | undefined,
): StatusResponse | null {
  const replaced = new Map((patch.providers ?? []).map((row) => [row.id, row]));
  const known = new Set(old.providers.map((row) => row.id));
  for (const id of replaced.keys()) {
    if (!known.has(id)) return null;
  }
  // Offsets are positional: a copy holding a different fleet cannot use them.
  const reads = patch.reads ?? null;
  const base = reads === null ? NaN : Date.parse(reads.base);
  if (reads !== null && (reads.offsets.length !== old.providers.length || Number.isNaN(base))) return null;
  return {
    ...old,
    providers: old.providers.map((row, index) => {
      const next = replaced.get(row.id);
      if (next !== undefined) return next;
      const offset = reads?.offsets[index];
      return typeof offset === "number" ? { ...row, fetchedAt: new Date(base + offset).toISOString() } : row;
    }),
    ...(patch.groups === undefined ? {} : { groups: patch.groups }),
    ...(patch.pollIntervalMinutes === undefined ? {} : { pollIntervalMinutes: patch.pollIntervalMinutes }),
    ...(patch.lastPollAt === undefined ? {} : { lastPollAt: patch.lastPollAt }),
    ...(patch.backfilling === undefined ? {} : { backfilling: patch.backfilling }),
    ...(serverNow === undefined ? {} : { serverNow }),
  };
}
