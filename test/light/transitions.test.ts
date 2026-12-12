import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NormalizedStatus, OverallStatus } from "../../src/core/types.ts";
import { createFileStateStore } from "../../src/light/fileStateStore.ts";
import {
  createTransitionLog,
  readAllTransitions,
  readTransitions,
  transitionsBetween,
  type Transition,
} from "../../src/light/transitions.ts";

const reading = (
  overallStatus: OverallStatus,
  fetchedAt: string,
  components: { id: string; status: OverallStatus }[] = [],
  incidents: { id: string; name: string }[] = [],
): NormalizedStatus => ({
  provider: "github",
  overallStatus,
  fetchedAt,
  components: components.map((component) => ({ ...component, name: component.id.toUpperCase() })),
  activeIncidents: incidents.map((incident) => ({ ...incident, impact: "minor", status: "investigating", updatedAt: fetchedAt })),
  maintenances: [],
});

const at = (month: string, day = "10"): string => `${month}-${day}T12:00:00.000Z`;
const change = (when: string, to: OverallStatus = "degraded"): Transition => ({
  v: 1,
  at: when,
  provider: "github",
  from: "operational",
  to,
  incidents: [],
});

async function dir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "isitdown-transitions-"));
}

test("transitions: the first reading, an overall change and a component change; nothing when nothing moved", () => {
  const first = reading("operational", at("2026-10"), [{ id: "git", status: "operational" }]);
  assert.deepEqual(
    transitionsBetween(null, first).map((entry) => [entry.component ?? "-", entry.from, entry.to]),
    [["-", null, "operational"], ["git", null, "operational"]],
  );

  const same = reading("operational", at("2026-10", "11"), [{ id: "git", status: "operational" }]);
  assert.deepEqual(transitionsBetween(first, same), []);

  const worse = reading("major_outage", at("2026-10", "12"), [{ id: "git", status: "major_outage" }], [{ id: "i1", name: "Git down" }]);
  const found = transitionsBetween(same, worse);
  assert.deepEqual(found.map((entry) => [entry.component ?? "-", entry.from, entry.to]), [
    ["-", "operational", "major_outage"],
    ["git", "operational", "major_outage"],
  ]);
  assert.equal(found[1]?.name, "GIT");
  assert.deepEqual(found[0]?.incidents, [{ id: "i1", name: "Git down" }]);
  assert.equal(found[0]?.at, worse.fetchedAt);

  // A component the page stopped listing is not a status change.
  assert.deepEqual(transitionsBetween(worse, reading("major_outage", at("2026-10", "13"))), []);
});

test("the store appends transitions on flush, and only for readings that changed something", async () => {
  const folder = await dir();
  const log = join(folder, "transitions.jsonl");
  const store = await createFileStateStore(join(folder, "state.json"), {
    transitions: createTransitionLog({ path: log, keep: () => 12 }),
  });
  await store.saveStatus(reading("operational", at("2026-10", "01")));
  await store.saveStatus(reading("operational", at("2026-10", "02")));
  // Nothing on disk until the cycle's flush.
  assert.equal((await readTransitions(log)).transitions.length, 0);
  await store.flush();
  await store.saveStatus(reading("degraded", at("2026-10", "03")));
  await store.flush();
  await store.flush();

  const { transitions } = await readTransitions(log);
  assert.deepEqual(transitions.map((entry) => [entry.from, entry.to]), [
    [null, "operational"],
    ["operational", "degraded"],
  ]);

  // A restart reads the last state back, so the first reading after it is not "first".
  const again = await createFileStateStore(join(folder, "state.json"), {
    transitions: createTransitionLog({ path: log, keep: () => 12 }),
  });
  await again.saveStatus(reading("operational", at("2026-10", "04")));
  await again.close();
  assert.deepEqual((await readTransitions(log)).transitions.at(-1)?.from, "degraded");
});

test("a new month moves the finished one aside and keeps only `keep` months", async () => {
  const folder = await dir();
  const path = join(folder, "transitions.jsonl");
  let keep = 3;
  const log = createTransitionLog({ path, keep: () => keep });

  for (const month of ["2026-07", "2026-08", "2026-09", "2026-10"]) await log.append([change(at(month))]);
  assert.deepEqual((await readdir(folder)).sort(), [
    "transitions-2026-08.jsonl",
    "transitions-2026-09.jsonl",
    "transitions.jsonl",
  ]);
  assert.equal((await readTransitions(path)).transitions[0]?.at, at("2026-10"));
  assert.equal((await readTransitions(join(folder, "transitions-2026-09.jsonl"))).transitions[0]?.at, at("2026-09"));

  // Lowered on a reload, it prunes at the next rotation.
  keep = 1;
  await log.append([change(at("2026-11"))]);
  assert.deepEqual(await readdir(folder), ["transitions.jsonl"]);
});

test("one append straddling a month boundary lands each record in its own month", async () => {
  const folder = await dir();
  const path = join(folder, "transitions.jsonl");
  const log = createTransitionLog({ path, keep: () => 12 });
  await log.append([change("2026-10-31T23:59:00.000Z"), change("2026-11-01T00:01:00.000Z", "operational")]);
  assert.equal((await readTransitions(join(folder, "transitions-2026-10.jsonl"))).transitions.length, 1);
  assert.equal((await readTransitions(path)).transitions[0]?.at, "2026-11-01T00:01:00.000Z");
});

test("a log reopened after a restart rotates by what is on disk", async () => {
  const folder = await dir();
  const path = join(folder, "transitions.jsonl");
  await createTransitionLog({ path, keep: () => 12 }).append([change(at("2026-10"))]);
  await createTransitionLog({ path, keep: () => 12 }).append([change(at("2026-11"))]);
  assert.deepEqual((await readdir(folder)).sort(), ["transitions-2026-10.jsonl", "transitions.jsonl"]);
});

test("a line cut short by a crash is skipped on read, and the next append does not glue onto it", async () => {
  const folder = await dir();
  const path = join(folder, "transitions.jsonl");
  await writeFile(path, `${JSON.stringify(change(at("2026-10", "01")))}\n{"v":1,"at":"2026-10-0`, "utf8");

  const before = await readTransitions(path);
  assert.equal(before.transitions.length, 1);
  assert.equal(before.skipped, 1);

  await createTransitionLog({ path, keep: () => 12 }).append([change(at("2026-10", "02"), "operational")]);
  const after = await readTransitions(path);
  assert.equal(after.transitions.length, 2);
  assert.equal(after.skipped, 1);
  assert.equal(after.transitions[1]?.to, "operational");
});

test("readAllTransitions reads the month files and the active one, in time order", async () => {
  const folder = await dir();
  const path = join(folder, "transitions.jsonl");
  await writeFile(join(folder, "transitions-2026-09.jsonl"), `${JSON.stringify(change(at("2026-09")))}\n`, "utf8");
  await writeFile(join(folder, "unrelated.jsonl"), `${JSON.stringify(change(at("2026-01")))}\n`, "utf8");
  await writeFile(path, `${JSON.stringify(change(at("2026-10")))}\n`, "utf8");
  await appendFile(path, "not json\n", "utf8");
  const { transitions, skipped } = await readAllTransitions(path);
  assert.deepEqual(transitions.map((entry) => entry.at), [at("2026-09"), at("2026-10")]);
  assert.equal(skipped, 1);
  // A missing log is no history, not an error.
  assert.deepEqual(await readAllTransitions(join(folder, "nope", "transitions.jsonl")), { transitions: [], skipped: 0 });
});

test("the Light runtime writes transitions.jsonl beside the state file", async () => {
  const { createServer } = await import("node:http");
  const { buildLightRuntime } = await import("../../src/light/runtime.ts");
  const { createLogger } = await import("../../src/core/logger.ts");
  let indicator = "none";
  const provider = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: { indicator }, incidents: [] }));
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const port = (provider.address() as { port: number }).port;

  const folder = await dir();
  await writeFile(
    join(folder, "config.yml"),
    `history:\n  keep: 2\nservices:\n  - name: G\n    id: g\n    adapter: statuspage\n    baseUrl: http://127.0.0.1:${port}\n`,
    "utf8",
  );
  const light = await buildLightRuntime({
    configPath: join(folder, "config.yml"),
    dataPath: join(folder, "state.json"),
    env: {},
    logger: createLogger("error", () => {}),
    watchConfig: false,
    httpPort: null,
  });
  try {
    await light.scheduler.triggerNow();
    indicator = "major";
    await light.scheduler.triggerNow();
  } finally {
    await light.close();
    provider.close();
  }
  const { transitions } = await readTransitions(join(folder, "transitions.jsonl"));
  assert.deepEqual(transitions.map((entry) => [entry.provider, entry.from, entry.to]), [
    ["g", null, "operational"],
    ["g", "operational", "partial_outage"],
  ]);
});
