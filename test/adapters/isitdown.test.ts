import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isItDownAdapter, parseIsItDownComponents, parseIsItDownStatus } from "../../src/adapters/isitdown.adapter.ts";
import type { ServiceRef } from "../../src/core/adapter.interface.ts";
import { runAdapterContract } from "./adapter.contract.ts";

const service: ServiceRef = { id: "peer", name: "Home lab", baseUrl: "https://peer.example.com" };
const fixture = readFileSync(new URL("../fixtures/isitdown/status.json", import.meta.url), "utf8");

runAdapterContract("isitdown", () => ({
  adapter: isItDownAdapter,
  service: (baseUrl) => ({ ...service, baseUrl }),
  ok: { "/status": fixture },
  degraded: { "/status": JSON.stringify({ providers: [{ id: "a", overallStatus: "operational" }] }) },
}));

test("the composite is the worst of the peer's enabled providers", () => {
  assert.equal(parseIsItDownStatus(fixture, service).overallStatus, "degraded");
});

test("a disabled peer provider does not count, and its unknown cannot drag the composite", () => {
  const only = JSON.stringify({ providers: [JSON.parse(fixture).providers[1], JSON.parse(fixture).providers[2]] });
  assert.equal(parseIsItDownStatus(only, service).overallStatus, "operational");
});

test("incidents and maintenance carry the provider's name and a unique id", () => {
  const status = parseIsItDownStatus(fixture, service);
  assert.deepEqual(status.activeIncidents.map((i) => [i.id, i.name, i.createdAt]), [
    ["github:inc1", "GitHub: Delayed webhooks", "2026-10-01T10:00:00.000Z"],
  ]);
  assert.deepEqual(status.maintenances.map((m) => [m.id, m.name]), [["cloudflare:m1", "Cloudflare: Edge upgrade"]]);
});

test("options.provider reads one peer provider, and names a missing one", () => {
  const one = parseIsItDownStatus(fixture, { ...service, options: { provider: "cloudflare" } });
  assert.equal(one.overallStatus, "operational");
  assert.throws(() => parseIsItDownStatus(fixture, { ...service, options: { provider: "nope" } }), /no enabled provider "nope"/);
});

test("scoping folds only the selected peer providers; a vanished one reads unknown", () => {
  const status = parseIsItDownStatus(fixture, {
    ...service,
    scopeToComponents: true,
    components: [{ id: "cloudflare", name: "Cloudflare" }, { id: "gone", name: "Gone" }],
  });
  assert.equal(status.overallStatus, "operational");
  assert.deepEqual(status.components.map((c) => [c.id, c.status]), [["cloudflare", "operational"], ["gone", "unknown"]]);
  assert.deepEqual(status.activeIncidents, []);
});

test("the picker lists the enabled peer providers", () => {
  assert.deepEqual(parseIsItDownComponents(fixture, service).map((c) => [c.id, c.status]), [
    ["github", "degraded"],
    ["cloudflare", "operational"],
  ]);
});

test("a body that is not JSON, or not a peer's /status, is refused by name", () => {
  assert.throws(() => parseIsItDownStatus("<html>", service), /isitdown fetch peer: the body is not JSON/);
  assert.throws(() => parseIsItDownStatus("{}", service), /not an IsItDown \/status document \(.+\)/);
  assert.throws(() => parseIsItDownComponents(JSON.stringify({ providers: [{ id: "a", overallStatus: "on-fire" }] }), service), /not an IsItDown/);
});

test("a peer's bare incidents and windows are named after their provider, with defaults for what they leave out", () => {
  const raw = JSON.stringify({
    providers: [
      {
        id: "bare",
        overallStatus: "degraded",
        activeIncidents: [{ id: "i1" }],
        maintenance: { active: [{ id: "m1", startsAt: "2026-11-01T10:00:00Z" }, { id: "m2", name: "Work", status: "in_progress", startsAt: "2026-11-01T10:00:00Z", endsAt: "2026-11-01T12:00:00Z" }] },
      },
      { id: "plain", name: "Plain", overallStatus: "operational" },
    ],
  });
  const read = parseIsItDownStatus(raw, service);
  assert.deepEqual(read.activeIncidents.map((i) => [i.id, i.name, i.impact, i.status, i.updatedAt, i.createdAt]), [
    ["bare:i1", "bare:", "", "", read.fetchedAt, undefined],
  ]);
  assert.deepEqual(read.maintenances.map((m) => [m.id, m.name, m.status, m.endsAt]), [
    ["bare:m1", "bare:", "", null],
    ["bare:m2", "bare: Work", "in_progress", "2026-11-01T12:00:00Z"],
  ]);
  assert.deepEqual(parseIsItDownComponents(raw, service).map((c) => [c.id, c.name]), [["bare", "bare"], ["plain", "Plain"]]);
});

test("scoping with no selection is not scoping, and a selection takes the peer's name for it", () => {
  const raw = JSON.stringify({ providers: [{ id: "a", name: "Alpha", overallStatus: "major_outage" }, { id: "b", overallStatus: "operational" }] });
  assert.equal(parseIsItDownStatus(raw, { ...service, scopeToComponents: true, components: [] }).overallStatus, "major_outage");
  const picked = parseIsItDownStatus(raw, { ...service, scopeToComponents: true, components: [{ id: "b", name: "B" }, { id: "x", name: "Mine" }] });
  assert.equal(picked.overallStatus, "operational");
  assert.deepEqual(picked.components.map((c) => [c.id, c.name, c.status]), [["b", "B", "operational"], ["x", "Mine", "unknown"]]);
  const named = parseIsItDownStatus(raw, { ...service, components: [{ id: "a", name: "Local" }] });
  assert.equal(named.components[0]?.name, "Alpha");
  assert.equal(named.overallStatus, "major_outage", "components alone do not scope the reading");
});
