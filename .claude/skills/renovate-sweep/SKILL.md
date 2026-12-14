---
name: renovate-sweep
description: Triage every open Renovate pull request on its own — read what it bumps, decide merge / fix-then-merge / wait / close, fix what CI caught, merge into dev one at a time, then delete every leftover renovate/* branch, remote and local. Use whenever the user asks to look at, handle, merge, clean up or "sweep" Renovate PRs or branches, dependency updates, or the weekly bumps.
---

# Renovate Sweep

Renovate (`renovate.json`) opens its PRs against `dev` on Monday before 6am,
grouped: `dashboard stack`, `devDependencies (non-major)`, `GitHub Actions
(non-major)`, `Node base image`, the lockfile refresh, and one PR per major.
Every update waits 3 days (`minimumReleaseAge`, the `renovate/stability-days`
check) except vulnerability alerts. Node majors are disabled on purpose — they
are a manual checklist (`docs/development.md` §9.7), never a bot PR.

**Asking for this skill is the authorization** to commit fixes on `renovate/*`
branches, merge into `dev` and delete branches — within this sweep only.
It never touches `main`: shipping is `release-flow`, and only when asked.

## 0. Preconditions

```bash
cd /home/devmanfre/isitdown && git switch dev && git pull --ff-only origin dev
git status -sb                         # other changes in the tree? leave them alone, see below
export PATH=$HOME/.nvm/versions/node/$(ls ~/.nvm/versions/node | grep '^v26' | tail -1)/bin:$PATH
node -v                                # v26.x — the shell default is v24 and fails tests
gh auth status
git fetch --prune origin
```

The main tree often carries someone else's uncommitted work (another session,
the user mid-edit). Never stash, commit or build it: do every checkout, build
and image build in a worktree under the scratchpad instead —
`git worktree add <scratchpad>/wt-<n> -b renovate/<slug> origin/renovate/<slug>`
— and remove it in step 6. If `git pull` refuses because of those changes but
`dev...origin/dev` shows no divergence, dev is already current; otherwise
`git merge --ff-only origin/dev` works as long as the dirty paths don't overlap.

## 1. Inventory

```bash
gh pr list --author app/renovate --state open \
  --json number,title,headRefName,labels,mergeable,createdAt
git branch -r --list 'origin/renovate/*'     # branches with no open PR are orphans → step 6
```

Per PR, gather:

```bash
gh pr view <n> --json body,files,commits -q '.body'   # the Package | Change table, release notes
gh pr checks <n>                                       # current CI state
gh pr diff <n> --name-only
```

Baseline the checks against `dev`: a check that is also red on dev's latest push
run is **not** this PR's fault (e.g. a Trivy scan failing on a CVE in an
unrelated package). Compare by job name:

```bash
for wf in ci.yml supply-chain.yml codeql.yml; do
  gh run view "$(gh run list --branch dev --event push --workflow $wf --limit 1 --json databaseId -q '.[0].databaseId')" \
    --json jobs -q '.jobs[] | "\(.conclusion)\t\(.name)"'
done
```

## 2. Decide, per PR

Classify each PR into exactly one verdict:

| Verdict | When |
|---|---|
| **merge** | patch/minor/digest, `stability-days` green, every check green or red identically on dev |
| **fix-then-merge** | a check is red only on this PR and the cause is a small, understood adaptation (a renamed API, a type tightened, a test asserting library internals, visual drift that is rendering nuance) |
| **wait** | `stability-days` pending, or CI still running — leave it, say when it unlocks |
| **close** | the bump is a regression we can't adapt to cheaply, it reverts a deliberate pin, or a newer Renovate PR supersedes it |
| **ask the user** | see "Stop and ask" below |

For a **major**, read the upstream release notes / migration guide linked in the
PR body before deciding, and grep our usage of every API they list as changed
(`graphify query "<package> usage"` first, then `grep -rn` under `src/`).
"Breaking" in the notes but untouched by our code is still a **merge**.

For `Node base image` (digest of `node:*` / distroless): a merge is fine once
the image smoke test and the Trivy image scans are no worse than dev.

### Stop and ask (don't decide alone)

- the fix needs a change to behaviour in `src/core`, `src/adapters` or `src/notifiers`, or more than a handful of files;
- a visual frame differs in a way a person would notice (layout, colour, spacing, a missing element) — not antialiasing or sub-pixel glyph shifts;
- a major of React, Vite, Tailwind, Recharts, Express, zod or better-sqlite3 needs any code change at all;
- the bump touches `engines`, `.nvmrc` or the Node major (should be disabled — if it appears, `renovate.json` drifted);
- a security alert PR is red — report it first, it is time-sensitive.

Present these with the evidence (failing log lines, the frame, the API diff) and keep sweeping the others.

## 3. Fix (fix-then-merge only)

Work on the PR's branch itself so the fix rides in the same PR:

```bash
gh pr checkout <n>
npm ci                                  # exact lockfile, never npm install here
```

Reproduce the failing job locally with the matching command — read the job log
first (`gh run view --job <id> --log-failed`):

| Red job | Local command |
|---|---|
| Typecheck, lint, README parity | `npm run typecheck`, `npm run lint` |
| Server tests / Integration tests | `npm test`, `npm run test:integration` |
| Dashboard tests (Vitest) | `npx vitest run <file>` |
| Build, bundle budget, visual (views) | `npm run build:ui && npm run check:bundle && npm run test:visual` |
| Visual regression (catalog stories) | `npm run build:catalog && npm run test:visual:stories` |

Then follow `writing-code` and `testing-discipline`: the smallest change that
makes the bump work, never weaken a test to make it pass. Visual drift follows
CLAUDE.md "The visual baselines" exactly — **Read every differing PNG** before
agreeing it, `--only=<view>`, never a bare `--update`, baselines in their own
`✅ VISUAL - …` commit with the review in the body.

Commits follow `git-commit-style` (`🐛 UI - …`, `✅ TESTS - …`), no Claude
trailer. Push to the same branch (Renovate stops rebasing an edited branch —
that is expected):

```bash
git push origin HEAD:renovate/<slug>
gh pr checks <n> --watch --interval 10   # run in background; green (modulo dev-baseline reds) before merging
```

## 4. Merge, one at a time

`dev` has no protection, so the gate is you: never merge with a red check that
is green on dev, never `--admin`. Merge **sequentially** — every merge moves
`package-lock.json`, so the next PR usually needs a rebase.

```bash
# untouched Renovate PR (one commit) → squash, like #69
gh pr merge <n> --squash --delete-branch
# PR with our fix commits on top → rebase, keeps them separate, like #70
gh pr merge <n> --rebase --delete-branch
```

Before the next PR, if `mergeable` is `CONFLICTING` or the branch is behind:

- untouched branch: ask Renovate to rebase — tick its checkbox, then wait for the new push and fresh checks:
  ```bash
  BODY=$(mktemp)
  gh pr view <n> --json body -q .body | sed 's/- \[ \] <!-- rebase-check -->/- [x] <!-- rebase-check -->/' > "$BODY"
  gh pr edit <n> --body-file "$BODY" && rm "$BODY"
  ```
- branch with our commits: rebase it ourselves onto `origin/dev`; on a `package-lock.json` conflict never hand-merge it: `git checkout origin/dev -- package-lock.json && npm install --package-lock-only`, `git add` it, `git rebase --continue`; then `git push --force-with-lease origin HEAD:renovate/<slug>`. Force-pushing a renovate branch is fine; never force-push `dev`.

Wait for the rebased PR's checks again before merging it.

## 5. After the merges: dev is green and live

```bash
git switch dev && git pull --ff-only origin dev && npm ci
SHA=$(git rev-parse HEAD)
gh run watch "$(gh run list --commit "$SHA" --workflow ci.yml --event push --json databaseId -q '.[0].databaseId')" --exit-status --interval 10
```

Red on dev after a green PR (two bumps that only break together): fix it on
`dev` straight away, same commit rules, before anything else.

If a merged bump reaches the running instance (dashboard stack, runtime deps,
Node base image), redeploy and prove it live per CLAUDE.md "Every change ships
to the running instance" — all three rungs, screenshot included.

When the main tree is dirty, `docker compose --build` would bake the foreign
edits into the image. Build from a clean `dev` worktree instead, with the same
build arg compose would pass, then recreate without building:

```bash
WCC=$(grep -E '^WITH_CLAUDE_CODE=' .env | cut -d= -f2)
(cd <worktree> && git checkout -q --detach origin/dev && \
  docker build -q --target ui --build-arg WITH_CLAUDE_CODE=${WCC:-false} \
  -t ghcr.io/devmanfre/isitdown:ui-latest .)
docker compose --profile ui up -d --no-build isitdown-ui
```

Rung 2 for a dependency bump has no string of ours to grep: check instead that
the chunks that grew in the bundle diff (e.g. `select-*.js`,
`dropdown-menu-*.js`) are served under the hashes the worktree build emitted.

## Measuring a bundle-budget failure

`check:bundle` red on a dashboard-stack PR is usually dependency growth, not a
regression. Measure before raising the ceiling: build `origin/dev` and the PR
in the same worktree (`npm ci && npm run build:ui && npm run check:bundle`
each), and diff the gzipped size per chunk name (strip the `-<hash>.js`
suffix). Growth confined to the library's chunks with no dashboard file in the
PR diff → raise `BUDGET.js` in `tools/bundle-budget.mjs` by a round step
above the measured total, extend its comment with before/after/delta and
what grew (precedents: `a0d72c1`, `3521fd3`), commit as
`🔨 BUNDLE - raise the JS budget for …`. Growth in our own chunks, or
`jsFirstLoad` over its ceiling → **ask the user**.

A CI job that stops at the bundle budget never reaches the visual step, so
run `npm run test:visual` locally before pushing the budget commit. One frame
moving a handful of cells while its sibling variants match is a flake:
re-run that view with `--only=<view>` (twice) before agreeing anything.

## 6. Clean up branches

`deleteBranchOnMerge` already removed merged heads. What's left:

```bash
git fetch --prune origin
# remote renovate branches with no open PR: orphans of closed/superseded PRs
OPEN=$(gh pr list --author app/renovate --state open --json headRefName -q '.[].headRefName')
for b in $(git branch -r --list 'origin/renovate/*' | sed 's#origin/##'); do
  echo "$OPEN" | grep -qx "$b" || git push origin --delete "$b"
done
# local copies left by gh pr checkout
git branch --list 'renovate/*' | xargs -r git branch -D
git worktree prune
```

A PR you **closed** keeps its branch until deleted — delete it too; Renovate
records the closed version as ignored and won't reopen it. Never delete a
`renovate/*` branch whose PR is still open (a "wait" verdict).

## 7. Report

One table, every PR: number, title, verdict, why, what was fixed (commit SHAs),
and for "wait" the date it unlocks. Then: dev's CI result on the final SHA,
whether the running instance was redeployed, branches deleted, and anything
left for the user under "Stop and ask".

## Common mistakes

- Treating a red check as the PR's fault without comparing it to dev's latest run.
- Merging several PRs in a row without waiting for the rebased ones' fresh checks.
- `npm install` instead of `npm ci` when reproducing — it drifts the lockfile and hides the failure.
- Running tests on the shell's Node 24.
- Agreeing visual baselines by cell count instead of looking at the frame.
- Merging an "ask the user" case because CI went green.
- Deleting the branch of a PR that is only waiting for `stability-days`.
- Touching `main` or running `release-flow` as part of the sweep.
- Building the image from a dirty main tree — the foreign edits ship.
- Raising the bundle budget without the per-chunk diff that shows what grew.
- Stopping the visual check at the first frame that moved instead of re-running it.
