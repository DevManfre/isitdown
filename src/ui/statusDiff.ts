import type { StatusBody } from "./statusBody.ts";

type Row = StatusBody["providers"][number];

/**
 * What a cycle moved in `/status` (roadmap 8.7): the rows that changed, whole
 * and in the route's own shape, so the dashboard can patch its copy instead of
 * re-reading the fleet.
 *
 * `fetchedAt` travels apart from the rows: every successful read moves it, so
 * counting it as a change would send the whole fleet every cycle and the diff
 * would save nothing. It travels compactly too — one instant, then each row's
 * offset from it in milliseconds, in fleet order, `null` where the row did not
 * move. The stream is not compressed (a compressor would hold frames back), and
 * a map of ids to full timestamps outweighed the gzipped `/status` it replaces.
 *
 * `resync` is the way out whenever a patch could not be trusted — no earlier
 * body to compare with, or the fleet itself added, removed or reordered
 * providers — and asks the client for one full re-read.
 */
export type StatusPatch =
  | { resync: true }
  | {
      providers: Row[];
      /** `null` when no row was read again without changing. */
      reads: { base: string; offsets: (number | null)[] } | null;
      /** Only when a group's composite moved: most cycles leave them alone. */
      groups?: StatusBody["groups"];
      pollIntervalMinutes: number;
      lastPollAt: string | null;
      backfilling: boolean;
    };

const withoutReadTime = (row: Row): string => JSON.stringify({ ...row, fetchedAt: null });

export function diffStatus(before: StatusBody | undefined, after: StatusBody): StatusPatch {
  if (before === undefined) return { resync: true };
  const ids = (body: StatusBody) => body.providers.map((row) => row.id).join("\n");
  if (ids(before) !== ids(after)) return { resync: true };

  const providers: Row[] = [];
  const reread: (number | null)[] = [];
  for (const [index, row] of after.providers.entries()) {
    const was = before.providers[index];
    const moved = was === undefined || withoutReadTime(was) !== withoutReadTime(row);
    if (moved) providers.push(row);
    const read = !moved && was.fetchedAt !== row.fetchedAt && row.fetchedAt !== null ? Date.parse(row.fetchedAt) : NaN;
    reread.push(Number.isNaN(read) ? null : read);
  }
  const times = reread.filter((at): at is number => at !== null);
  const base = times.length === 0 ? null : Math.min(...times);
  const groupsMoved = JSON.stringify(before.groups) !== JSON.stringify(after.groups);
  return {
    providers,
    reads:
      base === null
        ? null
        : { base: new Date(base).toISOString(), offsets: reread.map((at) => (at === null ? null : at - base)) },
    ...(groupsMoved ? { groups: after.groups } : {}),
    pollIntervalMinutes: after.pollIntervalMinutes,
    lastPollAt: after.lastPollAt,
    backfilling: after.backfilling,
  };
}
