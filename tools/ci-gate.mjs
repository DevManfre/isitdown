#!/usr/bin/env node
// CI's gate: was this exact tree already verified? A release runs CI three
// times over one tree — on dev, on the release/vX.Y.Z pull request, on main
// after the merge — and the last two only repeat the first. The merge is a
// `git mergeclean`: its second parent is the commit CI already passed, and the
// merge differs from it only by the paths .mergeexclude keeps off main. When
// that is provably so, the heavy jobs are skipped and `verify` passes on the
// strength of the earlier run.
//
// The rule is deliberately narrow, and every doubt answers "run everything":
//   - a push to main, or a pull request from release/* of this same repository
//     into main, never any other ref;
//   - the commit under test has a second parent (it is a merge);
//   - that parent has a completed `verify` check-run, success, from GitHub Actions;
//   - the tree under test differs from that parent only in excluded paths.
//
// For a pull request the tree is the checkout's HEAD, the synthetic merge of
// the PR into main (so a main that moved since the PR was cut shows up as a
// difference and forces a run), while the parent comes from the PR's own head
// commit — the mergeclean merge — not from that synthetic one.
//
// CLI (in Actions): node tools/ci-gate.mjs — needs GH_TOKEN with checks: read,
// and a checkout holding the history of both parents. Always exits 0: a gate
// that cannot decide says `verified=false`, it never fails the run.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

/**
 * The paths .mergeexclude keeps off main, mirrored here because that file is
 * itself excluded and does not exist on main, where the gate also runs.
 * test/tools/ciGate.test.ts fails when the two drift apart.
 */
export const EXCLUDED_PATHS = [".claude", "CLAUDE.md", ".githooks", "scripts", ".mergeexclude"];

/** True when every path is an excluded file or lives under an excluded directory. */
export function onlyExcluded(paths, excluded = EXCLUDED_PATHS) {
  return paths.every((path) => excluded.some((entry) => path === entry || path.startsWith(`${entry}/`)));
}

/**
 * Which commit's verification could cover this run, or why none could.
 * `event` is the workflow event's name, `payload` its JSON, `env` the
 * GITHUB_* variables.
 */
export function candidate(event, payload, env) {
  if (event === "push") {
    if (env.GITHUB_REF !== "refs/heads/main") return { reason: `push to ${env.GITHUB_REF}, only main can be covered` };
    return { commit: env.GITHUB_SHA };
  }
  if (event === "pull_request") {
    const pr = payload?.pull_request;
    if (!pr) return { reason: "pull_request event without a payload" };
    if (pr.base?.ref !== "main") return { reason: `pull request into ${pr.base?.ref}, only main can be covered` };
    if (typeof pr.head?.ref !== "string" || !pr.head.ref.startsWith("release/")) return { reason: `pull request from ${pr.head?.ref}, only release/* can be covered` };
    if (pr.head.repo?.full_name !== env.GITHUB_REPOSITORY) return { reason: `pull request from the fork ${pr.head.repo?.full_name}` };
    return { commit: pr.head.sha };
  }
  return { reason: `${event} event, only push and pull_request can be covered` };
}

/** Whether a check-runs listing holds a successful `verify` from GitHub Actions. */
export function hasVerifiedCheck(checkRuns) {
  return checkRuns.some((run) => run.name === "verify" && run.status === "completed" && run.conclusion === "success" && run.app?.slug === "github-actions");
}

/**
 * The decision, with the outside world injected: `git(...args)` returns stdout
 * or throws, `listCheckRuns(sha)` returns the check-runs of a commit.
 */
export async function decide({ event, payload, env, git, listCheckRuns }) {
  const found = candidate(event, payload, env);
  if (!found.commit) return { verified: false, reason: found.reason };
  let parent;
  try {
    parent = git("rev-parse", "--verify", `${found.commit}^2`).trim();
  } catch {
    return { verified: false, reason: `${found.commit} is not a merge commit` };
  }
  let changed;
  try {
    // --no-renames: a plain tree comparison, which needs no file contents.
    changed = git("diff", "--name-only", "--no-renames", parent, "HEAD").split("\n").filter(Boolean);
  } catch (error) {
    return { verified: false, reason: `could not diff against ${parent}: ${error.message}` };
  }
  if (!onlyExcluded(changed)) {
    const outside = changed.filter((path) => !onlyExcluded([path]));
    return { verified: false, reason: `the tree differs from ${parent} outside the excluded paths (${outside.slice(0, 5).join(", ")}${outside.length > 5 ? ", ..." : ""})` };
  }
  let checkRuns;
  try {
    checkRuns = await listCheckRuns(parent);
  } catch (error) {
    return { verified: false, reason: `could not read the checks of ${parent}: ${error.message}` };
  }
  if (!hasVerifiedCheck(checkRuns)) return { verified: false, reason: `${parent} has no successful verify check` };
  return { verified: true, reason: `the tree matches ${parent} apart from the excluded paths, and ${parent} passed verify` };
}

if (process.argv[1]?.endsWith("ci-gate.mjs")) {
  const { GITHUB_API_URL = "https://api.github.com", GITHUB_REPOSITORY, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GH_TOKEN, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const listCheckRuns = async (sha) => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/commits/${sha}/check-runs?check_name=verify&filter=latest&per_page=100`, {
      headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()).check_runs;
  };
  let result;
  try {
    const payload = GITHUB_EVENT_PATH ? JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")) : {};
    result = await decide({ event: GITHUB_EVENT_NAME, payload, env: process.env, git, listCheckRuns });
  } catch (error) {
    result = { verified: false, reason: `the gate failed: ${error.message}` };
  }
  const line = `verified=${result.verified}`;
  process.stdout.write(`${line}\n${result.reason}\n`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `${line}\n`);
  if (GITHUB_STEP_SUMMARY) {
    const verdict = result.verified ? "already verified, heavy jobs skipped" : "not covered, running every job";
    appendFileSync(GITHUB_STEP_SUMMARY, `### CI gate\n\n**${verdict}**: ${result.reason}\n`);
  }
}
