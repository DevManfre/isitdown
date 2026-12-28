import { test } from "node:test";
import assert from "node:assert/strict";
import { diffStatus } from "../../src/ui/statusDiff.ts";
import type { StatusBody } from "../../src/ui/statusBody.ts";

type Row = StatusBody["providers"][number];

const row = (id: string, over: Partial<Row> = {}): Row =>
  ({ id, name: id, overallStatus: "operational", fetchedAt: "2026-09-07T10:00:00.000Z", ...over }) as Row;

const body = (providers: Row[], over: Partial<StatusBody> = {}): StatusBody =>
  ({
    providers,
    groups: [],
    pollIntervalMinutes: 3,
    lastPollAt: "2026-09-07T10:00:00.000Z",
    nextPollAt: null,
    serverNow: "2026-09-07T10:00:01.000Z",
    backfilling: false,
    demo: false,
    ...over,
  }) as StatusBody;

const fleet = Array.from({ length: 100 }, (_, index) => row(`p${index}`));

for (const { name, before, after, expected } of [
  {
    name: "no earlier body: the client reads in full",
    before: undefined,
    after: body(fleet),
    expected: { resync: true },
  },
  {
    name: "a provider added, removed or moved: the client reads in full",
    before: body(fleet),
    after: body([...fleet.slice(1), fleet[0]!]),
    expected: { resync: true },
  },
  {
    name: "one provider of a hundred moving sends that one row",
    before: body(fleet),
    after: body(fleet.map((r) => (r.id === "p42" ? { ...r, overallStatus: "major_outage" as const } : r))),
    expected: { providers: [{ ...fleet[42]!, overallStatus: "major_outage" }], reads: null },
  },
  {
    name: "a read that changed nothing but its time sends the time alone",
    before: body(fleet),
    after: body(
      fleet.map((r) =>
        r.id === "p7"
          ? { ...r, fetchedAt: "2026-09-07T10:03:00.000Z" }
          : r.id === "p9"
            ? { ...r, fetchedAt: "2026-09-07T10:03:01.250Z" }
            : r,
      ),
    ),
    expected: {
      providers: [],
      reads: {
        base: "2026-09-07T10:03:00.000Z",
        offsets: fleet.map((r) => (r.id === "p7" ? 0 : r.id === "p9" ? 1250 : null)),
      },
    },
  },
]) {
  test(`status diff (8.7): ${name}`, () => {
    const patch = diffStatus(before, after);
    if ("resync" in expected) {
      assert.deepEqual(patch, expected);
      return;
    }
    assert.ok(!("resync" in patch));
    assert.deepEqual(patch.providers, expected.providers);
    assert.deepEqual(patch.reads, expected.reads);
    assert.equal(patch.groups, undefined, "groups that did not move are not sent");
  });
}

test("status diff (8.7): a group whose composite moved is sent whole", () => {
  const groups = [{ id: "infra", providers: ["p0"], status: "operational", affected: [] }];
  const patch = diffStatus(
    body(fleet, { groups } as Partial<StatusBody>),
    body(fleet, { groups: [{ ...groups[0]!, status: "major_outage", affected: ["p0"] }] } as Partial<StatusBody>),
  );
  assert.ok(!("resync" in patch));
  assert.equal(patch.groups?.[0]?.status, "major_outage");
});
