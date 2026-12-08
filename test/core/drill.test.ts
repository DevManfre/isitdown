import { test } from "node:test";
import assert from "node:assert/strict";
import { drillEnded, drillReadings, drillStarted } from "../../src/core/drill.ts";
import type { NormalizedStatus } from "../../src/core/types.ts";

const AT = "2026-12-08T10:00:00.000Z";
const LATER = "2026-12-08T10:15:00.000Z";

const real = (overrides: Partial<NormalizedStatus> = {}): NormalizedStatus => ({
  provider: "github",
  overallStatus: "operational",
  activeIncidents: [],
  components: [],
  maintenances: [],
  fetchedAt: "2026-12-08T09:58:00.000Z",
  ...overrides,
});

test("starting a drill announces the outage the diff engine sees, every change marked", () => {
  const changes = drillStarted(drillReadings("github", real(), AT, "Fire drill"));
  const kinds = changes.map((change) => change.kind).sort();
  assert.deepEqual(kinds, ["incident_opened", "status_change"]);
  assert.ok(changes.every((change) => change.drill === true && change.providerId === "github"));
  const opened = changes.find((change) => change.kind === "incident_opened");
  assert.equal(opened?.incident?.name, "Fire drill");
  assert.equal(opened?.currentStatus, "major_outage");
});

test("ending a drill resolves exactly what it opened, back to where it started", () => {
  const readings = drillReadings("github", real({ overallStatus: "degraded" }), AT, "Fire drill");
  const changes = drillEnded(readings, LATER);
  const resolved = changes.find((change) => change.kind === "incident_resolved");
  assert.equal(resolved?.incident?.name, "Fire drill");
  const status = changes.find((change) => change.kind === "status_change");
  assert.equal(status?.previousStatus, "major_outage");
  assert.equal(status?.currentStatus, "degraded");
  assert.ok(changes.every((change) => change.drill === true && change.at === LATER));
});

test("a real incident already open is neither re-announced nor resolved by the drill", () => {
  const existing = { id: "real-1", name: "Webhooks delayed", impact: "minor", status: "identified", updatedAt: AT };
  const readings = drillReadings("github", real({ overallStatus: "degraded", activeIncidents: [existing] }), AT, "Fire drill");
  const all = [...drillStarted(readings), ...drillEnded(readings, LATER)];
  assert.ok(all.every((change) => change.incident === undefined || change.incident.id !== "real-1"));
});

const cases: { name: string; last: NormalizedStatus | null; baseline: string }[] = [
  { name: "a provider never read starts from operational", last: null, baseline: "operational" },
  { name: "an unreadable page starts from operational", last: real({ overallStatus: "unknown" }), baseline: "operational" },
];
for (const { name, last, baseline } of cases) {
  test(`${name}, so the drill still announces something`, () => {
    const readings = drillReadings("github", last, AT, "Fire drill");
    assert.equal(readings.baseline.overallStatus, baseline);
    assert.ok(drillStarted(readings).some((change) => change.kind === "status_change"));
  });
}

test("a running maintenance window cannot swallow the drill", () => {
  const window = {
    id: "m1",
    name: "DB maintenance",
    status: "in_progress",
    startsAt: "2026-12-08T09:00:00.000Z",
    endsAt: "2026-12-08T11:00:00.000Z",
    componentIds: [],
  };
  const changes = drillStarted(drillReadings("github", real({ maintenances: [window] }), AT, "Fire drill"));
  assert.ok(changes.some((change) => change.kind === "incident_opened"));
  assert.ok(changes.every((change) => !change.kind.startsWith("maintenance_")));
});
