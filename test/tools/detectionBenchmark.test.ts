import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTracker, renderTable, replaceBlock, summarise } from "../../tools/detection-benchmark.mjs";

const github = { id: "github", adapter: "statuspage" };
const at = (time: string) => new Date(`2026-12-01T${time}:00.000Z`);
const incident = (id: string, time?: string) => ({
  id,
  ...(time === undefined ? {} : { createdAt: at(time).toISOString() }),
});

const cases: {
  name: string;
  reads: { at: string; incidents: ReturnType<typeof incident>[] }[];
  measured: string[];
  unstamped?: number;
}[] = [
  {
    name: "an incident published between two reads is measured once",
    reads: [
      { at: "10:00", incidents: [] },
      { at: "10:03", incidents: [incident("a", "10:01")] },
      { at: "10:06", incidents: [incident("a", "10:01")] },
    ],
    measured: ["a"],
  },
  {
    name: "an incident already open on the first read is not",
    reads: [
      { at: "10:00", incidents: [incident("a", "09:59")] },
      { at: "10:03", incidents: [incident("a", "09:59")] },
    ],
    measured: [],
  },
  {
    name: "an old incident reopened while watching is not",
    reads: [
      { at: "10:00", incidents: [] },
      { at: "10:03", incidents: [incident("a", "08:00")] },
    ],
    measured: [],
  },
  {
    name: "an incident without a publication time is counted apart, never as zero",
    reads: [
      { at: "10:00", incidents: [] },
      { at: "10:03", incidents: [incident("a")] },
    ],
    measured: [],
    unstamped: 1,
  },
];

for (const { name, reads, measured, unstamped } of cases) {
  test(name, () => {
    const tracker = createTracker();
    for (const read of reads) tracker.record(github, read.incidents, at(read.at));
    assert.deepEqual(tracker.observations.map((seen) => seen.incident), measured);
    assert.equal(tracker.unstamped["statuspage"] ?? 0, unstamped ?? 0);
  });
}

const observed = (id: string, declared: string, seen: string) => ({
  provider: "github",
  adapter: "statuspage",
  incident: id,
  declaredAt: at(declared).toISOString(),
  seenAt: at(seen).toISOString(),
});
const run = (observations: ReturnType<typeof observed>[], startedAt = at("10:00").toISOString()) => ({
  startedAt,
  endedAt: at("15:00").toISOString(),
  intervalMinutes: 3,
  providers: { statuspage: 2, rss: 1 },
  reads: 300,
  failedReads: 4,
  observations,
  unstamped: { rss: 2 },
});
const now = new Date("2026-12-02T00:00:00.000Z");
const statuspage = (summary: ReturnType<typeof summarise>) =>
  summary.rows.find((row) => row.adapter === "statuspage");

test("median and worst case are per adapter, and a fast provider clock counts as zero", () => {
  const summary = summarise(
    [run([observed("a", "11:00", "11:02"), observed("b", "12:00", "12:08"), observed("c", "13:01", "13:00")])],
    now,
  );
  assert.deepEqual(statuspage(summary), {
    adapter: "statuspage", providers: 2, unstamped: 0, measured: 3, median: 2, worst: 8,
  });
  assert.equal(summary.rows.find((row) => row.adapter === "rss")?.median, null);
});

test("an incident seen by two overlapping runs counts once, by its earliest sighting", () => {
  const summary = summarise([run([observed("a", "11:00", "11:05")]), run([observed("a", "11:00", "11:02")])], now);
  assert.equal(statuspage(summary)?.measured, 1);
  assert.equal(statuspage(summary)?.worst, 2);
});

test("a run older than the window is left out", () => {
  const summary = summarise([run([observed("a", "11:00", "11:02")], "2026-08-01T00:00:00.000Z")], now);
  assert.equal(summary.runs, 0);
});

test("both languages render the same rows, and only the marked block is replaced", () => {
  const summary = summarise([run([observed("a", "11:00", "11:02")])], now);
  const [en, it] = [renderTable(summary, "en"), renderTable(summary, "it")];
  assert.match(en, /\| `statuspage` \| 2 \| 1 \| 2\.0 min \| 2\.0 min \|/);
  assert.match(it, /\| `statuspage` \| 2 \| 1 \| 2,0 min \| 2,0 min \|/);
  assert.equal(en.split("\n").length, it.split("\n").length);
  const page = "before\n<!-- detection:begin -->\nold\n<!-- detection:end -->\nafter\n";
  assert.equal(
    replaceBlock(page, "new"),
    "before\n<!-- detection:begin -->\nnew\n<!-- detection:end -->\nafter\n",
  );
  assert.throws(() => replaceBlock("no markers", "new"));
});

test("both published pages carry the block the job replaces", () => {
  for (const file of ["detection.md", "detection.it.md"]) {
    const page = readFileSync(new URL(`../../docs/${file}`, import.meta.url), "utf8");
    assert.match(replaceBlock(page, "new"), /detection:begin -->\nnew\n<!-- detection:end/);
  }
});
