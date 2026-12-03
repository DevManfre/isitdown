import { test } from "node:test";
import assert from "node:assert/strict";
import { family, isTagRef, plan, summarize } from "../../tools/cache-prune.mjs";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const hash = (c: string) => c.repeat(64);
let next = 1;
const entry = (key: string, ref: string, createdAt: string, sizeInBytes = 100) => ({ id: next++, key, ref, sizeInBytes, createdAt });
const keys = (picks: { cache: { key: string } }[]) => picks.map((pick) => pick.cache.key).sort();

test("a closed pull request loses every cache of its own ref and nothing else", () => {
  const caches = [
    entry("cache-trivy-2026-11-20", "refs/pull/7/merge", "2026-11-20T00:00:00Z"),
    entry("buildkit-blob-1-x", "refs/pull/7/merge", "2026-11-20T00:00:00Z"),
    entry("cache-trivy-2026-11-20", "refs/pull/70/merge", "2026-11-20T00:00:00Z"),
    entry("buildkit-blob-1-x", "refs/heads/main", "2026-11-20T00:00:00Z"),
  ];
  const picks = plan(caches, { pr: 7, now: NOW });
  assert.deepEqual(picks.map((pick) => pick.cache.id), [caches[0]!.id, caches[1]!.id]);
});

test("the sweep keeps only the newest trivy database and node cache per ref", () => {
  const caches = [
    entry("cache-trivy-2026-11-30", "refs/heads/dev", "2026-11-30T05:00:00Z"),
    entry("cache-trivy-2026-12-01", "refs/heads/dev", "2026-12-01T05:00:00Z"),
    entry("cache-trivy-2026-12-01", "refs/heads/main", "2026-12-01T05:00:00Z"),
    entry(`node-cache-Linux-x64-npm-${hash("a")}`, "refs/heads/dev", "2026-11-01T00:00:00Z"),
    entry(`node-cache-Linux-x64-npm-${hash("b")}`, "refs/heads/dev", "2026-11-20T00:00:00Z"),
  ];
  assert.deepEqual(keys(plan(caches, { now: NOW })), ["cache-trivy-2026-11-30", `node-cache-Linux-x64-npm-${hash("a")}`]);
});

test("tag refs are emptied, including the odd refs/heads/refs/tags form", () => {
  assert.ok(isTagRef("refs/tags/v1.0.0") && isTagRef("refs/heads/refs/tags/v2.49.0"));
  assert.ok(!isTagRef("refs/heads/main") && !isTagRef("refs/pull/1/merge"));
  const caches = [
    entry("buildkit-blob-1-x", "refs/heads/refs/tags/v2.49.0", "2026-11-01T00:00:00Z"),
    entry("index-ui-1-y#2", "refs/tags/v2.50.0", "2026-11-02T00:00:00Z"),
  ];
  assert.equal(plan(caches, { now: NOW }).length, 2);
});

test("buildkit, index, playwright, trivy binary and codeql caches on a branch are never selected", () => {
  const caches = ["buildkit-blob-1-x", "index-ui-1-y#2", `playwright-Linux-${hash("c")}`, "trivy-binary-Linux-X64-v0.70.0", "codeql-bundle-2.20"].map((key) =>
    entry(key, "refs/heads/main", "2026-01-01T00:00:00Z"),
  );
  assert.deepEqual(plan(caches, { now: NOW }), []);
});

test("an entry younger than an hour is left alone, and the newest is the one kept", () => {
  const caches = [
    entry("cache-trivy-2026-12-01", "refs/heads/dev", "2026-12-01T05:00:00Z"),
    entry("cache-trivy-2026-12-02", "refs/heads/dev", "2026-12-02T11:30:00Z"),
  ];
  assert.deepEqual(keys(plan(caches, { now: NOW })), ["cache-trivy-2026-12-01"]);
  assert.deepEqual(plan([entry("buildkit-x", "refs/pull/3/merge", "2026-12-02T11:30:00Z")], { pr: 3, now: NOW }), []);
});

test("family names the rotation an entry belongs to", () => {
  assert.equal(family("cache-trivy-2026-12-01"), "cache-trivy-");
  assert.equal(family(`node-cache-Linux-x64-npm-${hash("d")}`), "node-cache-Linux-x64-npm");
  assert.equal(family("buildkit-blob-1-x"), null);
});

test("the summary totals the bytes it would free", () => {
  const picks = plan([entry("buildkit-x", "refs/tags/v1", "2026-11-01T00:00:00Z", 2 * 1024 ** 3)], { now: NOW });
  assert.match(summarize(picks), /1 cache\(s\), 2\.00 GB$/);
});
