import { diff } from "./diffEngine.ts";
import type { NormalizedStatus, StatusChange } from "./types.ts";

/**
 * Fire drills — roadmap 15.10: a pretend outage sent down the real path, so the
 * operator finds out whether the person who has to be woken is woken, without
 * waiting for a real incident to find out.
 *
 * Pure, like the diff engine it feeds: the edition that offers the button keeps
 * the drill, sends what these return through its dispatcher, and never writes
 * the pretend reading where the history, uptime or the poller's baseline would
 * read it.
 */

/** The pair a drill is diffed across: where it starts from, and the pretend outage. */
export interface DrillReadings {
  baseline: NormalizedStatus;
  reading: NormalizedStatus;
}

/**
 * The real reading a drill starts from, and the outage it pretends.
 *
 * Maintenance windows are left out of both: a running one swallows every
 * change, which is right for a real outage and makes a drill on that provider
 * silently send nothing. A provider never read yet starts from operational,
 * which is what the drill is pretending it fell from.
 */
export function drillReadings(
  providerId: string,
  last: NormalizedStatus | null,
  at: string,
  incidentName: string,
): DrillReadings {
  const baseline: NormalizedStatus = {
    provider: providerId,
    overallStatus: last === null || last.overallStatus === "unknown" ? "operational" : last.overallStatus,
    activeIncidents: last?.activeIncidents ?? [],
    components: last?.components ?? [],
    maintenances: [],
    fetchedAt: at,
  };
  const reading: NormalizedStatus = {
    ...baseline,
    overallStatus: "major_outage",
    activeIncidents: [
      ...baseline.activeIncidents,
      { id: `drill-${at}`, name: incidentName, impact: "critical", status: "investigating", updatedAt: at },
    ],
  };
  return { baseline, reading };
}

/** What starting the drill announces: the diff engine's own changes, marked. */
export function drillStarted(readings: DrillReadings): StatusChange[] {
  return marked(diff(readings.baseline, readings.reading));
}

/**
 * What ending it announces: the way back to the reading it started from, at
 * the moment it ends. Back to the start rather than to whatever the provider
 * reads now, so the all-clear closes exactly what the drill opened and says
 * nothing about a real change in between — that one has its own messages.
 */
export function drillEnded(readings: DrillReadings, at: string): StatusChange[] {
  return marked(
    diff({ ...readings.reading, fetchedAt: at }, { ...readings.baseline, fetchedAt: at }),
  );
}

function marked(changes: StatusChange[]): StatusChange[] {
  return changes.map((change) => ({ ...change, drill: true }));
}
