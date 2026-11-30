import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDigest } from "../../src/notifiers/formatting.ts";
import type { NotificationPayload, StatusChange } from "../../src/core/types.ts";

const service = { id: "github", name: "GitHub", statusUrl: "https://www.githubstatus.com" };
const incident = { id: "i1", name: "API requests failing", impact: "major", status: "investigating", updatedAt: "2026-08-19T14:32:07.000Z" };
const window = { id: "m1", name: "Database work", status: "in_progress", startsAt: "2026-08-19T14:00:00.000Z", endsAt: null, componentIds: [] };

const item = (change: Partial<StatusChange> & Pick<StatusChange, "kind">): NotificationPayload => ({
  change: { providerId: "github", currentStatus: "degraded", ...change },
  service,
  locale: "en",
});

const lineOf = (payload: NotificationPayload, locale = "en"): string => {
  const [, , line] = renderDigest([{ ...payload, locale }], 5).split("\n");
  assert.ok(line !== undefined);
  return line;
};

test("an empty window renders nothing at all", () => {
  assert.equal(renderDigest([], 5), "");
});

test("the digest is a count heading, a blank line, then one emoji-led line per change", () => {
  const text = renderDigest([item({ kind: "incident_opened", incident }), item({ kind: "incident_resolved", incident })], 10);
  const lines = text.split("\n");
  assert.match(lines[0] ?? "", /2 change\(s\) in the last 10 minute\(s\)/);
  assert.equal(lines[1], "");
  assert.equal(lines.length, 4);
  assert.match(lines[2] ?? "", /GitHub: incident opened — API requests failing/);
  assert.match(lines[3] ?? "", /GitHub: incident resolved — API requests failing/);
});

test("a digest line names what changed, for every kind, when the change carries its detail", () => {
  assert.match(lineOf(item({ kind: "status_change", previousStatus: "operational" })), /from Operational to Degraded/);
  assert.match(lineOf(item({ kind: "component_status_change", component: { id: "c", name: "Actions" } })), /Actions is now Degraded/);
  assert.match(lineOf(item({ kind: "incident_updated", incident })), /incident updated — API requests failing \(.+\)/);
  assert.match(lineOf(item({ kind: "maintenance_started", maintenance: window })), /maintenance started — Database work/);
  assert.match(lineOf(item({ kind: "maintenance_ended", maintenance: window })), /maintenance over — Database work/);
  assert.match(lineOf(item({ kind: "maintenance_upcoming", maintenance: window, startsInMinutes: 90 })), /Database work/);
  assert.match(lineOf(item({ kind: "monitoring_degraded", failureCount: 4 })), /4 consecutive fetches failed/);
  assert.match(lineOf(item({ kind: "channel_failing", channel: { id: "ops-telegram", failures: 3 } } as never)), /channel ops-telegram failing — 3 message/);
  assert.match(lineOf(item({ kind: "delivery_test", channel: { id: "ops-telegram" } } as never)), /routine delivery test of ops-telegram/);
});

test("figures in a digest line are formatted to two decimals, and a slow page in readable durations", () => {
  const sla = { month: "2026-11", target: 99.9, uptime: 99.5, projectedUptime: 99.123, budgetMinutes: 43.2, spentMinutes: 30.4 };
  assert.match(lineOf(item({ kind: "sla_burn", sla } as never)), /lands at 99\.12% against 99\.90%/);
  assert.match(lineOf(item({ kind: "silent_outage", crossCheck: { probeId: "my-probe" } })), /probe my-probe reads Degraded/);
  const slow = lineOf(item({ kind: "slow_status_page", latency: { latencyMs: 4200, medianMs: 800 } } as never));
  assert.doesNotMatch(slow, /\b0 ms/);
  assert.match(slow, /4\.2|4200/);
});

test("a shared failure line lists its members, and its cause only when declared", () => {
  const correlated = { providerIds: ["github", "npm"], windowMinutes: 5 };
  assert.match(lineOf(item({ kind: "correlated_outage", correlated })), /2 providers went bad together/);
  assert.doesNotMatch(lineOf(item({ kind: "correlated_outage", correlated })), /aws/);
  const withCause = lineOf(item({ kind: "correlated_outage", correlated: { ...correlated, cause: "aws" } }));
  assert.match(withCause, /aws/);
  assert.match(lineOf(item({ kind: "correlated_resolved", correlated: { ...correlated, durationMinutes: 12 } })), /shared failure over — 2 providers, 12 min/);
});

test("a periodic report line carries the fleet uptime when there is one and a dash when there is not", () => {
  const measured = { frequency: "weekly", fleetUptime: 99.456, worst: [], sla: [] };
  assert.match(lineOf(item({ kind: "periodic_report", report: measured } as never)), /fleet uptime 99\.46%/);
  assert.match(lineOf(item({ kind: "periodic_report", report: { ...measured, fleetUptime: undefined } } as never)), /fleet uptime —%/);
});

test("bare changes with none of their detail still render a line, never a crash or the word undefined", () => {
  const kinds = [
    "status_change", "component_status_change", "incident_opened", "incident_updated", "incident_resolved",
    "maintenance_started", "maintenance_ended", "maintenance_upcoming", "monitoring_degraded", "silent_outage",
    "correlated_outage", "correlated_resolved", "sla_burn", "slow_status_page", "channel_failing", "periodic_report", "delivery_test",
  ] as const;
  const text = renderDigest(kinds.map((kind) => item({ kind })), 5);
  assert.equal(text.split("\n").length, kinds.length + 2);
  assert.doesNotMatch(text, /undefined|NaN|\{\w+\}/);
  assert.match(renderDigest(kinds.map((kind) => item({ kind })), 5).split("\n")[0] ?? "", /17 change/);
});

test("digest lines follow the locale", () => {
  assert.notEqual(lineOf(item({ kind: "incident_opened", incident }), "it"), lineOf(item({ kind: "incident_opened", incident }), "en"));
});
