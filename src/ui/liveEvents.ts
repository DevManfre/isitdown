/**
 * The dashboard's push channel, one hub and no transport of its own.
 *
 * The dashboard used to learn about a finished cycle by asking every 30
 * seconds, which made a manual poll feel late, kept an idle tab talking, and
 * left the countdown guessing at a deadline it could only re-read on the next
 * round. The scheduler already knows the moment a cycle ends; this is the
 * seam that lets it say so.
 *
 * Deliberately not a WebSocket: nothing the dashboard sends needs a socket —
 * every write it makes is already an HTTP request — and server-sent events
 * ride plain HTTP with reconnection handled by the browser, so this costs no
 * new dependency in a project whose whole pitch is having four.
 */

export interface LiveEvent {
  /**
   * `hello` on connect, `cycle` when one finishes, `schedule` when the
   * scheduler arms its next deadline (roadmap 8.7).
   */
  type: "hello" | "cycle" | "schedule";
  data: Record<string, unknown>;
}

/** A published event as listeners receive it: numbered, so a gap shows. */
export interface NumberedEvent extends LiveEvent {
  seq: number;
}

export interface LiveEvents {
  /** Returns the unsubscribe; a stream that has gone away must not be written to. */
  subscribe(listener: (event: NumberedEvent) => void): () => void;
  publish(event: LiveEvent): void;
  /** Open streams. Read by tests, and by the cycle deciding whether a diff is worth building. */
  subscriberCount(): number;
  /**
   * Where the stream stands (roadmap 8.7): this process's id and the last
   * event number. A client that saw a different id, or a number it skipped,
   * missed something and re-reads in full — the patches only make sense
   * applied in order, every one of them.
   */
  position(): { stream: string; seq: number };
}

export function createLiveEvents(): LiveEvents {
  const listeners = new Set<(event: NumberedEvent) => void>();
  // A restart starts counting again, so the boot instant tells two runs apart.
  const stream = new Date().toISOString();
  let seq = 0;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(event) {
      seq += 1;
      const numbered = { ...event, seq };
      // A copy, because a listener unsubscribes on delivery — its stream has
      // just died — which would otherwise mutate the set being walked.
      for (const listener of [...listeners]) listener(numbered);
    },
    subscriberCount: () => listeners.size,
    position: () => ({ stream, seq }),
  };
}
