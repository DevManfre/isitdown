import { test } from "node:test";
import assert from "node:assert/strict";
import { BUDGET, checkBudget, firstLoadAssets, leakedCatalog, measure } from "../../tools/bundle-budget.mjs";
import { CATALOG_MARKER } from "../../src/ui/web/__catalog/marker.ts";

const asset = (name: string, gzipped: number) => ({ name, gzipped, raw: gzipped * 3 });

test("assets are totalled per kind, and anything that is not code is ignored", () => {
  const totals = checkBudget(
    [asset("index-a1.js", 100), asset("vendor-b2.js", 50), asset("index-c3.css", 20), asset("map-d4.json", 900)],
    { js: 200, css: 30 },
  );

  assert.deepEqual(
    totals.kinds.map(({ kind, gzipped }) => [kind, gzipped]),
    [
      ["js", 150],
      ["css", 20],
    ],
  );
  assert.equal(totals.failed, false);
});

test("a kind over its budget fails and names what it is over by", () => {
  const totals = checkBudget([asset("index-a1.js", 300)], { js: 200, css: 30 });

  assert.equal(totals.failed, true);
  const js = totals.kinds.find((entry) => entry.kind === "js");
  assert.equal(js?.over, true);
  assert.equal(js?.budget, 200);
});

test("a kind that is exactly on its budget passes: the budget is the limit, not the last byte under it", () => {
  assert.equal(checkBudget([asset("index-a1.js", 200)], { js: 200, css: 30 }).failed, false);
});

test("a kind with no assets at all is still reported, so a bundle that stopped emitting CSS is visible", () => {
  const totals = checkBudget([asset("index-a1.js", 10)], { js: 200, css: 30 });

  assert.deepEqual(
    totals.kinds.map((entry) => entry.kind),
    ["js", "css"],
  );
  assert.equal(totals.kinds.find((entry) => entry.kind === "css")?.gzipped, 0);
});

test("the shipped budget leaves headroom over what the dashboard weighs today", () => {
  // Not a target to grow into: the budget exists to catch a jump, so it has to
  // be over the real figure and nowhere near a megabyte.
  // The megabyte is held on what a browser fetches up front. The total counts
  // every language's catalog too, of which a dashboard ever loads one.
  assert.ok(BUDGET.jsFirstLoad < 600_000);
  assert.ok(BUDGET.js < 1_500_000);
  assert.ok(BUDGET.css < BUDGET.js);
});

test("measuring an asset reports its gzipped size beside its real one", () => {
  const [entry] = measure([{ name: "index-a1.js", contents: Buffer.from("a".repeat(4096)) }]);

  assert.equal(entry?.raw, 4096);
  assert.ok((entry?.gzipped ?? 0) < 4096, "compressible text must measure smaller gzipped");
});

test("a production asset carrying the component catalog's marker is named as a leak (roadmap 13.9)", () => {
  const leaked = leakedCatalog([
    { name: "index-a1.js", contents: Buffer.from("render()") },
    { name: "index-b2.js", contents: Buffer.from(`root.dataset.catalog = "${CATALOG_MARKER}"`) },
  ]);

  assert.deepEqual(leaked, ["index-b2.js"]);
});

test("a bundle without the catalog leaks nothing", () => {
  assert.deepEqual(leakedCatalog([{ name: "index-a1.js", contents: Buffer.from("render()") }]), []);
});

test("first load counts only the scripts index.html loads up front, against its own ceiling (roadmap 8.4)", () => {
  const html = `<script type="module" src="./assets/index-a1.js"></script>
    <link rel="modulepreload" href="./assets/shared-b2.js">
    <link rel="stylesheet" href="./assets/index-c3.css">`;
  const totals = checkBudget(
    [asset("index-a1.js", 100), asset("shared-b2.js", 50), asset("History-d4.js", 400), asset("index-c3.css", 20)],
    { js: 600, jsFirstLoad: 120, css: 30 },
    firstLoadAssets(html),
  );

  const first = totals.kinds.find((entry) => entry.kind === "js (first load)");
  assert.equal(first?.gzipped, 150);
  assert.equal(first?.over, true);
  assert.equal(totals.kinds.find((entry) => entry.kind === "js")?.gzipped, 550);
  assert.equal(totals.failed, true);
});

test("the first-load ceiling sits under the total one: splitting is the point of it", () => {
  assert.ok(BUDGET.jsFirstLoad < BUDGET.js);
});
