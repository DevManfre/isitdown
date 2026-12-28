#!/usr/bin/env bash
#
# release.sh — ship dev to a published release, following the release-flow
# skill step by step and stopping on the first failure.
#
#   scripts/release.sh [--dry-run] X.Y.Z
#
# Dev-only: scripts/ is in .mergeexclude, so this never reaches main.
# Nothing is committed, pushed or merged by anything but the steps below.
# --dry-run prints the mutating commands instead of running them; read-only
# commands (git status, gh auth status, ...) still run, and a failed
# precondition is then only a warning.
#
set -euo pipefail

DRY=0
VERSION=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "release.sh: unknown option $arg" >&2; exit 2 ;;
    *) [ -z "$VERSION" ] || { echo "release.sh: more than one version given" >&2; exit 2; }
       VERSION="$arg" ;;
  esac
done
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: scripts/release.sh [--dry-run] X.Y.Z" >&2
  exit 2
fi

TAG="v$VERSION"
BRANCH="release/$TAG"
IMAGE="ghcr.io/devmanfre/isitdown"
POLL=10               # seconds between polls and between gh run watch refreshes
RUN_APPEAR_TIMEOUT=180
PR_MERGE_TIMEOUT=900

cd "$(git rev-parse --show-toplevel)"

# --- reporting -------------------------------------------------------------
START=$SECONDS
PHASE_START=$SECONDS
PHASE=""
TIMINGS=()

fmt() { printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); }

phase() {
  phase_end
  PHASE="$1"
  PHASE_START=$SECONDS
  printf '\n==> %s\n' "$PHASE"
}

phase_end() {
  if [ -n "$PHASE" ]; then
    TIMINGS+=("$(printf '%-34s %s' "$PHASE" "$(fmt $((SECONDS - PHASE_START)))")")
  fi
  PHASE=""
}

fail() {
  echo >&2
  echo "release.sh: FAILED during '${PHASE:-setup}': $*" >&2
  echo "release.sh: state left as-is on branch $(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?'); nothing was rolled back." >&2
  exit 1
}

# A precondition: fatal for a real run, a warning for --dry-run.
need() {
  if [ "$DRY" -eq 1 ]; then echo "  (dry-run) warning: $*" >&2; else fail "$*"; fi
}

# Run a mutating command, or only print it under --dry-run.
run() {
  if [ "$DRY" -eq 1 ]; then
    printf '  [dry-run] %s\n' "$*"
  else
    printf '  + %s\n' "$*"
    "$@" || fail "command failed: $*"
  fi
}

# Poll CMD (a function name) until it prints something; echo that.
wait_for() {
  local what="$1" timeout="$2" fn="$3" out="" waited=0
  while :; do
    out=$("$fn" 2>/dev/null || true)
    if [ -n "$out" ]; then printf '%s' "$out"; return 0; fi
    [ "$waited" -lt "$timeout" ] || fail "timed out after ${timeout}s waiting for $what"
    sleep "$POLL"
    waited=$((waited + POLL))
  done
}

# --- 0. preconditions ------------------------------------------------------
phase "preconditions"

[ "$(git rev-parse --abbrev-ref HEAD)" = dev ] || need "not on dev"
[ -z "$(git status --porcelain --untracked-files=no)" ] || need "working tree is not clean (commit or stash first)"
[ -n "$(git config --get alias.mergeclean)" ] || need "git alias 'mergeclean' missing: run scripts/setup-hooks.sh from dev"
gh auth status >/dev/null 2>&1 || need "gh is not logged in (gh auth login)"

CURRENT=$(node -p 'require("./package.json").version' 2>/dev/null || jq -r .version package.json)
if [ "$(printf '%s\n%s\n' "$CURRENT" "$VERSION" | sort -V | tail -1)" != "$VERSION" ] || [ "$CURRENT" = "$VERSION" ]; then
  need "$VERSION is not greater than the current version $CURRENT"
fi
if [ -n "$(git tag -l "$TAG")" ] || git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null 2>&1; then
  need "tag $TAG already exists"
fi
if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1 || [ -n "$(git branch --list "$BRANCH")" ]; then
  need "branch $BRANCH already exists"
fi
echo "  releasing $CURRENT -> $VERSION"

# Node 26 from nvm (the shell default may be older).
NODE26=$(find "${NVM_DIR:-$HOME/.nvm}/versions/node" -maxdepth 1 -name 'v26.*' 2>/dev/null | sort -V | tail -1 || true)
if [ -n "$NODE26" ]; then
  export PATH="$NODE26/bin:$PATH"
  echo "  node: $(node -v) (nvm)"
else
  echo "  node: $(node -v 2>/dev/null || echo none) (no nvm Node 26 found)"
fi

# --- 1. bump, changelog, commit, push dev ----------------------------------
phase "bump version and changelog"
if [ "$DRY" -eq 1 ]; then
  printf '  [dry-run] npm pkg set version=%s\n' "$VERSION"
  printf '  [dry-run] node -e <patch package-lock.json version to %s>\n' "$VERSION"
else
  npm pkg set version="$VERSION" || fail "npm pkg set version"
  NEW="$VERSION" node -e 'const fs=require("fs"),p="package-lock.json",v=process.env.NEW,j=JSON.parse(fs.readFileSync(p,"utf8"));j.version=v;if(j.packages&&j.packages[""])j.packages[""].version=v;fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")' \
    || fail "patching package-lock.json"
fi
run npm run changelog -- --release "$VERSION"
# Roadmap 14.4: the README's screenshots, redrawn from this tree. Byte-identical
# when the dashboard did not move, so the bump commit carries only real changes.
# A new file is staged by hand: `commit -a` below only picks up tracked ones.
run npm run build:ui
run npm run screens
run git add docs/img/screens

phase "commit and push dev"
run git commit -a -m "🔖 RELEASE - bump the version to $VERSION"
run git push origin dev:dev
if [ "$DRY" -eq 1 ]; then SHA="<dev-sha>"; else SHA=$(git rev-parse HEAD); fi
echo "  dev SHA: $SHA"

# --- 2. CI on dev ----------------------------------------------------------
phase "CI on dev"
if [ "$DRY" -eq 1 ]; then
  printf '  [dry-run] gh run list --commit %s --workflow ci.yml  (poll until the run appears)\n' "$SHA"
  printf '  [dry-run] gh run watch <run-id> --exit-status --interval %s\n' "$POLL"
else
  ci_run() { gh run list --commit "$SHA" --workflow ci.yml --event push --json databaseId -q '.[0].databaseId'; }
  RUN=$(wait_for "the CI run for $SHA" "$RUN_APPEAR_TIMEOUT" ci_run)
  echo "  CI run $RUN"
  gh run watch "$RUN" --exit-status --interval "$POLL" || fail "CI on dev failed (run $RUN): fix on dev, then re-run; the bump commit is already pushed"
fi

# --- 3. release branch via mergeclean --------------------------------------
phase "mergeclean dev into $BRANCH"
run git switch main
run git pull --ff-only origin main
run git switch -c "$BRANCH"
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] git mergeclean dev"
  echo "  [dry-run] git commit --amend -m '🔀 MAIN - merge dev without the excluded local paths'"
else
  if ! git mergeclean dev; then
    echo "release.sh: mergeclean stopped (unexpected conflict?). Merge left in progress on $BRANCH." >&2
    echo "release.sh: report the conflicting paths and 'git diff' of each; do not resolve on your own." >&2
    fail "git mergeclean dev"
  fi
  git rev-parse --verify --quiet HEAD^2 >/dev/null || fail "mergeclean produced no merge commit (nothing to merge?)"
  git commit --amend -m "🔀 MAIN - merge dev without the excluded local paths" >/dev/null \
    || fail "amending the merge message"
fi

phase "tree checks"
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] git diff --name-only dev HEAD | grep -vE '^(\\.claude/|CLAUDE\\.md\$|\\.githooks/|scripts/|\\.mergeexclude\$)'   # must print nothing"
  echo "  [dry-run] ls -a | grep -E '^\\.claude|^CLAUDE.md|^\\.githooks|^scripts|^\\.mergeexclude'   # must print nothing"
else
  BAD=$(git diff --name-only dev HEAD | grep -vE '^(\.claude/|CLAUDE\.md$|\.githooks/|scripts/|\.mergeexclude$)' || true)
  [ -z "$BAD" ] || fail "release branch differs from dev outside the excluded paths (bad merge, never push):
$BAD"
  LEAK=$(find . -maxdepth 1 \( -name '.claude*' -o -name CLAUDE.md -o -name '.githooks*' -o -name 'scripts*' -o -name '.mergeexclude*' \) | sed 's|^\./||')
  [ -z "$LEAK" ] || fail "excluded paths present on the release branch:
$LEAK"
  echo "  release branch equals dev outside the excluded paths"
fi

# --- 4. PR, auto-merge -----------------------------------------------------
phase "push branch and open the pull request"
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] SKIP_VISUAL=1 git push origin $BRANCH:$BRANCH"
else
  echo "  + SKIP_VISUAL=1 git push origin $BRANCH:$BRANCH"
  SKIP_VISUAL=1 git push origin "$BRANCH:$BRANCH" || fail "pushing $BRANCH"
fi
run gh pr create --base main --head "$BRANCH" \
  --title "🔀 MAIN - release $TAG" \
  --body "Merge dev into main for $TAG, without the excluded local paths."
if [ "$DRY" -eq 1 ]; then
  PR="<pr>"
else
  PR=$(gh pr view "$BRANCH" --json number -q .number) || fail "reading the PR number"
fi
run gh pr merge "$BRANCH" --auto --merge --delete-branch \
  --subject "🔀 MAIN - merge release $TAG (#$PR)" --body ""

phase "wait for the PR to merge"
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] poll 'gh pr view $PR --json state' every ${POLL}s (timeout ${PR_MERGE_TIMEOUT}s) until MERGED"
else
  waited=0
  while :; do
    state=$(gh pr view "$PR" --json state -q .state 2>/dev/null || echo UNKNOWN)
    case "$state" in
      MERGED) break ;;
      CLOSED) fail "PR #$PR was closed without merging" ;;
    esac
    [ "$waited" -lt "$PR_MERGE_TIMEOUT" ] || fail "PR #$PR not merged after ${PR_MERGE_TIMEOUT}s (state $state): check 'gh pr checks $PR'; never use --admin"
    sleep "$POLL"
    waited=$((waited + POLL))
  done
  echo "  PR #$PR merged"
fi

# --- 5. tag-release / release workflow -------------------------------------
phase "Release workflow"
run git switch main
run git pull --ff-only origin main
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] gh run list --commit <main-sha> --workflow tag-release.yml  (poll until the run appears)"
  echo "  [dry-run] gh run watch <run-id> --exit-status --interval $POLL"
else
  MAIN_SHA=$(git rev-parse HEAD)
  echo "  main SHA: $MAIN_SHA"
  tag_run() { gh run list --commit "$MAIN_SHA" --workflow tag-release.yml --json databaseId -q '.[0].databaseId'; }
  RUN=$(wait_for "the tag-release run for $MAIN_SHA" "$RUN_APPEAR_TIMEOUT" tag_run)
  echo "  tag-release run $RUN"
  gh run watch "$RUN" --exit-status --interval "$POLL" || fail "tag-release/Release failed (run $RUN). If it stopped at 'Wait for CI on the tagged commit', main's CI failed: fix on dev, then delete the public tag: git push --delete origin $TAG && git tag -d $TAG"
fi

# --- 6. verify -------------------------------------------------------------
phase "verify the release"
if [ "$DRY" -eq 1 ]; then
  echo "  [dry-run] gh release view $TAG --json tagName,isDraft,url"
  for t in "light-$TAG" "ui-$TAG" light-latest ui-latest; do
    echo "  [dry-run] docker manifest inspect $IMAGE:$t"
  done
  echo "  [dry-run] gh release view $TAG --json assets  (expect isitdown-light-$TAG-linux-x64 and .sha256)"
else
  gh release view "$TAG" --json tagName,isDraft,url || fail "no GitHub release for $TAG (if tag-release created no tag, tag by hand: see the release-flow skill)"
  [ "$(gh release view "$TAG" --json isDraft -q .isDraft)" = false ] || fail "release $TAG is still a draft"
  missing=0
  for t in "light-$TAG" "ui-$TAG" light-latest ui-latest; do
    printf '  %-16s ' "$t"
    if docker manifest inspect "$IMAGE:$t" >/dev/null 2>&1; then echo OK; else echo FAIL; missing=1; fi
  done
  [ "$missing" -eq 0 ] || fail "an image tag is not published"
  assets=$(gh release view "$TAG" --json assets --jq '.assets[].name')
  for a in "isitdown-light-$TAG-linux-x64" "isitdown-light-$TAG-linux-x64.sha256"; do
    printf '  %-48s ' "$a"
    if printf '%s\n' "$assets" | grep -qxF "$a"; then echo OK; else echo FAIL; missing=1; fi
  done
  [ "$missing" -eq 0 ] || fail "binary asset or checksum missing (npm run build:sea failed on the runner? read that step's log)"
fi

run git switch dev

# --- 7. store templates ----------------------------------------------------
# Only now: Umbrel and TrueNAS pin the image's digest, which did not exist
# before the release. Reaches main with the next one.
phase "store templates"
run npm run templates:bump -- "$VERSION"
if [ "$DRY" -eq 1 ] || ! git diff --quiet -- deploy; then
  run git commit -m "⬆️ DEPLOY - point the store templates at $TAG" -- deploy
  run git push origin dev:dev
fi
phase_end

printf '\n==> timings\n'
printf '  %s\n' "${TIMINGS[@]}"
printf '  %-34s %s\n' "TOTAL" "$(fmt $((SECONDS - START)))"
if [ "$DRY" -eq 1 ]; then echo "  (dry run: nothing was changed)"; else echo "  $TAG is published"; fi
