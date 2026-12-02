import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { EXCLUDED_PATHS, candidate, decide, hasVerifiedCheck, onlyExcluded } from "../../tools/ci-gate.mjs";

const REPO = "devmanfre/isitdown";
const PARENT = "d".repeat(40);
const GOOD_RUN = { name: "verify", status: "completed", conclusion: "success", app: { slug: "github-actions" } };

const pushMain = { event: "push", payload: {}, env: { GITHUB_REF: "refs/heads/main", GITHUB_SHA: "m".repeat(40), GITHUB_REPOSITORY: REPO } };
const pullRequest = (pr: Record<string, unknown> = {}) => ({
  event: "pull_request",
  payload: { pull_request: { base: { ref: "main" }, head: { ref: "release/v2.57.0", sha: "r".repeat(40), repo: { full_name: REPO } }, ...pr } },
  env: { GITHUB_REPOSITORY: REPO },
});

/** A git double: `diff` lists `changed`, rev-parse answers PARENT or throws when `merge` is false. */
const fakeGit = (changed: string[], merge = true) => (...args: string[]) => {
  if (args[0] === "rev-parse") {
    if (!merge) throw new Error("unknown revision");
    return `${PARENT}\n`;
  }
  return changed.join("\n") + "\n";
};

test("onlyExcluded accepts excluded files and anything below an excluded directory, nothing else", () => {
  const table: [string[], boolean][] = [
    [[], true],
    [["CLAUDE.md", ".claude/skills/x/SKILL.md", "scripts/git-merge-clean", ".githooks/pre-push", ".mergeexclude"], true],
    [["src/core/poller.ts"], false],
    [["scripts-extra/run.sh"], false],
    [["CLAUDE.md.bak"], false],
    [[".github/workflows/ci.yml"], false],
    [[".claude/a", "package.json"], false],
  ];
  for (const [paths, expected] of table) assert.equal(onlyExcluded(paths), expected, paths.join(","));
});

test("candidate: only main pushes and same-repo release/* pull requests into main are considered", () => {
  const table: [string, ReturnType<typeof candidate>][] = [
    ["main push", candidate(pushMain.event, pushMain.payload, pushMain.env)],
    ["dev push", candidate("push", {}, { ...pushMain.env, GITHUB_REF: "refs/heads/dev" })],
    ["release pr", candidate("pull_request", pullRequest().payload, { GITHUB_REPOSITORY: REPO })],
    ["feature pr", candidate("pull_request", pullRequest({ head: { ref: "feature/x", sha: "a", repo: { full_name: REPO } } }).payload, { GITHUB_REPOSITORY: REPO })],
    ["fork pr", candidate("pull_request", pullRequest({ head: { ref: "release/v9", sha: "a", repo: { full_name: "evil/isitdown" } } }).payload, { GITHUB_REPOSITORY: REPO })],
    ["pr into dev", candidate("pull_request", pullRequest({ base: { ref: "dev" } }).payload, { GITHUB_REPOSITORY: REPO })],
    ["tag push", candidate("push", {}, { ...pushMain.env, GITHUB_REF: "refs/tags/v1" })],
    ["schedule", candidate("schedule", {}, {})],
  ];
  const commits = Object.fromEntries(table.map(([name, found]) => [name, found.commit ?? null]));
  assert.deepEqual(commits, {
    "main push": "m".repeat(40),
    "dev push": null,
    "release pr": "r".repeat(40),
    "feature pr": null,
    "fork pr": null,
    "pr into dev": null,
    "tag push": null,
    schedule: null,
  });
});

test("hasVerifiedCheck needs a completed success named verify from github-actions", () => {
  const table: [Record<string, unknown>[], boolean][] = [
    [[GOOD_RUN], true],
    [[], false],
    [[{ ...GOOD_RUN, conclusion: "failure" }], false],
    [[{ ...GOOD_RUN, conclusion: "skipped" }], false],
    [[{ ...GOOD_RUN, status: "in_progress", conclusion: null }], false],
    [[{ ...GOOD_RUN, name: "static" }], false],
    [[{ ...GOOD_RUN, app: { slug: "some-other-app" } }], false],
    [[{ ...GOOD_RUN, conclusion: "failure" }, GOOD_RUN], true],
  ];
  for (const [runs, expected] of table) assert.equal(hasVerifiedCheck(runs), expected, JSON.stringify(runs));
});

test("decide: verified only when merge, excluded-only diff and a green verify all hold", async () => {
  const green = async () => [GOOD_RUN];
  const red = async () => [{ ...GOOD_RUN, conclusion: "failure" }];
  const broken = async () => {
    throw new Error("HTTP 403");
  };
  const table: [string, Parameters<typeof decide>[0], boolean, RegExp?][] = [
    ["main merge, identical tree", { ...pushMain, git: fakeGit([]), listCheckRuns: green }, true],
    ["release PR, only excluded paths differ", { ...pullRequest(), git: fakeGit([".claude/a.md", "CLAUDE.md", "scripts/x"]), listCheckRuns: green }, true],
    ["a product file differs", { ...pushMain, git: fakeGit(["src/core/poller.ts"]), listCheckRuns: green }, false, /outside the excluded paths \(src\/core\/poller\.ts\)/],
    ["the workflow itself differs", { ...pushMain, git: fakeGit([".github/workflows/ci.yml"]), listCheckRuns: green }, false, /outside/],
    ["not a merge commit", { ...pushMain, git: fakeGit([], false), listCheckRuns: green }, false, /not a merge commit/],
    ["parent's verify failed", { ...pushMain, git: fakeGit([]), listCheckRuns: red }, false, /no successful verify/],
    ["checks cannot be read", { ...pushMain, git: fakeGit([]), listCheckRuns: broken }, false, /HTTP 403/],
    ["feature branch", { ...pullRequest({ head: { ref: "feat", sha: "a", repo: { full_name: REPO } } }), git: fakeGit([]), listCheckRuns: green }, false, /only release/],
    ["diff itself fails", { ...pushMain, git: (...a: string[]) => { if (a[0] === "diff") throw new Error("bad object"); return PARENT; }, listCheckRuns: green }, false, /could not diff/],
  ];
  for (const [name, input, verified, reason] of table) {
    const result = await decide(input);
    assert.equal(result.verified, verified, `${name}: ${result.reason}`);
    if (reason) assert.match(result.reason, reason, name);
  }
});

test("decide reads the parent of the PR's head commit, not of the synthetic merge", async () => {
  const seen: string[][] = [];
  const git = (...args: string[]) => {
    seen.push(args);
    return args[0] === "rev-parse" ? `${PARENT}\n` : "";
  };
  await decide({ ...pullRequest(), git, listCheckRuns: async () => [GOOD_RUN] });
  assert.deepEqual(seen[0], ["rev-parse", "--verify", `${"r".repeat(40)}^2`]);
  assert.deepEqual(seen[1], ["diff", "--name-only", "--no-renames", PARENT, "HEAD"]);
});

test("EXCLUDED_PATHS mirrors .mergeexclude (checked wherever that file exists; main does not carry it)", async (t) => {
  const url = new URL("../../.mergeexclude", import.meta.url);
  if (!existsSync(url)) return t.skip(".mergeexclude is not on this branch");
  const listed = (await readFile(url, "utf8")).split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  assert.deepEqual([...EXCLUDED_PATHS].sort(), listed.sort());
});
