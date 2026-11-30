import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { endpointOf, parseStatusIoComponents, parseStatusIoStatus, statusIoAdapter } from "../../src/adapters/statusio.adapter.ts";
import type { ServiceRef } from "../../src/core/adapter.interface.ts";
import { runAdapterContract } from "./adapter.contract.ts";

const service: ServiceRef = { id: "statusio", name: "Example", baseUrl: "https://api.status.io", options: { pageId: "abc123" } };
const fixture = readFileSync(new URL("../fixtures/statusio/status.json", import.meta.url), "utf8");
const body = (code: number): string => JSON.stringify({ result: { status_overall: { status_code: code }, status: [] } });

runAdapterContract("statusio", () => ({
  adapter: statusIoAdapter,
  service: (baseUrl) => ({ ...service, baseUrl }),
  ok: { "/1.0/status/abc123": fixture },
  degraded: { "/1.0/status/abc123": JSON.stringify({ result: { status_overall: {} } }) },
}));

test("status codes map onto the normalized vocabulary", () => {
  const read = (code: number) => parseStatusIoStatus(body(code), service).overallStatus;
  assert.equal(read(100), "operational");
  assert.equal(read(200), "unknown");
  assert.equal(read(300), "degraded");
  assert.equal(read(400), "partial_outage");
  assert.equal(read(500), "major_outage");
  assert.equal(read(600), "partial_outage");
  assert.equal(read(999), "major_outage");
});

test("the recorded document reads a major outage with its incident and upcoming maintenance", () => {
  const status = parseStatusIoStatus(fixture, service);
  assert.equal(status.overallStatus, "major_outage");
  assert.deepEqual(status.activeIncidents.map((i) => [i.id, i.name, i.createdAt, i.updatedAt]), [
    ["i1", "API errors", "2026-10-01T09:30:00.000Z", "2026-10-01T09:45:00.000Z"],
  ]);
  assert.deepEqual(status.maintenances.map((m) => [m.id, m.startsAt]), [["m1", "2026-10-05T01:00:00.000Z"]]);
});

test("scoping folds the selected components instead of the page-wide code", () => {
  const status = parseStatusIoStatus(fixture, { ...service, scopeToComponents: true, components: [{ id: "c1", name: "Web" }] });
  assert.equal(status.overallStatus, "operational");
});

test("the picker lists the page's components", () => {
  assert.deepEqual(parseStatusIoComponents(fixture, service).map((c) => [c.id, c.status]), [["c1", "operational"], ["c2", "major_outage"]]);
});

test("the endpoint is the base url itself, or the host plus options.pageId", () => {
  assert.equal(endpointOf(service), "https://api.status.io/1.0/status/abc123");
  assert.equal(endpointOf({ ...service, baseUrl: "https://api.status.io/1.0/status/xyz/", options: {} }), "https://api.status.io/1.0/status/xyz");
});

test("a document that is not JSON, or not Status.io's, is refused by name", () => {
  assert.throws(() => parseStatusIoStatus("<html>", service), /statusio fetch statusio: the body is not JSON/);
  assert.throws(() => parseStatusIoStatus("{}", service), /not a Status\.io status document \(.+\)/);
  assert.throws(() => parseStatusIoComponents(JSON.stringify({ result: { status_overall: { status_code: "x" } } }), service), /not a Status\.io status document/);
});

test("incidents: unidentified ones are dropped, the last message dates the update, opening is the fallback, then now", () => {
  const raw = JSON.stringify({
    result: {
      status_overall: { status_code: 100 },
      incidents: [
        { name: "no id" },
        { _id: "a", name: "A", datetime_open: "2026-11-01T10:00:00Z", messages: [{ datetime: "2026-11-01T10:05:00Z" }, { datetime: "2026-11-01T11:00:00Z" }] },
        { _id: "b", datetime_open: "2026-11-02T10:00:00Z", messages: [{ datetime: "nope" }] },
        { _id: "c", datetime_open: "nope" },
      ],
    },
  });
  const read = parseStatusIoStatus(raw, service);
  assert.deepEqual(read.activeIncidents.map((i) => [i.id, i.name, i.updatedAt, i.createdAt]), [
    ["a", "A", "2026-11-01T11:00:00.000Z", "2026-11-01T10:00:00.000Z"],
    ["b", "", "2026-11-02T10:00:00.000Z", "2026-11-02T10:00:00.000Z"],
    ["c", "", read.fetchedAt, undefined],
  ]);
});

test("maintenance: active and upcoming windows are kept, ones with no id or no readable start are not", () => {
  const raw = JSON.stringify({
    result: {
      status_overall: { status_code: 100 },
      maintenance: {
        active: [{ _id: "m1", name: "Now", datetime_planned_start: "2026-11-01T10:00:00Z", datetime_planned_end: "2026-11-01T12:00:00Z" }, { name: "no id", datetime_planned_start: "2026-11-01T10:00:00Z" }],
        upcoming: [{ _id: "m2", datetime_planned_start: "2026-11-09T10:00:00Z" }, { _id: "m3", datetime_planned_start: "never" }, { _id: "m4" }],
      },
    },
  });
  assert.deepEqual(parseStatusIoStatus(raw, service).maintenances.map((m) => [m.id, m.name, m.endsAt]), [
    ["m1", "Now", "2026-11-01T12:00:00.000Z"],
    ["m2", "", null],
  ]);
});

test("components: unidentified ones are skipped, unnamed ones take their id, a selection the page lost reads unknown", () => {
  const raw = JSON.stringify({
    result: {
      status_overall: { status_code: 500 },
      status: [{ name: "no id", status_code: 100 }, { id: "c1", status_code: 300 }, { id: "c2", name: "Two" }],
    },
  });
  assert.deepEqual(parseStatusIoComponents(raw, service).map((c) => [c.id, c.name, c.status]), [["c1", "c1", "degraded"], ["c2", "Two", "unknown"]]);
  const scoped = parseStatusIoStatus(raw, { ...service, scopeToComponents: true, components: [{ id: "c1", name: "Mine" }, { id: "gone", name: "Gone" }] });
  assert.equal(scoped.overallStatus, "degraded");
  assert.deepEqual(scoped.components.map((c) => [c.id, c.name, c.status]), [["c1", "c1", "degraded"], ["gone", "Gone", "unknown"]]);
  assert.equal(parseStatusIoStatus(raw, { ...service, scopeToComponents: true, components: [] }).overallStatus, "major_outage");
  assert.equal(parseStatusIoStatus(raw, { ...service, scopeToComponents: true, components: [{ id: "gone", name: "G" }] }).overallStatus, "unknown");
});

test("a status code the page leaves out reads unknown", () => {
  assert.equal(parseStatusIoStatus(JSON.stringify({ result: { status_overall: {} } }), service).overallStatus, "unknown");
});
