import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  defaultFile,
  parseHistoryArgs,
  parseReportArgs,
  parseSince,
  runHistory,
  runReport,
  type HistoryDeps,
} from "../../src/cli/history/run.ts";
import { renderMonthlyReport, summariseMonth } from "../../src/cli/history/report.ts";
import type { Transition } from "../../src/light/transitions.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/light-history/transitions.jsonl", import.meta.url));
const EXPECTED = new URL("../fixtures/light-history/report-2026-10.md", import.meta.url);
const NOW = new Date("2026-12-12T10:00:00.000Z");

function capture(): HistoryDeps & { stdout: string; stderr: string } {
  const sink = {
    stdout: "",
    stderr: "",
    out: (text: string) => void (sink.stdout += text),
    err: (text: string) => void (sink.stderr += text),
    now: () => NOW,
  };
  return sink;
}

test("report: the October fixture renders exactly the agreed Markdown", async () => {
  const deps = capture();
  const code = await runReport({ file: FIXTURE, providers: [], month: "2026-10" }, deps);
  assert.equal(code, 0);
  assert.equal(deps.stdout, await readFile(EXPECTED, "utf8"));
  // The cut-short last line is said, on stderr, never in the document.
  assert.match(deps.stderr, /skipped 1 unreadable line/);
});

test("report: uptime holds a status until the next change, and a month still running is partial", () => {
  const events: Transition[] = [
    { v: 1, at: "2026-12-01T00:00:00.000Z", provider: "p", from: null, to: "operational", incidents: [] },
    { v: 1, at: "2026-12-02T00:00:00.000Z", provider: "p", from: "operational", to: "unknown", incidents: [] },
    { v: 1, at: "2026-12-03T00:00:00.000Z", provider: "p", from: "unknown", to: "operational", incidents: [] },
  ];
  const summary = summariseMonth(events, "2026-12", new Date("2026-12-05T00:00:00.000Z"));
  assert.equal(summary.partial, true);
  assert.equal(summary.to, "2026-12-04");
  // Four days observed, one of them unknown — which is not up, as in the UI edition.
  assert.equal(summary.providers[0]?.uptime, 0.75);
  assert.equal(summary.providers[0]?.notOperationalMinutes, 1440);
  assert.equal(summary.providers[0]?.changes, 2);

  // A month before any reading has nothing to say.
  assert.deepEqual(summariseMonth(events, "2026-11", NOW).providers, []);
});

test("history: one line per change, filtered by provider and --since", async () => {
  const deps = capture();
  await runHistory({ file: FIXTURE, providers: ["cloudflare"], since: "2026-10-01T00:00:00.000Z", json: false }, deps);
  assert.deepEqual(deps.stdout.trimEnd().split("\n"), [
    "2026-10-11 00:00 UTC  cloudflare  Operational → Degraded — Elevated DNS errors",
    "2026-10-11 01:30 UTC  cloudflare  Degraded → Operational",
  ]);

  const json = capture();
  await runHistory({ file: FIXTURE, providers: ["anthropic"], since: null, json: true }, json);
  assert.deepEqual(
    (JSON.parse(json.stdout) as Transition[]).map((entry) => entry.at),
    ["2026-10-16T00:00:00.000Z"],
  );
});

test("history: a missing log is no history, said plainly", async () => {
  const deps = capture();
  assert.equal(await runHistory({ file: "/nonexistent/transitions.jsonl", providers: [], since: null, json: false }, deps), 0);
  assert.match(deps.stdout, /no status change recorded/);
});

test("arguments: --since, --month, the default file", () => {
  assert.equal(parseSince("30d", NOW), "2026-11-12T10:00:00.000Z");
  assert.equal(parseSince("12h", NOW), "2026-12-11T22:00:00.000Z");
  assert.equal(parseSince("2026-10-01", NOW), "2026-10-01T00:00:00.000Z");
  assert.throws(() => parseSince("soon", NOW));

  assert.equal(parseReportArgs([], {}, NOW).month, "2026-12");
  assert.throws(() => parseReportArgs(["--month", "2026-13"], {}, NOW));
  assert.deepEqual(parseHistoryArgs(["--provider", "a,b", "--provider", "c", "--json"], {}, NOW).providers, ["a", "b", "c"]);
  assert.throws(() => parseHistoryArgs(["--nope"], {}, NOW));

  assert.equal(defaultFile({}), "data/transitions.jsonl");
  assert.equal(defaultFile({ DATA_PATH: "/app/data/state.json" }), "/app/data/transitions.jsonl");
});

test("a backslash in an incident name cannot unescape the pipe after it and split the row", () => {
  const transitions: Transition[] = [
    { v: 1, at: "2026-10-03T14:00:00.000Z", provider: "github", from: "operational", to: "major_outage", incidents: [{ id: "inc-1", name: "path C:\\| degraded" }] },
    { v: 1, at: "2026-10-03T20:00:00.000Z", provider: "github", from: "major_outage", to: "operational", incidents: [] },
  ] as Transition[];
  const row = renderMonthlyReport(transitions, "2026-10", new Date("2026-11-01T00:00:00Z"))
    .split("\n")
    .find((line) => line.includes("path C:"));
  assert.ok(row !== undefined);
  // Three cells: an unescaped pipe is a cell border, an escaped one (\|) is not.
  assert.equal(row.split(/(?<!\\)(?:\\\\)*\|/).length - 2, 3, row);
});
