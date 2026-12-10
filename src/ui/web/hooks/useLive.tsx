import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { applyStatusPatch, readStatusPatch } from "@/lib/statusPatch.ts";
import type { StatusResponse } from "@/lib/types.ts";

/**
 * What a cycle event carries: which providers moved, for the views keyed on
 * history, and — roadmap 8.7 — the `/status` rows themselves, so the fleet
 * view is patched rather than re-read. `seq` numbers every event; a gap means
 * one was missed and the patches no longer add up.
 */
interface CycleEvent {
  changedProviders?: string[];
  status?: unknown;
  serverNow?: string;
  seq?: number;
}

/** The next deadline, pushed the moment the scheduler arms it (roadmap 8.7). */
interface ScheduleEvent {
  nextPollAt?: string | null;
  serverNow?: string;
  seq?: number;
}

const parse = <T,>(event: Event): T | null => {
  try {
    return JSON.parse((event as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
};

/**
 * Patches `["status"]` in place, or re-reads it when that cannot be trusted:
 * no copy yet, a patch that does not fit it, or a read already in flight —
 * that read started before this cycle and would land on top of the patch with
 * the fleet as it was.
 */
function patchStatus(
  client: QueryClient,
  patch: (old: StatusResponse) => StatusResponse | null,
): void {
  const old = client.getQueryData<StatusResponse>(["status"]);
  const next = old === undefined || client.isFetching({ queryKey: ["status"] }) > 0 ? null : patch(old);
  if (next === null) void client.invalidateQueries({ queryKey: ["status"] });
  else client.setQueryData(["status"], next);
}

/**
 * The query keys a finished cycle can have moved. `["config"]` is absent on
 * purpose: a cycle never changes the configuration, and invalidating it would
 * refetch under an operator's open form — which is exactly what `useBusy`
 * exists to prevent.
 */
const CYCLE_KEYS = [["incidents"], ["incident"], ["notifications"], ["delivery-log"], ["maintenances"]];

/** Re-read only when something actually moved: uptime bars are 90 days of rows. */
const CHANGE_KEYS = [["history"], ["map"]];

/** How long the stream stays down before the page admits its data may be old. */
export const LOST_AFTER_MS = 15_000;

const LiveContext = createContext<boolean>(false);
const LostContext = createContext<boolean>(false);

/**
 * Server-sent events instead of a 30-second question (roadmap 4.2).
 *
 * The scheduler knows the instant a cycle ends; before this, the dashboard
 * found out up to 30 seconds later, which is why a manual poll felt late and
 * why the countdown sat at "0s" between a deadline passing and the next read.
 * Now the server says so and the client re-reads what the event names.
 *
 * `live` says whether the stream is connected, and it is what makes every
 * query drop to a slow fallback interval instead of the idle rhythm. When the
 * stream drops, `EventSource` reconnects on its own and the flag flips back —
 * the dashboard degrades to polling in the meantime rather than going quiet.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [live, setLive] = useState(false);
  const [lost, setLost] = useState(false);
  const wasLost = useRef(false);
  /** Which server run, and the last event number, this tab has seen (roadmap 8.7). */
  const position = useRef<{ stream: string; seq: number } | undefined>(undefined);

  useEffect(() => {
    // No EventSource means a test environment or a browser old enough that
    // polling is the only option; either way the fallback already works.
    if (typeof EventSource === "undefined") return;

    const source = new EventSource("/events");

    let lostTimer: ReturnType<typeof setTimeout> | undefined;
    // Any frame from the server proves the stream is back. If it had been down
    // long enough to be called lost, EventSource resuming is not enough: cycles
    // ran in the gap and their events are gone, so re-read everything rather
    // than trust what the tab has been holding. Config stays out, for the same
    // reason as CYCLE_KEYS.
    const alive = (): void => {
      clearTimeout(lostTimer);
      lostTimer = undefined;
      setLive(true);
      if (!wasLost.current) return;
      wasLost.current = false;
      setLost(false);
      void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "config" });
    };
    const invalidate = (keys: string[][]): void => {
      for (const key of keys) void client.invalidateQueries({ queryKey: key });
    };

    const resyncAll = (): void => {
      void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "config" });
    };
    // Whether an event follows the last one seen, recorded either way. An
    // event with no number comes from a server before roadmap 8.7, and is
    // never in order: the caller falls back to re-reading.
    const follows = (seq: number | undefined): boolean => {
      const at = position.current;
      if (at === undefined || seq === undefined) return false;
      const next = seq === at.seq + 1;
      at.seq = seq;
      return next;
    };

    source.addEventListener("open", alive);
    // The greeting proves the stream is delivering, not merely open, and it
    // carries the deadline a tab that connected between cycles needs. It also
    // says where the stream stands: a tab coming back to a different run, or
    // to a number it did not reach, missed patches and re-reads in full.
    source.addEventListener("hello", (event) => {
      alive();
      const hello = parse<{ stream?: string; seq?: number }>(event);
      if (typeof hello?.stream !== "string" || typeof hello.seq !== "number") return;
      const at = position.current;
      if (at !== undefined && (at.stream !== hello.stream || at.seq !== hello.seq)) resyncAll();
      position.current = { stream: hello.stream, seq: hello.seq };
    });

    source.addEventListener("cycle", (event) => {
      alive();
      const payload = parse<CycleEvent>(event);
      const moved = (payload?.changedProviders ?? []).length > 0;
      if (payload?.seq !== undefined && !follows(payload.seq)) {
        // A number skipped: the patches no longer add up to what the server
        // holds, so everything is read again.
        resyncAll();
        return;
      }
      invalidate(CYCLE_KEYS);
      if (moved) invalidate(CHANGE_KEYS);
      if (payload === null || payload.seq === undefined) {
        // Unreadable, or from a server before roadmap 8.7: still evidence a
        // cycle ran, so `/status` is re-read rather than patched.
        invalidate([["status"]]);
        return;
      }
      const patch = readStatusPatch(payload.status);
      patchStatus(client, (old) => (patch === null ? null : applyStatusPatch(old, patch, payload.serverNow)));
    });

    source.addEventListener("schedule", (event) => {
      alive();
      const payload = parse<ScheduleEvent>(event);
      if (payload === null || !follows(payload.seq)) {
        resyncAll();
        return;
      }
      const nextPollAt = payload.nextPollAt;
      patchStatus(client, (old) =>
        nextPollAt === undefined
          ? null
          : { ...old, nextPollAt, ...(payload.serverNow === undefined ? {} : { serverNow: payload.serverNow }) },
      );
    });

    source.addEventListener("error", () => {
      // EventSource reconnects by itself; the flag going false is what puts
      // the queries back on the faster idle rhythm until it does.
      setLive(false);
      lostTimer ??= setTimeout(() => {
        wasLost.current = true;
        setLost(true);
      }, LOST_AFTER_MS);
    });

    return () => {
      clearTimeout(lostTimer);
      source.close();
      setLive(false);
    };
  }, [client]);

  return (
    <LiveContext.Provider value={live}>
      <LostContext.Provider value={lost}>{children}</LostContext.Provider>
    </LiveContext.Provider>
  );
}

/** Whether the dashboard is being pushed to. False in any tree without a provider. */
export const useLive = () => useContext(LiveContext);

/** Whether the stream has been down long enough that what is on screen may be stale (roadmap 4.9). */
export const useStreamLost = () => useContext(LostContext);
