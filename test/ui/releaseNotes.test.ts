import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareVersions,
  fetchReleaseNotes,
  parseChangelog,
  parseNotesBody,
  readBundledReleaseNotes,
  RELEASES_SHOWN,
} from "../../src/ui/releaseNotes.ts";
import { createLogger } from "../../src/core/logger.ts";

const silent = createLogger("error", () => {});

const CHANGELOG = `# Changelog

Every release of IsItDown, newest first.

## v2.68.0 — 2026-12-19

### UI

- ✨ seed providers and channels into an empty database on first boot
- ✅ agree the Overview frames

### RELEASE

- 🔖 bump the version to 2.68.0

## v2.67.1 — 2026-12-18

### POLLER

- 🐛 fix retry backoff resetting on every failure
- ⚡️ reuse connections per host

## v2.67.0 — 2026-12-17

### DOCS

- 📝 count the two new channels
`;

test("a release body keeps features, fixes and speed-ups, grouped by surface", () => {
  assert.deepEqual(
    parseNotesBody("### UI\n\n- ✨ seed providers\n- ✅ agree frames\n\n### POLLER\n\n- 🐛 fix backoff\n- ⚡ faster\n"),
    [
      { surface: "UI", items: [{ emoji: "✨", text: "Seed providers" }] },
      {
        surface: "POLLER",
        items: [
          { emoji: "🐛", text: "Fix backoff" },
          { emoji: "⚡", text: "Faster" },
        ],
      },
    ],
  );
});

test("a section with nothing an operator would notice is left out", () => {
  assert.deepEqual(parseNotesBody("### RELEASE\n\n- 🔖 bump the version\n\n### DOCS\n\n- 📝 typo\n"), []);
});

test("the changelog splits into releases, newest first, with their dates", () => {
  const releases = parseChangelog(CHANGELOG);
  assert.deepEqual(
    releases.map((r) => [r.version, r.date, r.sections.map((s) => s.surface)]),
    [
      ["2.68.0", "2026-12-19", ["UI"]],
      ["2.67.1", "2026-12-18", ["POLLER"]],
      ["2.67.0", "2026-12-17", []],
    ],
  );
  assert.equal(releases[1]?.sections[0]?.items[1]?.emoji, "⚡️");
});

test("versions compare by number, not as text", () => {
  assert.ok(compareVersions("2.10.0", "2.9.9") > 0);
  assert.ok(compareVersions("2.68.0", "2.68.1") < 0);
  assert.equal(compareVersions("2.68.0", "2.68.0"), 0);
  assert.ok(compareVersions("nightly", "1.0.0") < 0);
});

test("bundled notes stop at the running version", () => {
  const releases = readBundledReleaseNotes("2.67.1", silent, () => CHANGELOG);
  assert.deepEqual(
    releases.map((r) => r.version),
    ["2.67.1", "2.67.0"],
  );
});

test("bundled notes list at most the last ten versions", () => {
  const many = Array.from({ length: 15 }, (_, i) => `## v1.${15 - i}.0 — 2026-01-01\n\n### UI\n\n- ✨ thing ${i}\n`).join("\n");
  assert.equal(readBundledReleaseNotes("9.0.0", silent, () => many).length, RELEASES_SHOWN);
});

test("a build without a changelog has no notes, and does not throw", () => {
  const releases = readBundledReleaseNotes("2.68.0", silent, () => {
    throw new Error("ENOENT");
  });
  assert.deepEqual(releases, []);
});

test("the repository's own CHANGELOG.md parses into the running version's notes", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  const releases = readBundledReleaseNotes(pkg.version, silent);
  assert.ok(releases.length > 0, "the shipped changelog yielded no release");
  assert.ok(releases.every((r) => compareVersions(r.version, pkg.version) <= 0));
});

test("a GitHub release's body is read with the same parser", async () => {
  const urls: string[] = [];
  const notes = await fetchReleaseNotes({
    version: "2.69.0",
    logger: silent,
    fetch: (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({ body: "### FEEDS\n\n- ✨ publish maintenance windows\n", published_at: "2026-12-20T08:00:00Z" }),
        { status: 200 },
      );
    }) as typeof fetch,
  });
  assert.deepEqual(urls, ["https://api.github.com/repos/DevManfre/isitdown/releases/tags/v2.69.0"]);
  assert.deepEqual(notes, {
    version: "2.69.0",
    date: "2026-12-20",
    sections: [{ surface: "FEEDS", items: [{ emoji: "✨", text: "Publish maintenance windows" }] }],
  });
});

test("GitHub not answering, or answering nonsense, is null rather than a throw", async () => {
  for (const respond of [
    async () => {
      throw new TypeError("fetch failed");
    },
    async () => new Response("rate limited", { status: 403 }),
    async () => new Response(JSON.stringify({ body: 42 }), { status: 200 }),
  ]) {
    assert.equal(await fetchReleaseNotes({ version: "2.69.0", logger: silent, fetch: respond as typeof fetch }), null);
  }
});
