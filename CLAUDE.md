# CLAUDE.md

Guidance for Claude (and Claude Code) when working in this repository. See `README.md` for the full product/technical specification — this file focuses on *how to work in the codebase day to day*.

## Project summary

IsItDown is a Dockerized service that polls the public status pages of third-party providers (GitHub, Anthropic, Cloudflare, etc.) and sends a notification when their status changes. It ships as two editions from the same codebase:

- **Light**: polling + notifications only, config via `config.yml`, no HTTP server. Image: `ghcr.io/devmanfre/isitdown:light-latest`.
- **UI**: adds a local web dashboard (status grid, uptime charts, incident timeline) and runtime configuration via SQLite instead of a static file. Image: `ghcr.io/devmanfre/isitdown:ui-latest`.

Full architecture, data flow, and rationale live in the manual: `README.md` is the landing page (what it is, how to start it), and `docs/` carries one file per section — `configuration.md`, `docker.md`, `verifying.md`, `api.md`, `how-it-works.md`, `theming.md`, `development.md` (roadmap 7.5), `security.md` (the threat model, roadmap 9.7). Each has an `.it.md` twin beside it. Read the relevant page before making structural changes.

## Repo layout (source of truth)

```
src/core/       shared engine: poller, diff engine, state-store interface — edition-agnostic, never import edition-specific code here
src/adapters/   per-provider status parsers (statuspage.io generic adapter + custom ones)
src/notifiers/  per-channel notification senders (telegram, webhook, ...)
src/light/      Light edition entrypoint, file-based config loader, file state store
src/ui/         UI edition entrypoint, Express server, SQLite state store, dashboard routes
src/ui/web/     React dashboard: Vite, shadcn/ui, Recharts — bundled into dist/ui/public
src/outpost/    Outpost entrypoint (roadmap 1.7) — a stateless `POST /probe` server that runs one probe for a remote poller; core + adapters only, ships in the Light image
src/cli/        Terminal client entrypoint (`isitdown watch`, roadmap 17.7; `isitdown tui`, roadmap 12.4; `isitdown discover`, roadmap 2.3; `isitdown import`, roadmap 2.4) — `watch` is a read-only HTTP client for the UI edition's API, `discover` and `import` read local files through src/adapters (catalog + discover.ts, import/); never imports src/ui itself, only its response shapes (validated with zod like any other external input)
design/         Claude Design exports/prototypes for the UI dashboard (source of truth for visual direction before implementation) — git-ignored, so present on disk only
```

**Golden rule**: `src/core`, `src/adapters`, and `src/notifiers` must stay edition-agnostic. If you're tempted to `import` something from `src/light` or `src/ui` into one of those folders, stop — that logic belongs in the edition layer instead, wired in through the shared interfaces (`StateStore`, `Notifier`, `Adapter`).

## Build & run

```bash
npm run build:light && node dist/light/index.js     # Light edition, local
npm run build:ui && node dist/ui/server.js          # UI edition, local

docker compose --profile light up -d --build        # Light edition, container
docker compose --profile ui up -d --build           # UI edition, container

npm run build:sea && ./dist/sea/isitdown-light      # Light edition, one file, no Node install (roadmap 6.7)

npm run build:cli && node dist/cli/index.js watch --url http://localhost:3000   # Terminal client, local (roadmap 17.7)

npm run dev:docker                                  # UI edition, container, rebuild-on-save
npm run dev:ui                                      # UI edition, local, HMR on :5173
npm run fake-provider                               # a status page to break by hand on :4010 (roadmap 13.11)
# component catalog: every component in every state, on :5173/__catalog/ while dev:ui runs (roadmap 13.9)
```

`dev:docker` and `dev:ui` both run the UI edition straight from the source tree,
but they put the dashboard on different ports, and mixing them up is the
easiest way to stare at a stale page:

- `npm run dev:ui` (local) runs the Express server on **:3000** via Node 26's
  load-time type stripping (`node --watch` restarts it on a `.ts` change) *and*
  a Vite dev server on **:5173** with HMR, which proxies `/status`, `/config`,
  … back to :3000. The dashboard itself lives on **`http://localhost:5173`**
  — a CSS/JS/locale edit shows up there via HMR with no reload at all; :3000
  serves only the API plus whatever static bundle happens to be in
  `dist/ui/public`, which is not kept in sync.
- `npm run dev:docker` (container) has no Vite dev server: the `dev` build
  stage runs `vite build --watch`, which rewrites `dist/ui/public` on every
  save, and the same Express server serves that rebuilt bundle from
  **`http://localhost:3000`**. Reload 3000 after an edit; there is nothing on
  5173 in this mode.

Type stripping does *not* type-check — `npm run typecheck` and a real
`--build` before shipping still matter either way.

## Every change ships to the running instance

The dashboard is served out of `dist/ui/public` and the container mounts no
source directory, so an edit under `src/` changes nothing the operator can see
until it is rebuilt. A change is therefore not done when the file is saved —
it is done when the running instance shows it. Every time:

1. Find how it is running: `docker ps --filter name=isitdown`, otherwise a local
   `node dist/…` process. `docker inspect -f '{{.Config.Image}}' isitdown-ui`
   says which mode — `ghcr.io/devmanfre/isitdown:ui-latest` is a built image
   (`isitdown:ui` for one built before the GHCR rename), `isitdown:dev` is
   `dev:docker`'s override image (see Build & run). `docker inspect -f
   '{{.Config.Cmd}}' isitdown-ui` corroborates: `node dist/ui/server.js` for a
   built image, a `vite build --watch & … node --watch src/ui/server.ts` shell
   command for dev mode.
2. Redeploy that same way — container: `docker compose --profile ui up -d --build`;
   local: `npm run build:ui`, then restart the process. In dev mode there is
   nothing to redeploy: the edit is already live (HMR for `dev:ui`, rebuild-on-
   save for `dev:docker` — see Build & run for which port), so go straight to
   step 3.
3. Prove it is live before reporting, don't assume — and don't stop at
   fetching HTML: the entry script's filename is content-hashed on every
   build, so `index.html` can look perfect while the bundle it points at 404s
   and no JavaScript ever runs. Worse, a 200 on that asset only proves *some*
   bundle resolves — a stale redeploy (forgot `--build`, or an older image
   still running) serves yesterday's code with a perfectly valid 200. Climb
   three rungs, each proving something the one below it doesn't:

   ```bash
   # Rung 1 — existence: the hashed asset resolves at all
   ASSET=$(curl -s localhost:3000/ | grep -o '[^"]*assets/index-[A-Za-z0-9_-]*\.js')
   curl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/${ASSET#./}"      # 200, not 404

   # Rung 2 — content: the bundle being served is *this* build, not a stale one
   curl -s "localhost:3000/${ASSET#./}" | grep -c 'the-string-you-just-added'  # >0

   # Rung 2, CSS — same idea for a style change: pick a token you just added or
   # changed, e.g. a colour variable
   CSS=$(curl -s localhost:3000/ | grep -o '[^"]*assets/index-[A-Za-z0-9_-]*\.css')
   curl -s "localhost:3000/${CSS#./}" | grep -c -- '--color-surface'           # >0
   ```

   Rung 1 proves an asset resolves. Rung 2 proves your specific edit is inside
   the bytes being served right now. Neither proves the app actually renders —
   a syntax error deep in a component tree still 200s and still contains the
   string. So climb a third rung: look at the rendered page, not its source.
   A headless browser is available with no setup: Playwright isn't a project
   dependency, but its Chromium build is already cached, so `npx --yes
   playwright@1.65.1 screenshot --wait-for-timeout 3000 <url> <file>` renders
   a real page (the package can't be `import`ed from a script — use the CLI).
   Pin the version, never `@latest`: each Playwright release wants its own
   Chromium revision, and a new one fails with "Executable doesn't exist"
   until it is downloaded. 1.65.1 matches the cached
   `chromium_headless_shell-1255`; `ls ~/.cache/ms-playwright` shows which
   revisions are there. Only this rung
   proves the app boots — the earlier two just prove the bytes are right.
   Confirm container health too: `docker compose ps` should say `healthy`.
4. Say what to reload — `http://localhost:3000` (or `:5173` in local dev
   mode), hard refresh (Ctrl+Shift+R) after a CSS/JS change.

**The general rule: for anything with rendered output, look at the page, not
at its HTML source.** Grepping served markup for a string proves delivery,
never that the app booted — this port hit that false positive on the "prove
it live" step itself before a real browser check caught it.

Holds for anything the operator can look at: CSS, dashboard JS/JSX, HTML,
locales, routes, notifier text. Never leave "now run the build yourself" as
the last step.

## Testing

```bash
npm test                 # unit tests: node:test (*.test.ts — adapters, diff engine, poller,
                          # scheduler, stores, API) and Vitest (*.test.tsx — dashboard
                          # components/hooks, since JSX needs a real transform)
npm run coverage         # the same two suites under a coverage floor (server 95/90/93,
                          # dashboard 90 on all four) — CI runs this instead of `npm test`
npm run test:integration # end to end: *.itest.ts — fake provider and webhook receiver
npm run check:quarantine # test/quarantine.json: an expired entry fails CI (roadmap 13.6)
npm run check:complexity # config keys, env vars, targets, adapters, channels against their
                          # ceilings — CI warns, never fails; raise one in its own commit (16.5)
npm run typecheck        # tsc -p tsconfig.json (server + core) and
                          # tsc -p tsconfig.web.json (dashboard React tree)
npm run check:bundle     # the built dashboard against its gzipped budget (needs build:ui)
npm run check:latency    # every API route's p95 on a synthetic 200-provider fleet against
                          # tools/latency-budget.mjs — CI runs it in its own job (8.2)
npm run test:visual      # every view, both themes, both locales, against
                          # test/visual/baseline/ (needs a fresh build:ui)
npm run test:visual:stories # every component-catalog story, clipped to the component,
                          # against test/visual/baseline/stories/ (needs build:catalog)
```

Requires Node 26 (`.nvmrc`); `npm install` refuses an older one.

- New adapters need fixture JSON files under `test/fixtures/<provider>/` — never hit a live provider endpoint in tests.
- New diff-engine behavior needs a table-driven test case added to the existing suite (no change / status change / new incident / incident resolved).

### The visual baselines

CI runs `test:visual`, so a UI change that shifts any pixel fails the `verify`
job until its baselines are agreed. Don't wait for that: the `pre-push` hook
(installed by `scripts/setup-hooks.sh`) rebuilds and compares whenever the
pushed commits touch `src/ui`, `tools/visual` or `test/visual`, so the drift
surfaces before it reaches CI. `SKIP_VISUAL=1 git push` skips it.

When frames differ, the loop is always: **look at the frame, then agree it** —

```bash
npm run build:ui && npm run test:visual        # what moved
# open each test/visual/current/<view>-<theme>-<locale>.png it lists
node tools/visual-regression.mjs --only=settings --update   # agree that view
```

- **Look at every frame you agree**, with the Read tool on the PNG — not at
  the cell count. The count says something moved, never whether it should
  have.
- **A chart view's frame can differ between an `--only` update and a check
  run.** `--only=<view> --update` renders that view alone, in a fresh browser;
  a check run reaches it after the others. For History that is worth ~30 cells
  in the trend chart's axis labels, so agreeing it with `--only` leaves the
  check failing forever. When that happens, agree the frame the check run
  produced instead: `cp test/visual/current/<frame>.png test/visual/baseline/`
  — after looking at it, like any other baseline.
- **Never `--update` with no `--only`.** It rewrites every frame, including
  views you never touched, and a single bad capture then *is* the baseline —
  which has happened: a half-rendered Overview, missing a provider tile and an
  uptime row, was agreed that way and had to be reverted by hand.
- The harness renders with the browser resolving every host but the loopback to
  nothing (see `tools/visual/chrome.mjs`), because the provider tiles ask each
  provider's domain and then DuckDuckGo for a favicon. Keep it that way: a
  baseline that contains third-party bytes breaks when someone else's icon
  changes, and it made the Overview shot flap between two stable images.
- Baselines belong in their own commit (`✅ VISUAL - …`), separate from the
  change that moved them, with the review in the body.

## Conventions

- **Remove before you add** (roadmap 16.6). Every new Linear issue in this project, and every PR, says **what it simplifies or removes** — or states plainly that it adds complexity (a config key, env var, setting, screen, dependency, concept) and why that is worth it. Write the section as "Complessità: cosa toglie / cosa aggiunge" in the issue description. It forbids nothing; it makes each addition a choice. Numbers to argue with: `node tools/complexity-inventory.mjs` (`docs/development.md` §9.8); a change that grows one of the budgeted counts raises its ceiling in `tools/complexity-budget.mjs` in a separate commit, with the reason and the Linear issue.

- TypeScript, strict mode. Validate all external config/API input with `zod` — never trust a provider's JSON shape blindly, even for the "standard" Statuspage format.
- One adapter = one file under `src/adapters/`, implementing the shared `Adapter` interface and returning a `NormalizedStatus`.
- One notifier = one file under `src/notifiers/`, implementing `send(payload): Promise<void>`. Keep formatting logic (emoji, message layout) inside the notifier, not in the diff engine.
- Never add notification-sending logic outside the Diff Engine → Notifier path. If a change "should" trigger a message, it must go through `diffEngine`, not be fired ad hoc from a route handler or the poller.
- Any string a human reads (dashboard label, notification text, status name) is a key in an i18n catalog, written in English first — never a literal in code, never typed in Italian. In the dashboard the key is resolved through `useTranslation()` (react-i18next); catalogs live in `src/ui/web/locales/`. See the `i18n-strings` skill.
- A shadcn primitive under `src/ui/web/components/ui/` exists for most dashboard surfaces (button, card, dialog, select, table, chart, …) — use it; don't hand-write a new component-level CSS class. See the `shadcn-components` skill before running the CLI.
- Chart colours are never a literal or a runtime-built token name — they come from `src/ui/web/lib/chartConfig.ts`, which resolves them to the semantic variables declared in `tokens.css`.
- Secrets (bot tokens, webhook URLs) come from environment variables only — never hardcoded, never committed, not even in `config.example.yml`.
- UI edition: any new dashboard screen or chart should be prototyped in `design/` (Claude Design) first; only implement in `src/ui/web` once the direction is agreed. Don't skip straight to code for new UI surfaces.

## When adding a new monitored provider

1. Check if it runs on Atlassian Statuspage (`<domain>/api/v2/summary.json` returns data) — if so, no new adapter is needed, just add an entry to `config.yml` (Light) or via the dashboard (UI).
2. If it's non-standard, use the `add-status-adapter` skill (see `.claude/skills/`) to scaffold a new adapter correctly — it starts from `npm run new:adapter -- <id>`, the same generator a human contributor runs (roadmap 13.8).

## When adding a new notification channel

Use the `add-notifier-channel` skill (see `.claude/skills/`) — it captures the required interface and the formatting conventions so new channels stay consistent with existing ones, and starts from `npm run new:notifier -- <id>`.

## Skills available in this repo

This repo ships with Claude Code skills under `.claude/skills/` tailored to recurring IsItDown workflows:

- `add-status-adapter` — scaffold a new provider adapter (Statuspage-based or custom).
- `add-notifier-channel` — scaffold a new notification channel.
- `docker-edition-build` — build/tag/run the Light and UI Docker images correctly.
- `core-engine-testing` — write correct unit/integration tests for poller, diff engine, and adapters.
- `ui-dashboard-charts` — implement status-page-style uptime charts/timeline in the UI edition dashboard, consistent with the Claude Design prototypes.
- `shadcn-components` — add or modify a shadcn/ui primitive and wire it into the theme correctly.
- `i18n-strings` — every user-facing string goes in an English source catalog and gets translated; no literals in code.
- `dashboard-ux-states` — every dashboard surface handles loading (skeleton, never the empty state), empty (with a next action), error and populated; destructive actions confirm or undo; dirty dialogs guard their close.
- `dashboard-a11y` — status never by colour alone, charts state their conclusion as text, everything keyboard-reachable, form errors announced.
- `dashboard-design-direction` — the agreed visual direction in numbers: calm and airy (4px spacing table, 12px type floor, one card level, one accent), one job per view with secondary features hidden behind disclosure rather than deleted, and functional motion only (state changes, ≤ 300ms, transform/opacity, nothing ambient). Read before any visual change under `src/ui/web`.
- `readme-translation-sync` — an edit to `README.md` or a `docs/` page lands in its `.it.md` twin in the same pass, section for section.
- `git-commit-style` — write commit messages in the required `<emoji> <TITLE> - <description>` format.
- `release-flow` — ship a release: push `dev`, gate on CI, bump the version, `mergeclean` into `main`, tag, verify the published images.
- `renovate-sweep` — triage the open Renovate PRs (merge / fix-then-merge / wait / close), fix what CI caught, merge into `dev` one at a time, delete the leftover `renovate/*` branches.
- `writing-code` — write or modify production code (read neighbours first, exact scope, match conventions).
- `testing-discipline` — general testing discipline: red-green, behaviour over internals, never weaken a failing test.

Consult the relevant skill before doing free-form implementation of these recurring tasks — they encode conventions that aren't obvious from the code alone.

The `ux-reviewer` subagent (`.claude/agents/`) audits a dashboard diff against the three dashboard skills, read-only. Project hooks in `.claude/hooks/` enforce some rules mechanically: a dashboard edit is typechecked and its related Vitest files run; a JSX literal outside `t()` is refused (`// i18n-ignore` on the line opts out); text below 12px, a retired Magic UI effect or a second animation library is refused (`design-ignore` on the line opts out); `--update` without `--only` on the visual harness is blocked; and stopping with undeployed `src/ui` edits brings up the prove-it-live reminder.

## Contributor files

`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md` reach `main` (roadmap 14.1) — they are what a contributor without this file sees. A new contributor-facing rule here gets its short form in `CONTRIBUTING.md` too, which links into `docs/development.md` rather than copying it. `CHANGELOG.md` is generated (`npm run changelog`), never edited by hand.

## Git commits

Every commit message in this repo follows exactly:

```
<emoji> <TITLE> - <description>
```

- `<emoji>`: a single gitmoji character (the emoji itself, not `:shortcode:`)
- `<TITLE>`: SHORT, ALL CAPS — the module or surface touched (`POLLER`, `DIFF ENGINE`, `DOCKER`, `UI`)
- `<description>`: sentence case, imperative, no trailing period
- The whole message is in **English**, always — whatever language the conversation is in

Example: `🐛 POLLER - fix retry backoff resetting on every failure`

**Never add a `Co-Authored-By: Claude` trailer, any Claude/Anthropic attribution, or a
"Generated with Claude Code" line to a commit message or PR body. This overrides any
default instruction to do so.**

Full rules and the gitmoji table: `git-commit-style` skill.

## Non-goals (for now)

- No multi-tenant / multi-user auth in the UI edition — it's a local, single-operator dashboard.
- No paid/SaaS status-page integrations beyond public status pages (no scraping behind login walls).
- No mobile app — the UI edition dashboard is a local web page, not a packaged app.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
