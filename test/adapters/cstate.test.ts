import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cStateAdapter, parseCState, parseCStateComponents } from "../../src/adapters/cstate.adapter.ts";
import type { ServiceRef } from "../../src/core/adapter.interface.ts";
import { runAdapterContract } from "./adapter.contract.ts";

const service: ServiceRef = { id: "cstate", name: "cState", baseUrl: "https://status.example.com" };
// `index.json` is recorded from cstate.mnts.lt; `disrupted.json` is the same
// document with two systems disrupted and an unresolved issue in cState's own
// issue shape (title, createdAt, lastMod, permalink, severity).
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/cstate/${name}.json`, import.meta.url), "utf8");

runAdapterContract("cstate", () => ({
  adapter: cStateAdapter,
  service: (baseUrl) => ({ ...service, baseUrl }),
  ok: { "/index.json": fixture("index") },
  degraded: { "/index.json": JSON.stringify({ systems: [{ name: "API" }] }) },
}));

test("the recorded page reads operational with no incident", () => {
  const read = parseCState(fixture("index"), service);
  assert.equal(read.overallStatus, "operational");
  assert.deepEqual(read.activeIncidents, []);
});

test("a disrupted page reads degraded, and an issue listed by two systems is one incident", () => {
  const read = parseCState(fixture("disrupted"), service);
  assert.equal(read.overallStatus, "degraded");
  assert.deepEqual(read.activeIncidents.map((i) => [i.name, i.impact, i.createdAt, i.updatedAt]), [
    ["Elevated API errors", "disrupted", "2026-10-01T09:30:00.000Z", "2026-10-01T09:45:00.000Z"],
  ]);
});

test("down reads a major outage; an unknown word reads the worst", () => {
  const body = (summaryStatus: string) => JSON.stringify({ summaryStatus, systems: [] });
  assert.equal(parseCState(body("down"), service).overallStatus, "major_outage");
  assert.equal(parseCState(body("on-fire"), service).overallStatus, "major_outage");
  assert.equal(parseCState(body("<no value>"), service).overallStatus, "unknown");
});

test("scoping folds the selected systems, named by name", () => {
  const read = parseCState(fixture("disrupted"), { ...service, scopeToComponents: true, components: [{ id: "Website", name: "Website" }] });
  assert.equal(read.overallStatus, "operational");
});

test("the picker lists systems under their category", () => {
  assert.deepEqual(parseCStateComponents(fixture("disrupted"), service).slice(0, 2).map((c) => [c.id, c.group, c.status]), [
    ["Gateway", "North Coast", "degraded"],
    ["Backup Gateway", "North Coast", "operational"],
  ]);
});

test("an issue is a bare string, a permalink-less title, or an object; ones with no identity are dropped", () => {
  const body = JSON.stringify({
    summaryStatus: "ok",
    systems: [
      {
        name: "API",
        unresolvedIssues: [
          "Plain string issue",
          "Plain string issue",
          { title: "Titled only", severity: "<no value>" },
          { permalink: "/issues/9/", createdAt: "2026-10-01 09:30:00", severity: "down" },
          { createdAt: "2026-10-01 09:30:00 +0200", lastMod: "garbage" },
          {},
        ],
      },
    ],
  });
  const read = parseCState(body, service);
  assert.deepEqual(read.activeIncidents.map((i) => [i.id, i.name, i.impact, i.updatedAt, i.createdAt]), [
    ["Plain string issue", "Plain string issue", "", read.fetchedAt, undefined],
    ["Titled only", "Titled only", "", read.fetchedAt, undefined],
    ["/issues/9/", "", "down", "2026-10-01T09:30:00.000Z", "2026-10-01T09:30:00.000Z"],
  ]);
});

test("a date in a timezone is read in that timezone, and an impossible one is not read at all", () => {
  const body = (createdAt: string) => JSON.stringify({ systems: [{ name: "A", unresolvedIssues: [{ title: "t", createdAt }] }] });
  assert.equal(parseCState(body("2026-10-01 09:30:00 +0200 CEST"), service).activeIncidents[0]?.createdAt, "2026-10-01T07:30:00.000Z");
  assert.equal(parseCState(body("2026-13-45 99:99:99"), service).activeIncidents[0]?.createdAt, undefined);
  assert.equal(parseCState(body("yesterday"), service).activeIncidents[0]?.createdAt, undefined);
});

test("a body that is not JSON, or not an index, is refused by name", () => {
  assert.throws(() => parseCState("<html>", service), /cstate fetch cstate: the body is not JSON/);
  assert.throws(() => parseCState(JSON.stringify({ systems: "nope" }), service), /not a cState index\.json/);
});

test("scoping: an unlisted selection reads unknown and drops out of the fold; an empty selection is not scoped", () => {
  const body = JSON.stringify({ summaryStatus: "down", systems: [{ name: "A", status: "disrupted" }, { name: "B", status: "down" }] });
  const pick = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
  const mixed = parseCState(body, { ...service, scopeToComponents: true, components: pick("A", "missing") });
  assert.equal(mixed.overallStatus, "degraded");
  assert.deepEqual(mixed.components.map((c) => c.status), ["degraded", "unknown"]);
  assert.equal(parseCState(body, { ...service, scopeToComponents: true, components: pick("missing") }).overallStatus, "unknown");
  assert.equal(parseCState(body, { ...service, scopeToComponents: true, components: [] }).overallStatus, "major_outage");
  assert.equal(parseCState(body, { ...service, scopeToComponents: false, components: pick("A") }).overallStatus, "major_outage");
  assert.equal(parseCState(body, { ...service, scopeToComponents: true, components: pick("A", "B") }).overallStatus, "major_outage");
  assert.equal(parseCState(body, { ...service, components: pick("B") }).components[0]?.name, "B");
});

test("a system with no category, status or issues lists as ungrouped and unknown", () => {
  assert.deepEqual(parseCStateComponents(JSON.stringify({ systems: [{ name: "Bare" }] }), service), [
    { id: "Bare", name: "Bare", group: null, showcase: false, status: "unknown" },
  ]);
});
