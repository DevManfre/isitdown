import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG } from "../../src/adapters/catalog.ts";
import { detectImportTool, importMonitors } from "../../src/adapters/import/index.ts";

/** Import edge cases, written as Gatus YAML because it says every cadence and target in a line. */

const endpoint = (lines: string[]): string => `endpoints:\n  - name: probe\n${lines.map((line) => `    ${line}`).join("\n")}\n`;
const imported = (yaml: string) => importMonitors(yaml, CATALOG, "gatus");
const only = (yaml: string) => {
  const result = imported(yaml);
  assert.equal(result.services.length, 1, JSON.stringify(result.skipped));
  return result.services[0]!;
};

test("a cadence is kept in the unit a probe takes, and what had to give is said", () => {
  const cadence = (interval: string) => {
    const { service, notes } = only(endpoint(["url: https://example.com/health", `interval: ${interval}`]));
    return { minutes: service.intervalMinutes, seconds: service.intervalSeconds, notes };
  };
  assert.deepEqual(cadence("5m"), { minutes: 5, seconds: undefined, notes: [] });
  assert.deepEqual(cadence("90s"), { minutes: undefined, seconds: 90, notes: [] });
  const fast = cadence("1s");
  assert.equal(fast.notes[0]?.code, "cadence-raised");
  assert.equal(fast.seconds, 10);
  assert.match(fast.notes[0]?.detail ?? "", /^1s → 10s$/);
  const slow = cadence("48h");
  assert.deepEqual([slow.minutes, slow.notes[0]?.code, slow.notes[0]?.detail], [1440, "cadence-lowered", "2880m → 1440m"]);
  assert.equal(cadence("2h").minutes, 120);
});

test("a heartbeat's period is clamped into its range and written in the largest exact unit", () => {
  const heartbeat = (interval: string) =>
    only(`external-endpoints:\n  - name: job\n    heartbeat:\n      interval: ${interval}\n`);
  const day = heartbeat("24h");
  assert.deepEqual([day.kind, day.service.options], ["heartbeat", { every: "1d" }]);
  assert.equal(heartbeat("90m").service.options?.["every"], "90m");
  assert.equal(heartbeat("1h30m1s").service.options?.["every"], "5401s");
  const fast = heartbeat("10s");
  assert.equal(fast.service.options?.["every"], "1m");
  assert.deepEqual(fast.notes, [{ code: "cadence-raised", detail: "10s → 1m" }]);
  const slow = heartbeat("1000h");
  assert.equal(slow.service.options?.["every"], "35d");
  assert.deepEqual(slow.notes, [{ code: "cadence-lowered", detail: "1000h → 35d" }]);
});

test("a DNS record type the probe cannot ask is skipped, and a plain A record keeps its options short", () => {
  const dns = (type: string) =>
    imported(`endpoints:\n  - name: resolver\n    url: 1.1.1.1\n    dns:\n      query-name: example.com\n      query-type: ${type}\n`);
  assert.deepEqual(dns("SRV").skipped.map((s) => [s.reason, s.detail]), [["unsupported-type", "dns SRV"]]);
  const mx = dns("mx").services[0]!;
  assert.equal(mx.service.options?.["recordType"], "MX");
  assert.equal(mx.service.options?.["resolver"], "1.1.1.1");
  const a = dns("a").services[0]!;
  assert.equal(a.service.options?.["recordType"], undefined);
});

test("a tcp monitor on an IPv6 address is bracketed, and one named twice gets a numbered id", () => {
  const v6 = only(endpoint(["url: tcp://[::1]:5432"]));
  assert.equal(v6.service.baseUrl, "http://[::1]");
  assert.equal(v6.service.options?.["port"], "5432");
  const twice = imported("endpoints:\n  - name: Same Name\n    url: https://a.example.com\n  - name: Same Name\n    url: https://b.example.com\n");
  assert.deepEqual(twice.services.map((s) => s.service.id), ["same-name", "same-name-2"]);
});

test("an HTTP probe imports only the options that differ from the defaults", () => {
  const plain = only(endpoint(["url: https://example.com", "conditions:", "  - '[STATUS] >= 200'", "  - '[STATUS] < 300'"]));
  assert.equal(plain.service.options, undefined);
  const strict = only(endpoint(["url: https://example.com", "conditions:", "  - '[STATUS] == 204'", "  - '[BODY] != pat(*oops*)'"]));
  assert.deepEqual(strict.service.options, { expectStatus: "204", absentBody: "oops" });
});

test("a status page the catalog knows is that provider, once; a second mention is a duplicate; a hostless URL is just a probe", () => {
  const entry = CATALOG.find((candidate) => /githubstatus\.com/.test(candidate.baseUrl));
  assert.ok(entry, "the catalog lists GitHub's status page");
  const page = `endpoints:\n  - name: gh\n    url: ${entry.baseUrl}\n  - name: gh again\n    url: ${entry.baseUrl}/api/v2/summary.json\n`;
  const result = imported(page);
  assert.deepEqual(result.services.map((s) => [s.kind, s.service.id]), [["page", entry.id]]);
  assert.deepEqual(result.skipped.map((s) => [s.reason, s.detail]), [["duplicate", entry.id]]);
  assert.equal(imported(endpoint(["url: not a url at all"])).services.length + imported(endpoint(["url: not a url at all"])).skipped.length, 1);
});

test("detection: a JSON list is told by its monitor_type, a YAML map by its keys, anything else is nothing", () => {
  assert.equal(detectImportTool('[{"monitor_type":"http"}]'), "statusgator");
  assert.equal(detectImportTool('[{"name":"x"}]'), null);
  assert.equal(detectImportTool('[1,2]'), null);
  assert.equal(detectImportTool("external-endpoints: []"), "gatus");
  assert.equal(detectImportTool("key: [unclosed"), null);
  assert.equal(detectImportTool("- just\n- a list\n"), null);
  assert.equal(detectImportTool('{"data": []}'), "statusgator");
});

test("a file that parses but breaks its tool's schema says which field; an empty one proposes nothing", () => {
  assert.throws(() => importMonitors("endpoints:\n  - nameless: true\n", CATALOG, "gatus"), /cannot read this as a gatus export: endpoints\.0\.name/);
  assert.deepEqual(importMonitors("", CATALOG, "gatus").services, []);
});
