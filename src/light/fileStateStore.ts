import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { providerRuntimeStateSchema } from "../core/status.schema.ts";
import type { MessageRefStore } from "../core/messageRefStore.interface.ts";
import type { ProviderRuntimeState, StateStore } from "../core/stateStore.interface.ts";
import { transitionsBetween, type Transition, type TransitionLog } from "./transitions.ts";
import type { DampingState, Freshness, NormalizedStatus, Suspicion } from "../core/types.ts";

const FORMAT_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FORMAT_VERSION),
  providers: z.record(z.string(), providerRuntimeStateSchema),
  /**
   * Message ids per channel and incident (roadmap 3.19), keyed by a serialised
   * triple. Defaulted rather than versioned: a file written before message
   * editing existed simply has none, and a version bump would have made an
   * upgrade fatal for a feature that is off by default.
   */
  messageRefs: z.record(z.string(), z.string()).prefault({}),
});

const baseline = (): ProviderRuntimeState => ({
  last: null,
  failureCount: 0,
  degradedNotified: false,
  notifyBaseline: null,
  pending: null,
  suspicions: [],
  freshness: null,
});

/** The file store adds one call to the shared contract: write what has changed. */
export interface FileStateStore extends StateStore, MessageRefStore {
  /**
   * Writes the file if anything changed since the last write. The Light
   * scheduler calls it once at the end of every cycle; `close` calls it too.
   */
  flush(): Promise<void>;
}

/**
 * The Light edition's state store: one JSON file, kept in memory. Mutations
 * only mark it dirty; `flush` rewrites it via a temporary file plus a rename,
 * so a crash mid-write cannot leave a truncated file behind.
 *
 * Writing once per cycle rather than once per mutation is ALE-234: every write
 * serialises every provider, and a cycle makes several mutations per provider,
 * so per-mutation writes made a cycle cost grow with the square of the fleet.
 * A crash mid-cycle loses that cycle's changes, which the next cycle reads
 * again anyway.
 *
 * A file that fails validation is fatal rather than silently reset: starting
 * from an empty store would make the next cycle re-notify every provider, which
 * is exactly the alert burst the design exists to prevent.
 */
export interface FileStateStoreOptions {
  /**
   * Where each provider's and component's status changes are appended
   * (roadmap 11.3). Absent writes none — a test that only cares about state.
   */
  transitions?: TransitionLog | undefined;
}

export async function createFileStateStore(path: string, options: FileStateStoreOptions = {}): Promise<FileStateStore> {
  const file = await readState(path);
  const providers = new Map<string, ProviderRuntimeState>(Object.entries(file.providers));
  const messageRefs = new Map<string, string>(Object.entries(file.messageRefs));

  /** One key from the triple, serialised so an incident id containing anything is safe. */
  const refKey = (channel: string, providerId: string, incidentId: string): string =>
    JSON.stringify([channel, providerId, incidentId]);

  // A scheduled cycle's flush and a shutdown's close can overlap, so writes are
  // serialised and each uses its own temporary file: sharing one temporary name
  // let two concurrent renames race, and the loser failed with ENOENT after the
  // winner had already moved the file into place.
  let writes = 0;
  let dirty = false;
  let tail: Promise<unknown> = Promise.resolve();
  /** Status changes seen since the last flush, appended by the next one. */
  let pending: Transition[] = [];

  async function writeOnce(): Promise<void> {
    if (!dirty) return;
    // Cleared before the snapshot: a mutation landing while this write is in
    // flight marks the store dirty again and is written by the next flush.
    dirty = false;
    // Transitions first: a crash between the two writes then re-reads the old
    // state and records the change again — a duplicate line, where the other
    // order would have lost it.
    const owed = pending;
    pending = [];
    try {
      await options.transitions?.append(owed);
    } catch (error) {
      pending = [...owed, ...pending];
      dirty = true;
      throw error;
    }
    const payload = JSON.stringify(
      {
        version: FORMAT_VERSION,
        providers: Object.fromEntries(providers),
        messageRefs: Object.fromEntries(messageRefs),
      },
      null,
      2,
    );
    writes += 1;
    const temporary = join(dirname(path), `.state.${process.pid}.${writes}.tmp`);
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temporary, `${payload}\n`, "utf8");
      await rename(temporary, path);
    } catch (error) {
      // Nothing reached the file, so the next flush still owes it these changes.
      dirty = true;
      throw error;
    }
  }

  function flush(): Promise<void> {
    const run = tail.then(writeOnce, writeOnce);
    // Keep the chain alive after a failed write while still surfacing the error
    // to the caller that triggered it.
    tail = run.catch(() => undefined);
    return run;
  }

  function markDirty(): void {
    dirty = true;
  }

  function stateOf(providerId: string): ProviderRuntimeState {
    const existing = providers.get(providerId);
    if (existing !== undefined) return existing;
    const created = baseline();
    providers.set(providerId, created);
    return created;
  }

  return {
    async getState(providerId: string): Promise<ProviderRuntimeState> {
      return structuredClone(providers.get(providerId) ?? baseline());
    },

    async saveStatus(status: NormalizedStatus): Promise<void> {
      const state = stateOf(status.provider);
      if (options.transitions !== undefined) pending.push(...transitionsBetween(state.last, status));
      state.last = status;
      markDirty();
    },

    async recordFailure(providerId: string): Promise<number> {
      const state = stateOf(providerId);
      state.failureCount += 1;
      markDirty();
      return state.failureCount;
    },

    async clearFailures(providerId: string): Promise<void> {
      stateOf(providerId).failureCount = 0;
      markDirty();
    },

    async setDegradedNotified(providerId: string, value: boolean): Promise<void> {
      stateOf(providerId).degradedNotified = value;
      markDirty();
    },

    async saveNotifyState(
      providerId: string,
      notifyBaseline: NormalizedStatus | null,
      pending: DampingState | null,
    ): Promise<void> {
      const state = stateOf(providerId);
      state.notifyBaseline = notifyBaseline;
      state.pending = pending;
      markDirty();
    },

    async setSuspicions(providerId: string, suspicions: Suspicion[]): Promise<void> {
      stateOf(providerId).suspicions = suspicions;
      markDirty();
    },

    async setFreshness(providerId: string, freshness: Freshness): Promise<void> {
      stateOf(providerId).freshness = freshness;
      markDirty();
    },

    // Already one write per cycle: nothing reaches the file before `flush`.
    transaction: (work) => work(),

    async getRef(channel: string, providerId: string, incidentId: string): Promise<string | null> {
      return messageRefs.get(refKey(channel, providerId, incidentId)) ?? null;
    },

    async saveRef(channel: string, providerId: string, incidentId: string, ref: string): Promise<void> {
      messageRefs.set(refKey(channel, providerId, incidentId), ref);
      markDirty();
    },

    async forgetRef(channel: string, providerId: string, incidentId: string): Promise<void> {
      if (!messageRefs.delete(refKey(channel, providerId, incidentId))) return;
      markDirty();
    },

    flush,

    async close(): Promise<void> {
      // Nothing is held open; only what the last flush did not write is owed.
      await flush();
    },
  };
}

async function readState(
  path: string,
): Promise<{ providers: Record<string, ProviderRuntimeState>; messageRefs: Record<string, string> }> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { providers: {}, messageRefs: {} };
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `state file ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const result = fileSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      `state file ${path} is not a valid version ${FORMAT_VERSION} store: ${result.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return { providers: result.data.providers, messageRefs: result.data.messageRefs };
}
