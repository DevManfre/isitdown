---
name: release-flow
description: Ship IsItDown from dev to a published release — push dev, wait for CI, bump the version, mergeclean dev into a release branch and land it on main through a pull request, tag, and wait for the Release workflow to publish the GHCR images and the GitHub release. Use whenever the user asks to release, cut a version, publish a new version, ship to main, merge dev into main, or push a tag.
---

# Release Flow

One release = two CI waits, not four, and both are short. CI runs once on `dev` *with the version already bumped*; `main` then receives the same tree, so its own CI run is a formality the Release workflow waits on by itself (it publishes only once CI's `verify` check on the tagged commit is green, and stops the release otherwise). The one extra wait is the pull request's own `verify` check in step 2, which the `main protection` ruleset requires before the PR can merge. Images and the GitHub release are public and effectively irreversible, so that gate is never skipped — it just isn't babysat by hand twice.

**Primary path: `scripts/release.sh X.Y.Z`.** It runs every step below in order, polls at 10 s, stops on the first failure with the phase named, and prints elapsed time per phase. Run it in the background and read its result — one agent turn instead of one per gate. The sections after "The script" are what each gate means and the manual fallback.

Don't re-run locally what CI is about to run: no `npm run preversion`, no `npm ci && npm test` after the merge. Every check below that replaces a test run proves the code is *identical* to code CI already passed.

Branch model: `main` carries only the product, `dev` carries the product *plus* `.claude/`, `CLAUDE.md`, `.mergeexclude`, `.githooks/`, `scripts/`. Every merge into `main` is a real merge whose second parent is `dev`, with the excluded paths dropped from it — so merges are always `git mergeclean dev`, never `git merge dev`; guard hooks abort a plain merge.

**`main` is the default branch and only moves through a pull request.** GitHub's contribution graph counts a commit only once it reaches the default branch, and `dev`'s commits pushed there by a local merge mostly go uncounted. So the mergeclean merge is made on a throwaway `release/vX.Y.Z` branch and that branch lands on `main` through a PR merged on GitHub — never `git push origin main`. The PR's head cannot be `dev` itself: GitHub's server-side merge has no exclude filter and would carry `.claude/`, `CLAUDE.md` and `scripts/` onto `main`.

- `gh pr merge --merge` only. **`--squash` and `--rebase` are forbidden on `main`**, even though the repo allows them: one collapses `dev`'s commits into a single new one, the other rewrites them, and either way the originals never reach `main` and never count. If the repo ever stops allowing merge commits, stop and tell the user — don't fall back to another mode.
- Never rewrite history that is already pushed (no amend, rebase or force-push of a pushed commit — the `main protection` ruleset blocks non-fast-forward on `main` anyway), and never change the author email in the middle of the work: a commit counts only under an email verified on the account.
- Don't bypass the ruleset with `gh pr merge --admin`: the PR merge waits for its own `verify` check.

## The script

```bash
scripts/release.sh --dry-run X.Y.Z    # prints the mutating commands, changes nothing
scripts/release.sh X.Y.Z              # the release; run it with run_in_background
```

Decide the version first (commits since the last tag: new feature → minor, fixes only → patch). The script is dev-only (`scripts/` is in `.mergeexclude`) and does exactly the manual fallback's steps below, in this order:

preconditions (on `dev`, clean tracked tree, `mergeclean` alias, `gh auth`, `X.Y.Z` greater than the current version, tag and `release/vX.Y.Z` absent) → nvm Node 26 on `PATH` → hand bump of `package.json` + `package-lock.json` → `npm run changelog -- --release X.Y.Z` → `npm run build:ui && npm run screens`, `git add docs/img/screens` (README screenshots, roadmap 14.4) → bump commit → push `dev` → CI run **for that exact SHA** (`gh run list --commit`, never "latest") watched with `--exit-status --interval 10` → `release/vX.Y.Z` from `main`, `git mergeclean dev`, message amend → the two tree checks → push the branch → PR → `gh pr merge --auto --merge --delete-branch` → wait for `MERGED` → `tag-release.yml` run for the merge commit watched to the end → verification of release, four image tags, binary and `.sha256` → back to `dev` → `npm run templates:bump`, its own commit, push `dev` (step 5 below).

Read its output, not its exit code alone: the last lines are the per-phase timings and `vX.Y.Z is published`. On failure it names the phase, leaves the repository exactly where it stopped (it never rolls back, never resolves a conflict, never uses `--admin`) and exits non-zero. Then handle it per "When a gate fails" and the step it names; once fixed, either finish with the manual steps from that point or re-run the script if nothing was pushed yet.

Expected timing: the CI run on `dev` is the long one. The release PR's `verify` and `main`'s CI are expected to finish in **under a minute** each, because a gate job in `ci.yml` recognises a tree that was already verified (another change adds it; this skill does not depend on how it decides) and `release.yml` now builds the images *while* waiting for CI on the tagged commit instead of after. If either takes many minutes, something is off — read the run rather than waiting.

## When a gate fails

- **CI on `dev` red**: fix on `dev`, push, then continue from step 1's wait with a new bump commit only if the version must change; the tag does not exist yet, nothing public happened.
- **`git mergeclean` conflict**: stop. Report the paths and `git diff` of each; leave the merge in progress (`git merge --abort` only if the user says so).
- **Tree check prints a path**: bad merge, never push the branch.
- **PR check red / PR not merging**: read the failing check; never `--admin`, never switch to `--squash`/`--rebase`. If merge commits stop being allowed, stop and tell the user.
- **Release workflow stops at "Wait for CI on the tagged commit"**: `main`'s CI failed, nothing was published but the tag is public. Fix on `dev`, then `git push --delete origin vX.Y.Z && git tag -d vX.Y.Z` before re-releasing.
- **`tag-release` ended without a tag**: tag by hand (step 3).
- **Binary asset missing**: read the `build:sea` step's log; don't re-tag.

## Manual fallback

The same steps by hand, for when the script cannot be used or stopped midway. Each gate's explanation applies to the script as well.

### Preconditions

```bash
git status -sb                          # clean tree, on dev
git config --get alias.mergeclean       # empty → scripts/setup-hooks.sh (from dev, once per clone)
gh auth status                          # gh must be logged in for the run gates
```

Decide the version from the commits since the last tag: new feature → minor, fixes only → patch.

**A major (`X.0.0`) only:** recheck `docs/comparison.md` and its `.it.md` twin first — every price, count, licence and release date against the linked source — and move its "Last checked" date (roadmap 14.2). Commit that on `dev` before the bump; a stale comparison is worse than none.

### 1. Bump the version by hand, then push dev once

Bump *before* pushing, so the one CI run on `dev` covers the commit that ships. `npm version` is broken in this repo: it fails after already writing the bumped version, so a retry double-bumps. Never run it. Patch both files:

```bash
npm pkg set version=X.Y.Z
node -e 'const fs=require("fs"),p="package-lock.json",j=JSON.parse(fs.readFileSync(p,"utf8"));j.version="X.Y.Z";if(j.packages&&j.packages[""])j.packages[""].version="X.Y.Z";fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
npm run changelog -- --release X.Y.Z    # CHANGELOG.md gains the vX.Y.Z section, dated today
npm run build:ui && npm run screens && git add docs/img/screens   # README screenshots (14.4); unchanged UI = no diff
git commit -am "🔖 RELEASE - bump the version to X.Y.Z"
git push origin dev:dev
SHA=$(git rev-parse HEAD)
RUN=$(gh run list --commit "$SHA" --workflow ci.yml --event push --json databaseId -q '.[0].databaseId')   # may need a few seconds to appear
gh run watch "$RUN" --exit-status --interval 10
```

`--exit-status` is the gate — a non-zero exit means stop and fix, never continue. Look the run up by commit SHA, not "latest". Run the watch in the background (`run_in_background`) and prepare step 2's commands meanwhile; nothing on `main` is pushed until it is green. If a botched attempt left a wrong version: `git checkout -- package.json package-lock.json`.

### 2. Merge into main through a pull request

Make the mergeclean merge on a release branch cut from `main`:

```bash
git switch main && git pull --ff-only origin main
git switch -c release/vX.Y.Z
git mergeclean dev
```

**A conflict means stop.** `main`'s merges all have `dev` as their second parent, so the merge base is the previous release and the only expected collisions are the excluded paths, which mergeclean resolves by itself. Anything it prints under "conflicts left for you to resolve" is unexpected: don't resolve it on your own initiative — report the paths and `git diff` of each to the user, and leave the merge in progress (`git merge --abort` only if they say so).

When the merge commits cleanly, fix its message (the alias names it after the current branch, `RELEASE/VX.Y.Z`) — it is not pushed yet, so this is not a rewrite of pushed history:

```bash
git commit --amend -m "🔀 MAIN - merge dev without the excluded local paths"
```

Prove the merge is sound by comparing trees, not by re-running the suite: the release branch must equal `dev` except for the excluded paths, which means it is the very code CI just passed.

```bash
git diff --name-only dev HEAD | grep -vE '^(\.claude/|CLAUDE\.md$|\.githooks/|scripts/|\.mergeexclude$)'   # must print nothing
ls -a | grep -E '^\.claude|^CLAUDE.md|^\.githooks|^scripts|^\.mergeexclude'  # must print nothing
```

Any path the first `grep` prints is a bad merge — stop and report it, never push it.

Push the branch under an explicit name, open the PR, enable auto-merge (the repo allows it), and GitHub merges with a merge commit as soon as the `verify` check the `main protection` ruleset requires is green:

```bash
SKIP_VISUAL=1 git push origin release/vX.Y.Z:release/vX.Y.Z
gh pr create --base main --head release/vX.Y.Z \
  --title "🔀 MAIN - release vX.Y.Z" \
  --body "Merge dev into main for vX.Y.Z, without the excluded local paths."
PR=$(gh pr view release/vX.Y.Z --json number -q .number)
gh pr merge "$PR" --auto --merge --delete-branch \
  --subject "🔀 MAIN - merge release vX.Y.Z (#$PR)" --body ""
until [ "$(gh pr view "$PR" --json state -q .state)" = MERGED ]; do sleep 10; done   # abort if CLOSED
git switch main && git pull --ff-only origin main
```

`SKIP_VISUAL=1` because the pre-push hook would rebuild and screenshot a tree whose baselines CI has just checked on `dev`. Auto-merge replaces the old `gh pr checks --watch` followed by a manual merge: one command, and the wait is the poll. A failing check means stop, not `--admin`. The PR title and the merge subject follow `git-commit-style`; the body carries no Claude attribution. The merge itself pushes `main`, so there is no separate `git push origin main`; `--delete-branch` removes the release branch on both sides, and the `pull` brings the merge commit down for the tag. Don't wait for `main`'s CI here: step 3's workflow waits for it.

### 3. Gate on the Release workflow

The merge tags the release: `tag-release.yml` runs on the `main` push, sees the new `package.json` version, creates `vX.Y.Z` on the merge commit and calls `release.yml` with it. Don't push the tag yourself — watch that run:

```bash
MAIN_SHA=$(git rev-parse HEAD)
gh run watch "$(gh run list --commit "$MAIN_SHA" --workflow tag-release.yml --json databaseId -q '.[0].databaseId')" --exit-status --interval 10
```

If its `tag` job ended without creating the tag (the log says why: tag already there, version unchanged), tag by hand and watch the Release workflow instead:

```bash
git tag -a vX.Y.Z origin/main -m "🔖 RELEASE - vX.Y.Z"
git push origin vX.Y.Z
gh run watch "$(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId')" --exit-status --interval 10
```

The workflow runs three jobs in parallel: `wait-ci` waits for CI's `verify` check on the tagged commit (that is the `push` run on `main` that the PR merge triggered, usually still going), `build` checks the tag against `package.json` and pushes both editions multi-arch by digest with no tag, and `assets` builds the single-file binary and the release notes. Only `publish`, which needs all three, signs the digests with cosign, puts the four tags on them and creates the GitHub release. Run the watch in the background too.

If `wait-ci` fails, `main`'s CI failed: nothing was tagged, signed or released (the untagged images `build` pushed are unreachable orphans), but the git tag is public. Read the CI log, fix on `dev`, and delete the tag before re-releasing: `git push --delete origin vX.Y.Z && git tag -d vX.Y.Z`.

### 4. Prove the release is published

```bash
gh release view vX.Y.Z --json tagName,isDraft,url
for t in light-vX.Y.Z ui-vX.Y.Z light-latest ui-latest; do
  printf '%-16s ' "$t"; docker manifest inspect ghcr.io/devmanfre/isitdown:$t >/dev/null 2>&1 && echo OK || echo FAIL
done
```

Image tags are `light-v1.3.0` / `ui-v1.3.0` — with the `v`, unlike the bare version in `package.json`.

The release also carries the single-file Light edition (roadmap 6.7), built by
the same workflow and attached to the GitHub release:

```bash
gh release view vX.Y.Z --json assets --jq '.assets[].name'
# expect isitdown-light-vX.Y.Z-linux-x64, two .deb and two .rpm (amd64/arm64), each with its .sha256
```

A release with no binary can no longer happen: if the `assets` job (`npm run build:sea`) fails, `publish` never runs and nothing is tagged or released. Read that job's log rather than re-tagging.

### 5. Move the store templates

The release is already public here: a failure in this step is not a failed release, so rerun only this.

```bash
git switch dev
npm run templates:bump -- X.Y.Z    # CasaOS, Umbrel, TrueNAS, Dokploy, CapRover: version and digest
git commit -m "⬆️ DEPLOY - point the store templates at vX.Y.Z" -- deploy
git push origin dev:dev
```

It cannot go in the bump commit: Umbrel and TrueNAS pin the image's digest, which exists only once the image is pushed. The commit reaches `main` with the next release. The stores keep their own copies: once a template is accepted there, that copy needs its own PR.

### Quick reference

| Gate | Command | Green means |
|---|---|---|
| dev CI (after bump) | `gh run watch <id> --exit-status` | the commit that ships compiles, tests pass |
| Merge | `git diff --name-only dev HEAD` filtered | the release branch is the tree CI just passed |
| PR | `gh pr merge <n> --auto --merge` + poll `state` | the ruleset let the PR merge |
| Release | `gh run watch <id> --exit-status` | `main`'s CI green, images pushed, release created |
| Published | `gh release view` + `docker manifest inspect` | operators can pull it |

## Common mistakes

- Skipping `npm run changelog -- --release X.Y.Z` before the bump commit, or editing `CHANGELOG.md` by hand — it is generated, and the next release would silently drop the edit.
- Reporting a release as published without checking the binary asset as well as the two image tags.
- Pushing the release branch when the tree comparison printed a path — that is the one case where `main` would not be the code CI passed.
- `git push origin main`, or `gh pr create --head dev` — the first keeps `dev`'s commits off the contribution graph, the second carries the excluded paths onto `main`.
- `gh pr merge --squash` / `--rebase`, or `--admin` to skip the PR's `verify` check.
- Re-running `npm test` / `preversion` locally "to be safe" — CI runs a superset of it a minute later; this is what made a release take half an hour.
- Running `npm version` — see step 1.
- `git merge dev` on `main` — the guard hook aborts it; use `git mergeclean dev`.
- Resolving a mergeclean conflict on your own — stop and report it.
- Leaving the alias's `RELEASE/VX.Y.Z` message on the merge commit.
- Editing `.claude/`, `CLAUDE.md`, or `scripts/` while on `main` — they exist only on `dev`.
- Adding a Claude co-author trailer to any of these commits — banned; see `git-commit-style`.
- Taking "the latest run" instead of the run for the exact commit SHA — right after a push it is the previous commit's run.
- Merging the PR by hand after `gh pr checks --watch`; use `--auto --merge` and poll for `MERGED`.
- Watching with `--interval 30`: 10 s is the convention now.
