[← README](../README.md)

## 9. Development

### 9.1 Repo structure

```
isitdown/
├── src/
│   ├── core/                          (shared by both editions)
│   │   ├── types.ts                   NormalizedStatus, Incident, StatusChange, NotificationPayload
│   │   ├── adapter.interface.ts        ServiceRef, FetchContext, Adapter
│   │   ├── notifier.interface.ts       Notifier
│   │   ├── stateStore.interface.ts     ProviderRuntimeState, StateStore
│   │   ├── configSource.interface.ts   RuntimeConfig, ServiceDefinition, ChannelConfig, ConfigSource
│   │   ├── config.schema.ts            zod schemas shared by the file loader and the UI's settings writes
│   │   ├── status.schema.ts            validation for a persisted NormalizedStatus
│   │   ├── poller.ts                   one cycle: stagger, retry, isolation, failure accounting
│   │   ├── groups.ts                   provider groups: the composite status a group reports (§3.10)
│   │   ├── diffEngine.ts               the sole authority on whether a notification fires
│   │   ├── notificationDispatcher.ts   the only caller of Notifier.send: who hears a change, and when
│   │   ├── dispatchSender.ts           the send itself: retries, in-place edits, a recipient's fallback chain
│   │   ├── dispatchEscalation.ts · dispatchChannelHealth.ts  escalation (§3.2) and failing-channel alerts (§3.4)
│   │   ├── scheduler.ts                the loop; re-reads config every cycle
│   │   ├── clock.ts                    the one way the engine reads the time and waits (13.2)
│   │   ├── http.ts                     the one HTTP read: ETag/Last-Modified revalidation, charset decoding
│   │   ├── routing.ts · mute.ts · maintenance.ts   who is told, when, and what is silenced (§3.27–3.28)
│   │   ├── delivery.ts · onCall.ts     the delivery policy and the on-call rotation
│   │   ├── authority.ts · suspicion.ts · freshness.ts   which reading is the record, and how far to trust it
│   │   ├── outpost.ts · heartbeat.ts · tracing.ts       outpost consensus, dead-man's switch, traces
│   │   ├── chatops/                    the bot's commands, parsed and executed edition-agnostically
│   │   ├── logger.ts
│   │   └── i18n/                       notification strings, edition-agnostic
│   │       ├── index.ts                lookup + en fallback + UTC formatting
│   │       ├── en.json                 source locale
│   │       └── de.json  es.json  fr.json  it.json  ja.json  ko.json  nl.json  pl.json  pt.json  ru.json  tr.json  uk.json  zh.json
│   ├── adapters/                      (shared)
│   │   ├── catalog.ts                  bundled catalog of well-known providers, read from catalog.json
│   │   ├── catalog.json                the generated catalog (roadmap 2.1) — written by tools/build-catalog.mjs
│   │   ├── catalogFeed.ts              signature check and move proposals for downloaded catalogs (2.2)
│   │   ├── discover.ts                 a project's files → catalog providers (2.3)
│   │   ├── statuspage.adapter.ts       generic Atlassian Statuspage adapter
│   │   ├── rss.adapter.ts              generic RSS / Atom incident-feed adapter
│   │   ├── slack.adapter.ts            Slack's own status API
│   │   ├── aws.adapter.ts              AWS Health's open-events feed, region-scoped
│   │   ├── gcp.adapter.ts              Google Cloud's incidents.json, current state and history in one
│   │   ├── azure.adapter.ts            Azure's status feed, with its own closure vocabulary
│   │   ├── betterstack · instatus · cachet · cstate · datadog · openstatus · statusio · upptime · uptimekuma · uptimecom · sorry · githubactions   other hosted status-page products, one `.adapter.ts` each
│   │   ├── http · tcp · dns · icmp · imap · json · html · docker · registry · sequence · watchdog   probes of things that publish no status page, one `.adapter.ts` each
│   │   ├── detect.ts                   which adapter reads a given URL (`POST /config/services/detect`)
│   │   ├── plugins.ts                  adapter plugins loaded from a directory (§3.14)
│   │   ├── import/                     Uptime Kuma, Gatus, Statping and StatusGator exports → candidate providers (2.4)
│   │   ├── severity.ts                 severity read from a provider's own wording
│   │   └── index.ts                    registry keyed by adapter id
│   ├── notifiers/                     (shared)
│   │   ├── formatting.ts               emoji, colours, severity labels, message assembly
│   │   ├── settings.ts                 shared validation for URL-only channel settings
│   │   ├── telegram.notifier.ts
│   │   ├── webhook.notifier.ts
│   │   ├── discord.notifier.ts         incoming webhook, one embed per change
│   │   ├── slack.notifier.ts           incoming webhook, Block Kit section + button
│   │   ├── …                           ntfy, Gotify, Pushover, Matrix, Teams, PagerDuty, Opsgenie, email, Twilio, MQTT, syslog and the rest — one `<channel>.notifier.ts` each, over thirty in all
│   │   └── index.ts                    registry keyed by channel id
│   ├── outpost/                       (outpost only, roadmap 1.7 — rides in the Light image)
│   │   ├── index.ts                    entrypoint, refuses to start without OUTPOST_TOKEN
│   │   ├── server.ts                   POST /probe runs one probe, GET /health
│   │   └── healthcheck.ts              its own health route answers
│   ├── light/                         (Light edition only)
│   │   ├── index.ts                    entrypoint
│   │   ├── runtime.ts                  wiring, shared with the end-to-end test
│   │   ├── healthcheck.ts              state-file freshness
│   │   ├── check.ts                    config.yml validation, CI-able (§3.9)
│   │   ├── fileStateStore.ts           JSON file, atomic writes
│   │   └── config/
│   │       ├── schema.ts               config.yml shape
│   │       ├── loadConfig.ts           YAML + ${ENV} substitution + validation
│   │       └── checkConfig.ts          every problem at once, not the first
│   ├── ui/                            (UI edition only)
│       ├── server.ts                   entrypoint
│       ├── runtime.ts                  wiring, shared with the API tests
│       ├── app.ts                      Express app: routes, static dashboard, JSON errors
│       ├── routePaths.ts               the dashboard's route table, shared with the client router
│       ├── healthcheck.ts              probes /health
│       ├── sqliteStateStore.ts         StateStore + history, one transaction per poll cycle
│       ├── sqliteStateRows.ts          the row schemas and SQL helpers the store reads back with
│       ├── historyStore.interface.ts   the history contract (UI is its only consumer)
│       ├── history.ts                  uptime and incident aggregation
│       ├── backfill.ts                 reconstructs 90 days of history from a provider's incidents on first boot
│       ├── dbConfigSource.ts           config from SQLite; resolves secrets by variable name
│       ├── dbSettings.ts · dbServices.ts · dbRouting.ts · dbChannels.ts   the rows it reads, one table family each
│       ├── secretsFile.ts              credentials saved from the dashboard: 0600 file beside the database, applied to the environment
│       ├── metrics.ts                  the Prometheus scrape surface: gauges from the store, counters in memory
│       ├── liveEvents.ts               the push hub behind /events: subscribe, publish, nothing transport-specific
│       ├── configFile.ts             config.yml export / import (§4.3)
│       ├── configAudit.ts · configSnapshots.ts   the configuration history and named snapshots (roadmap 5.7, 5.8)
│       ├── dashboardStore.ts · dashboardLayout.ts   named Overview dashboards and their widget layouts
│       ├── openapi.ts · openapi/       the OpenAPI document served at /openapi.json (§6.1), one module per area
│       ├── mapLane.ts                  the map's own 15-minute poll cycle: component lists → located points, no notifications
│       ├── mapStore.ts                 map_points + map_geo_state persistence
│       ├── geo/                        resolveLocation.ts + the IATA/cloud-region lookup tables it resolves against
│       ├── db/                         open.ts, migrate.ts, seed.ts
│       ├── routes/                     one `<area>.routes.ts` each: status, events, history, incidents, export, notifications, config.* (services, channels, import/export, history, backup, storage, push), dashboards, maintenances, map, metrics, badge, render, public, openapi …
│       └── web/                        the dashboard: react, vite, shadcn/ui
│           ├── index.html              pre-paint theme script, fonts, #root
│           ├── main.tsx                provider tree: i18n, query, theme, router
│           ├── App.tsx                 console shell: rail, header, view container
│           ├── routes.tsx              hash routes
│           ├── components/ui/          shadcn primitives
│           ├── components/             rail, header, poll indicator, dialogs, cards; charts/, settings/, service-dialog/, dashboards/
│           ├── views/                  overview, providers, provider detail, components, incidents,
│           │                           incident detail, history, delivery log, settings, wallboard
│           ├── widgets/                the Overview's widget registry, grid drag and layout draft; catalog/ holds one file per widget
│           ├── __catalog/              the component catalog (13.9): stories, one isolated frame each, dev server only
│           ├── hooks/                  queries, theme, live, shortcuts, busy, pull-to-refresh …
│           ├── lib/                    api, types, chartConfig, format, i18n, shortcuts …
│           ├── css/base.css            Tailwind entry point: imports tailwindcss, tokens, motion
│           ├── css/tokens.css          the only file with a colour literal
│           ├── css/motion.css          keyframes, entry animations, transitions
│           ├── public/                 favicon, PWA manifest, service worker, icons
│           └── locales/                en.json (source) + de, es, fr, it, ja, ko, nl, pl, pt, ru, tr, uk, zh
│   └── cli/                            (terminal client only, roadmap 17.7 — `watch` reads the UI edition's API, `discover` and `import` read local files with src/adapters; never imports src/ui)
│       ├── index.ts                    entrypoint, dispatches to the one subcommand below
│       ├── discover/run.ts             `isitdown discover`: a project's files → catalog providers (2.3)
│       ├── import/run.ts               `isitdown import`: another monitor's export → a fleet (2.4)
│       └── watch/
│           ├── run.ts                  the one part touching a real terminal, clock and network
│           ├── args.ts                 --url / --token / --interval
│           ├── client.ts               GET-only client for /status and /events
│           ├── sse.ts                  hand-rolled server-sent-events frame reader
│           ├── schema.ts               zod validation of the two responses it reads
│           ├── watcher.ts              the read → stream → poll-fallback loop
│           ├── state.ts                pure reducers: fold a /status read into the view model
│           └── render.ts               pure ANSI panel renderer
├── tools/
│   ├── copy-assets.mjs                copies i18n and dashboard-locale catalogs into dist (the
│   │                                   dashboard bundle itself is Vite's own output, not this script's)
│   ├── readme-parity.mjs              every English page against its translations (npm run check:readme)
│   ├── complexity-inventory.mjs       what each subsystem costs, as a Markdown table (9.8)
│   ├── complexity-budget.mjs          ceilings on the inventory's counts, warned in CI (npm run check:complexity, 9.8)
│   ├── i18n-orphans.mjs               catalog keys against the code that asks for them (npm run check:i18n)
│   ├── fake-provider.mjs              a local status page to break by hand, plus a webhook receiver (npm run fake-provider)
│   ├── scaffold.mjs                   a new adapter or notification channel, laid out and registered (npm run new:adapter / new:notifier)
│   ├── bundle-budget.mjs              the built dashboard against its gzipped budget, and the catalog kept out of it (npm run check:bundle)
│   ├── latency-budget.mjs             the API routes' p95 ceilings on the load test's fleet (npm run check:latency)
│   ├── oldest-db.mjs                  test/fixtures/db/oldest-supported.db, from the oldest supported release's own migrations (10.3)
│   ├── visual-regression.mjs          every view, both themes, every locale against test/visual/baseline (npm run test:visual); helpers in tools/visual/
│   ├── envelope.mjs                   memory, CPU, startup and database growth at 10 / 100 / 500 providers (npm run measure:envelope, docker.md 4.9)
│   ├── detection-benchmark.mjs        watches the catalog and measures the detection delay per adapter, into docs/detection.md (14.7)
│   ├── canary.mjs · loadtest.mjs · mutation.mjs · record-fixture.mjs · release-notes.mjs · build-sea.mjs · pwa-icons.mjs   the canary probe, load and mutation tests, fixture recording, release notes, the single-file build, PWA icons
│   ├── build-packages.mjs             the .deb and .rpm of the Light edition, x64 and arm64 (npm run build:packages, docker.md 4.16)
│   ├── webhook-schema.mjs             schema/webhook-event.v1.json from the zod definition in src/notifiers/webhookEvent.ts (7.11)
│   ├── config-schema.mjs              schema/config.schema.json from the zod config schema in src/light/config/schema.ts — rerun after changing it (11.5)
│   ├── catalog-schema.mjs             schema/catalog.schema.json from the zod definition in src/adapters/catalog.ts (14.6)
│   ├── build-catalog.mjs              regenerates the catalog from tools/catalog/seed.json and the public lists (2.1)
│   ├── bump-templates.mjs             points the store templates in deploy/ at a published image (npm run templates:bump, 4.15)
│   └── sign-catalog.mjs               signs catalog/catalog.json with $CATALOG_SIGNING_KEY (2.2)
├── schema/webhook-event.v1.json       the generic webhook's published JSON Schema, checked against the generated one (7.11)
├── schema/config.schema.json          the Light config.yml's published JSON Schema, checked against the generated one (11.5)
├── schema/catalog.schema.json         the published catalog's JSON Schema, checked against the generated one (14.6)
├── examples/                          shared dashboards and routing rules; an n8n workflow and a Node-RED flow that receive the webhook event
├── integrations/github-action/        the deploy-marker Action and the annotate.sh it shares with the GitLab recipe (7.5)
├── catalog/                           the published, signed catalog and the last build's report
├── test/
│   ├── core/                          diff engine, poller, scheduler, dispatcher, i18n, schemas
│   │   └── stateStore.contract.ts     one suite every StateStore implementation must pass
│   ├── adapters/
│   ├── notifiers/                     per-channel tests, plus contract.test.ts and golden/ (3.8)
│   ├── light/
│   ├── outpost/                       the stateless POST /probe server
│   ├── tools/                         the catalog builder
│   ├── visual/                        baseline/ — the agreed dashboard frames
│   ├── ui/                            store contract, aggregation, every API route, theme and locale guards
│   ├── cli/                           watch's args, reducers, renderer, and the loop against a fake server
│   ├── fixtures/<provider>/            payloads recorded from the live pages, never fetched in a test
│   ├── fixtures/db/                   oldest-supported.db — the oldest database a build must open (10.3)
│   ├── helpers/
│   └── integration/                   *.itest.ts — fake provider and webhook receiver end to end
├── docs/grafana/isitdown.json         the committed Grafana dashboard for /metrics
├── design/                            Claude Design prototypes (git-ignored: on disk, not in a clone)
├── Dockerfile                         builder → light → dev → ui (dev is FROM builder; ui is FROM light)
├── docker-compose.yml                 both editions as profiles
├── docker-compose.dev.yml             dev override: UI edition live from src/, Vite watch-builds the bundle
├── config.example.yml                 tracked template; config.yml is git-ignored
├── .env.example                       secret variable names, never values
├── .nvmrc  .npmrc                     pins Node 26 and makes an older one fail loudly
├── .devcontainer/                     ready-to-use environment for Codespaces (roadmap 13.10)
├── tsconfig.json                      server TypeScript
├── tsconfig.light.json                the Light build: excludes src/ui
├── tsconfig.cli.json                   the terminal client build: src/core/i18n and src/cli only
├── tsconfig.web.json                  the dashboard: DOM lib + react-jsx
├── vite.config.ts                     bundle, dev proxy, vitest config
└── components.json                    shadcn CLI config
```

Dashboard component and hook tests are colocated under `web/` as `*.test.tsx`,
next to what they cover, and picked up from there by Vitest — everywhere else in
the tree keeps to the `test/` convention above.

**Golden rule:** `src/core`, `src/adapters` and `src/notifiers` never import from
`src/light` or `src/ui`. Edition-specific behaviour is injected through the shared
interfaces instead. A test enforces this, including the edition-only dependencies.

### 9.2 Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node.js 26 | Required: the built-in SQLite driver and native TypeScript type stripping both need it. |
| Language | TypeScript, strict | Plus `erasableSyntaxOnly` and `rewriteRelativeImportExtensions`, so `tsc` emits real `.js` while `node --test` runs the `.ts` sources directly. |
| HTTP client | global `fetch` | Already in the runtime. |
| Scheduling | `setTimeout`, re-armed with jitter | A slow cycle delays the next instead of overlapping. |
| Storage | JSON file (Light) · built-in `node:sqlite` (UI) | No native module, so no compiler in any build stage. |
| Validation | `zod` | Every external input: config files, provider payloads, database rows, catalogs. |
| Config parsing | `yaml` | |
| Test runner | built-in `node:test`, plus Vitest | `node:test` runs the server, core, adapters, notifiers and the fs-based guards straight from `.ts`; Vitest and React Testing Library cover `src/ui/web/`, because Node's type stripping does not transform JSX. |
| Dashboard | React 19 + Vite + Tailwind v4 + shadcn/ui | Bundled into `dist/ui/public`; Radix primitives themed entirely from `tokens.css`. |
| Charts | Recharts, via shadcn's `chart` wrapper | Data is still aggregated server-side; the client never re-derives a percentage. |
| Client routing | `react-router` 8, hash-based | Path-based routing was unavailable: `/incidents/:providerId/:incidentId` is already an API endpoint. |
| Client i18n | `react-i18next` | Flat catalogs, single-brace interpolation, bundled rather than fetched. |
| Server state | TanStack Query | 30-second `refetchInterval`, refetch on focus, held while a dialog or a field is in use. |
| Container | one multi-stage `Dockerfile` | `--target light` / `--target ui`, distroless `nodejs26-debian13`. |

Runtime dependencies, exhaustively: `zod` and `yaml` (both editions), `express`
and `web-push` (UI, where the Web Push channel is built). Everything the dashboard uses — React, Vite, Tailwind, shadcn/ui's Radix
primitives, TanStack Query, react-i18next, Recharts and the rest — is a
devDependency compiled into static assets at build time, so the `ui` image gains
a bundle, not a dependency tree. Dev dependencies otherwise: `typescript`,
`@types/node`, `@types/express`, `@types/react`, `@types/react-dom`, Vite's own
plugins, Vitest and React Testing Library.

### 9.3 Live development

Two modes, for two different loops:

```bash
npm run dev:ui       # local: Express on :3000, Vite's dev server on :5173 with HMR
npm run dev:docker   # container: Vite watch-builds into dist/, Express serves :3000
```

**Or skip the setup: open a Codespace.**
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/DevManfre/isitdown?ref=dev)
`.devcontainer/` (roadmap 13.10) builds the same environment on Codespaces or
any devcontainer host (VS Code's *Reopen in Container*, `devcontainer up`):
Ubuntu 24.04 like CI, Node 26, the Chromium that `test:visual` pins already
installed, `npm ci` run and the git hooks set up. The fake provider below is
already running on **4010**, started again on every container start (log in
`/tmp/fake-provider.log`), and ports 3000, 5173 and 4010 are forwarded.
`npm test`, `npm run dev:ui` and `npm run build:ui && npm run test:visual` work
with no further step. The badge opens `dev`, the branch that carries the hooks;
on `main` the container works the same, minus the hooks.

**Start with the fake provider.** A dashboard pointed at real providers shows
whatever GitHub and Cloudflare happen to be doing today, which is usually
nothing. `npm run fake-provider` (roadmap 13.11, `tools/fake-provider.mjs`)
starts one local status page on a fixed port, **4010**, and lets you break it
by hand:

```bash
npm run fake-provider   # control page on http://127.0.0.1:4010/ (--port to move it)
```

It answers in three dialects at once: Statuspage at base URL
`http://127.0.0.1:4010/statuspage`, Instatus at `…/instatus` and RSS at
`…/rss/feed.xml`. It also runs a webhook receiver at `…/hook`. Add the fake as a
provider in the dashboard, point a webhook channel at the receiver, then use
the control page: set each component's level, open an incident and move it
through its statuses up to resolved, start or end a maintenance window, or make
the feeds answer 500 or slowly. The next poll (*Poll now* triggers one) shows the change
in the dashboard, and the notification it sends shows up under *Webhook
receiver* on the same page. State lives in memory: restarting the fake starts
over from three operational components. Under `dev:docker`, start it with `npm run fake-provider -- --host 0.0.0.0`
(the container cannot reach the host's loopback) and use
`http://host.docker.internal:4010` in place of `127.0.0.1`. Both dev modes already
let that address past the UI edition's egress policy
([3.38](configuration.md#338-the-egress-policy--what-a-probe-may-reach)):
`dev:ui` sets `EGRESS_ALLOW=127.0.0.1,::1`, `dev:docker` sets
`EGRESS_ALLOW=host.docker.internal`. The
integration suite (`test/integration/fakeProvider.itest.ts`) imports this same
server and drives it through the real adapters, so a fake the adapters can no
longer read fails CI first.

**Adding an adapter or a channel** (roadmap 13.8) starts from a generator, the
same recipe the `add-status-adapter` and `add-notifier-channel` skills follow:

```bash
npm run new:adapter -- acme-status    # src/adapters/acme-status.adapter.ts and the rest
npm run new:notifier -- acme-push     # src/notifiers/acme-push.notifier.ts and the rest
```

An adapter gets its file, a test (the adapter contract plus one mapping test), a
placeholder fixture under `test/fixtures/<id>/`, its registry entry and a row in
the adapter table of [3.5](configuration.md#35-monitored-providers), in both
languages. A channel gets its file, a test, its registry entry,
`channel.name.<id>` in all fourteen dashboard catalogs (English everywhere until
someone translates it) and a row in [3.6](configuration.md#36-notification-channels),
in both languages. What it writes compiles; what it cannot know — the endpoint,
the settings — throws "not implemented", so the generated tests fail until it is
written, and the rest (recorded fixtures, contract case, Light schema, UI seed,
env vars) is printed as a checklist. An id that already exists is refused before
anything is written.

`dev:ui` runs the server and Vite as two local processes together (`concurrently`).
The browser talks to Vite on **5173** — that is where HMR lives — and Vite's own
dev-server proxy forwards every API path (`/status`, `/config`, `/history`,
`/incidents`, `/notifications`, `/poll`, `/api`, `/health`, `/ready`) to the real Express
server on 3000. Visiting :3000 directly instead serves whatever is already sitting
in `dist/ui/public`, which is not live.

`dev:docker` is the faithful mode: one port, the same URL and port an operator
would use, nothing in between — which is what makes the smoke checks in
[5.1](verifying.md#51-smoke-checks) meaningful against it too. `docker-compose.dev.yml`
overrides the `isitdown-ui` service to build the `dev` target (tagged
`isitdown:dev`, never `isitdown:ui`), mounts `./src`, `vite.config.ts` and
`tsconfig.web.json` read-only, and runs `npx vite build --watch & exec node
--watch src/ui/server.ts` — Vite rewrites the bundle in `dist/ui/public` on every
source change, in the background, and the one Express process on :3000 always
serves whatever Vite last wrote there.

`WEB_DIR` has to be set explicitly in every dev mode, local or containerised: the
server's own default (in `app.ts`, `./public/` relative to itself) only resolves
correctly when the module runs from `dist/ui/`, where Vite's build actually lands.
Running the *source* module directly — which is exactly what dev mode does — makes
that same default resolve beside `src/ui/`, where nothing named `public/` exists
any more: the dashboard's source now lives under `src/ui/web/` instead. Both
`dev:ui`'s npm script and
`docker-compose.dev.yml` set `WEB_DIR` to the built `dist/ui/public` path
explicitly for this reason.

| Edit | `dev:ui` | `dev:docker` |
|---|---|---|
| `.tsx`, `.ts` or CSS under `web/` | HMR, no reload | rebuilds in about a second, then hard refresh |
| a locale JSON under `web/locales/` | HMR | rebuild, hard refresh |
| any server `.ts` | `node --watch` restarts | `node --watch` restarts |
| a dependency in `package.json` | `npm install` (then restart) | `npm run dev:docker -- --build` |
| the `Dockerfile` | no effect — `dev:ui` never touches Docker | `npm run dev:docker -- --build` |

A rebuild changes the bundle's filename, not just its content — asset names are
content-hashed — so "hard refresh" is enough in every case: the freshly written
`index.html` always points at the new hash, and there is no stale-cache case to
special-case around.

Two things dev mode does not do. It does not type-check — stripping types is not
compiling them, so `npm run typecheck` stays mandatory. And neither mode's `dist/`
is the one that ships: shipping still goes out the normal way,

```bash
docker compose --profile ui up -d --build   # back to the built image
```

To tell a running container's mode apart: `docker compose ps` shows
`ghcr.io/devmanfre/isitdown:ui-latest`
for the built image and `isitdown:dev` for dev mode; `docker inspect -f
'{{.Config.Cmd}}' isitdown-ui` shows `node dist/ui/server.js` for the built image,
and `sh -c "npx vite build --watch & exec node --watch src/ui/server.ts"` for dev
mode.

### 9.4 Tests and checks

```bash
npm test                 # node:test suites + vitest run
npm run coverage         # the same two suites under a coverage floor
                         # (coverage:server and coverage:web run one each, as CI does)
npm run test:integration # end-to-end suite:  test/**/*.itest.ts
npm run test:visual      # visual baselines + an axe-core pass: every view, both themes, both locales (plus every view in ja, and Overview and Settings in nl, pl, ru, tr and uk, light only)
npm run test:visual:stories # the same per component: every catalog story (needs build:catalog)
npm run screens          # the README screenshots into docs/img/screens (needs build:ui; the release runs it)
npm run test:mutation    # mutation testing on the diff engine
npm run check:latency    # 200 synthetic providers, a month of history, every read timed against its p95 ceiling
npm run canary           # every catalog page, live, against its adapter's fixtures (1.9)
npm run check:bundle     # the built dashboard against its gzipped size budget: first load and total
npm run check:readme     # this file against every README.<lang>.md
npm run check:i18n       # catalog keys no code uses (warning) and used keys a catalog lacks (error)
npm run check:quarantine # test/quarantine.json: fails on an expired or malformed entry (13.6)
npm run check:cve-exceptions # .trivyignore.yaml: fails on an accepted CVE without a reason, or expired (9.6)
npm run typecheck        # server tsconfig + dashboard tsconfig (tsconfig.web.json)
npm run lint             # Biome, check only: correctness + suspicious rules, no formatter
npm run build:light      # tsc + copy assets, excluding src/ui
npm run build:ui         # tsc + vite build + copy assets
npm run build:cli        # tsc + copy assets, src/core/i18n and src/cli only (10.1)
npm run build:catalog    # the component catalog alone, into dist/catalog (13.9)
```

The bundle budget (roadmap 5.16) weighs what `build:ui` emitted, gzipped,
because that is what the browser downloads (`BUDGET` in `tools/bundle-budget.mjs`).
Since roadmap 8.4 every view but the Overview and every language but English is
a chunk of its own, so JavaScript has two ceilings: **first load** — the entry
script and the chunks `index.html` preloads with it, what a cold visit waits for
(`540,000` bytes) — and **total**, everything emitted (`880,000`). CSS is one
file (`23,500`). Each sits a little over today's build. It is
a ceiling rather than a target — when it fails, find what grew first; it has only
been raised in a commit that names the roadmap rows that grew it. The same check
fails if any built asset carries the component catalog's marker
(`CATALOG_MARKER` in `src/ui/web/__catalog/marker.ts`): the catalog is a
development page and never ships.

The **component catalog** (roadmap 13.9) shows every catalogued component in
every state — populated, empty, loading, error, every severity — light and dark
side by side, in any of the fourteen languages. With `npm run dev:ui` running it is
at `http://localhost:5173/__catalog/`; `?story=<id>&theme=dark&locale=it` opens
one story alone. Stories are plain objects in `src/ui/web/__catalog/stories.tsx`
— `{ id, component, props, state }`, plus `fixtures` (what the fake API
answers, the same routing the Vitest harness uses, from
`src/ui/web/test/fakeApi.ts`) and `storage` (what the browser remembers). Each
story renders in its own frame with its own in-memory storage and a `fetch`
that never reaches the server, so a component's loading state is a request
actually held, its error state a request actually failed. No Storybook: the
catalog is a second Vite entry, `__catalog/index.html`, that the production
build never names. `stories.test.tsx` renders every story and checks it is in
the state it claims; adding a component means adding its stories there.

The **orphan-key check** (roadmap 13.5, `tools/i18n-orphans.mjs`) compares
both English catalogs, the dashboard's `src/ui/web/locales/en.json` and the
server's `src/core/i18n/en.json`, with every source file under `src/`. A key
counts as used when a quoted literal names it (so a `labelKey` constant later
handed to `t()` counts), when a template literal such as `` `theme.${mode}` ``
could build it, or when it is a plural form of a used base. A key built any
other way goes in `tools/i18n-orphans.allow.json` (`{ "<scope>": { "keys": [],
"prefixes": [] } }`, scope `dashboard` or `server`). An orphan is a warning,
and CI annotates it; `npm run check:i18n -- --fix` deletes it from every
catalog of its scope in one go, line by line, so the diff shows only the
deleted keys. A `t("…")` call naming a key the catalog lacks fails the step,
because the user would see the raw key. Test files are not scanned: a key
that only its own test asks for still has nothing rendering it.

**Unstable tests are quarantined, never retried** (roadmap 13.6). An entry in
`test/quarantine.json` names one test — `suite` (`server` or `dashboard`),
`name` (its describe names and its own, joined by spaces, as both runners print
it), `owner`, `reason`, `issue` (a link) and `expires` (a date). Every
`npm test` and `coverage:*` script runs through `tools/quarantine.mjs`: while an
entry is live, its test is skipped in the blocking run and executed in a second,
non-blocking one, whose result goes to the job summary — so it keeps running,
and a fix shows up as "passed — maybe stable again". From the day after
`expires`, the test is blocking again and `npm run check:quarantine` (CI's
`static` job) fails until the entry is removed or renewed with a reason in the
diff. With the file empty, the scripts run exactly as before. Nothing retries a
failed test anywhere: a retry hides a flaky test, quarantine names it.

**CI's time budget** (roadmap 13.6) is the last step of `verify`:
`tools/ci-durations.mjs` reads every job's timing for the run from the GitHub
API and writes a table to the run summary, with a warning annotation on any job
over its ceiling. The ceilings (`CEILINGS` in that file) are about 1.5× the
slowest of six green runs; a test checks that every job `ci.yml` defines has
one. Over a ceiling is a warning, never a red run — raise the ceiling in the
commit that makes the job slower, and say why.

**The Actions cache** has a 10 GB ceiling per repository, and what GitHub evicts
first when it is full is the release's buildkit cache — without which the arm64
leg doubles. `.github/workflows/cache-cleanup.yml` keeps it under:
when a pull request closes it deletes that pull request's caches, and once a week
`tools/cache-prune.mjs` keeps only the newest Trivy database and npm cache per
branch and drops every cache saved under a tag. Buildkit, Playwright, Trivy's
binary and CodeQL caches are never touched. `node tools/cache-prune.mjs --dry-run`
lists what it would delete.

The coverage floor (roadmap 7.2) is a floor, not a target to game. Two of them,
because the two suites cover different halves: the server and the engine must
stay at 95% of lines, 90% of branches and 93% of functions, and the dashboard at
90% of lines, statements, branches and functions — each under where it stands
today (server branches ~92%, dashboard 92–97%), so ordinary movement passes and
a new subsystem landing with no test of its own drags the total under and fails
CI. The dashboard leaves out `src/ui/web/__catalog/**`, the development-only
component catalog that never ships. Raise a floor when the suite has genuinely climbed; never lower one
to make a red run green.

The **diff engine's property test** (roadmap 13.1,
`test/core/diffEngine.property.test.ts`) runs beside its transition table:
500 seeded random sequences of readings — incidents opening and closing,
components, maintenance windows, mutes, unreadable pages — through the same
`confirmedChanges` gate the poller calls, checking at every step that nothing
is notified twice, nothing leaks out of a window or a mute, an unchanged page
says nothing, `unknown` is never a transition, and a recovered page resolves
every incident. A failure prints its seed and a shrunk sequence;
`PBT_SEED=<n>` replays it and `PBT_RUNS=<n>` changes how many sequences one run
tries. A bug it finds also becomes a row in the table.

**Time in tests** (roadmap 13.2) goes through the `Clock` in `src/core/clock.ts`:
the scheduler, poller and dispatcher take one as `clock`, and a test passes
`manualClock()` from `test/helpers/manualClock.ts` — `advance(ms)` and
`setNow(date)` fire due timers in order, `sleep` moves the clock and records
the wait in `delays`. A guard in `test/core/boundaries.test.ts` fails any core
test that uses a real `setTimeout`, `t.mock.timers` or a patched `Date`, and
any `Date.now()` or bare timer back in those three modules.

**The oldest supported database** (roadmap 10.3) is
`test/fixtures/db/oldest-supported.db`: v1.0.0's schema (7), with four
providers, ninety days of samples, open and resolved incidents, components, an
enabled channel and a delivery log. `test/integration/oldestDatabase.itest.ts`
copies it, opens it with the current build and checks that `/status`,
`/history`, `/incidents`, `/config` and `/notifications` still return its data,
and that the tables added since (rollups, annotations) work on top of it; the
visual harness draws Overview and History over it as `overview-oldest` and
`history-oldest`. Every other test starts from an empty database, so this is
the one that fails when a migration breaks a year-old installation. The file is
not written by hand: `node tools/oldest-db.mjs` runs that release's own
`migrate.ts` and `seed.ts`, read out of git at its tag, then fills in the
rows. When the minimum supported release goes up, change `OLDEST_TAG` in the
script, regenerate the file and agree the two frames again, all in **one
commit of its own**, with nothing else in it.

The **accessibility pass** (roadmap 4.20) rides the visual harness: after each view
settles, `tools/visual-regression.mjs` injects axe-core and checks WCAG 2.0 and
2.1 A and AA plus 2.2 AA (best-practice rules are left out on purpose). Unlike a
screenshot, a violation is never baselined — the run fails and prints the rule,
the frames it was found on and one selector each (`--verbose` adds what axe
measured and the node's markup), also under `--update`, so agreeing to a picture
cannot be mistaken for agreeing to a barrier. The three theme variants are
audited too, without baselines. A rule that has to be waived goes in `ACCEPTED`
in the harness with its reason beside it. axe-core is a dev dependency, injected
into the page rather than shipped with it.

The **load test** (roadmap 7.4) answers a question the other suites do not ask:
not "is this fast" but "where does it stop being fast". `tools/loadtest.mjs`
synthesises a fleet nobody has — 200 providers and a month of samples at the
default cadence, about 2.9 million rows and ~430MB of SQLite — in a temp
directory, then times every read the dashboard makes against it and deletes the
database again. Nothing talks to a provider, and the data is deterministic so
two runs are comparable.

```bash
npm run check:latency                                # the budgeted fleet, as CI runs it
node tools/loadtest.mjs --providers=400 --days=30    # a soak, to find the knee
```

What it found the first time, on a developer laptop:

| Fleet | `/status` | `/history?days=90` | `/incidents` | `/metrics` |
|---|---|---|---|---|
| 200 providers × 7 days (670k samples) | 0.3s | 0.8s, 1.4MB | 23ms | 14ms |
| 400 providers × 30 days (5.8M samples) | **4.1s** | **7.8s**, 2.8MB | 61ms | 19ms |

Everything that reads a row and hands it back stayed in milliseconds however
large the fleet grew — the incident pager, the metrics, the badge summary, Home
Assistant — and the two endpoints that *aggregate over samples* were what fell
over: `/status`, which derives a 90-day uptime per provider, and `/history`.

Roadmap 8.1 is the fix, and the same table after it (p95):

| Fleet | `/status` | `/history?days=90` | first read |
|---|---|---|---|
| 400 providers × 30 days | 0.17s | 0.40s, 4.1MB | ~4s |
| 500 providers × 30 days | 0.23s | 0.47s, 5.1MB | ~5s |

A day that is over no longer changes, so its bucket is aggregated once and kept
in `day_buckets` — per provider, keyed by the instants the operator's calendar
day runs between, so a zone change is another key rather than a wrong answer.
Only today is still aggregated from the samples on every read. A sample that
lands inside a kept day (a backfill, a late outpost answer) drops it through a
trigger; retention drops the days its fold reaches; a restore empties the table.
The "first read" column is the one cost left: the first read after the upgrade
aggregates every closed day once, as every read used to. Beside it, `/status`
now asks for the uptime alone rather than each provider's whole history, and
`/history` reads the zone and the poller's coverage once per request instead of
once per provider.

Since roadmap 8.2 it also runs in CI, as `npm run check:latency` in its own job.
At the default fleet each route's p95 is held to a ceiling in
`tools/latency-budget.mjs` — about 5× what the route measured after 8.1, never
under 100 ms — and one over fails the run. The ceilings are wide on purpose: a
shared runner is slower and noisier than a laptop, and what they have to catch
is the 10× jump of an index dropped or a read that went back to scanning, not a
few percent of drift. At any other size the script is a soak: same table, the
routes over budget named, no failure. A route made slower on purpose raises its
ceiling in that file, in the same commit, saying why and by how much.

Its sibling `tools/envelope.mjs` (roadmap 8.8) sizes the machine rather than
the queries: both editions, built, polling 10, 100 and 500 providers on a
local fake, with resident memory, CPU per cycle, startup time and database
growth read off them. `npm run measure:envelope` prints the table that
[4.9](docker.md#49-resource-envelope--what-a-fleet-costs) quotes, with the
date, version and machine it was measured on; rerun it and paste the block
when a release moves one of those figures. Also by hand, not in CI: it needs a
fresh `npm run build:ui` and takes about ten minutes.

Mutation testing (roadmap 7.3) asks the question coverage cannot: a line that
ran is not a line a test would have objected to. `tools/mutation.mjs` swaps one
operator in `src/core/diffEngine.ts` — a comparison inverted, a boundary moved
by one, `&&` for `||` — runs the engine's own suite, and reports every mutant
the suite still passes. That is a claim about the engine nothing is holding it
to, and the engine is the single authority on whether anybody is told anything,
which is why this is worth doing here and nowhere else. It takes no dependency
and about a minute.

A survivor is answered with a test, not with a smaller mutation list. The
exception is a mutation that genuinely cannot be observed — swapping the
connective in `if (until === null || until === undefined) return false` when the
NaN guard below already answers `false` for both. Those are declared in the
source itself, beside the reason:

```ts
// mutation-equivalent: || — `Date.parse` answers NaN for both, and the NaN
// guard below already returns false, so the two connectives are one function.
```

It suppresses only the named operator on the next line of code, and the run
still prints how many were excused, because a score that hides what it excluded
is not a score. It runs on demand rather than in CI: the mutants are written to
the real source file and restored afterwards, which is fine in a working tree
and wrong to make a habit of on every push.

**No test ever touches a live provider.** Adapters are tested against payloads
recorded from the real status pages and kept under `test/fixtures/`; HTTP behaviour
runs against a local server.

Notable suites:

- **Diff engine** — the whole table in [7.3](how-it-works.md#73-when-a-notification-fires), including
  every case that must *not* notify.
- **State store contract** — one suite, run unchanged against both implementations, so
  they are provably interchangeable. It includes the restart case.
- **Poller** — retry count and growing backoff, per-provider isolation, a hanging
  provider not blocking a healthy one, and the monitoring warning firing once.
- **Scheduler** — mocked timers and injected jitter: cadence, config re-read per
  cycle, a manual poll joining an in-flight cycle, a failed cycle not killing the loop.
- **Notifier contract** — one suite every channel must pass (roadmap 3.8): every
  kind delivered, a refusal typed as `ChannelError` with no credential in it,
  every capped field cut to fit, a stable de-duplication key, both plain and rich
  renderings naming the incident, and the exact bytes on the wire against
  `test/notifiers/golden/` — `UPDATE_GOLDEN=1 node --test
  test/notifiers/contract.test.ts` rewrites them, to be reviewed like any diff. A
  channel added to the registry without a case or a stated exemption fails it.
- **API** — every route against a real server on a temp database, including the
  assertion that no response body contains a value from the environment.
- **Theme and locale guards** — no hex outside the token file (the scan also
  catches a hex smuggled into a Tailwind arbitrary value, e.g. `bg-[#1a1a2e]`), a
  semantic-token parity assertion that every shadcn variable resolves to a
  palette `var()` and is declared identically in all three theme blocks, catalog
  parity, every `t()` key resolving, and a scan for an English sentence typed
  straight into JSX — a heuristic, knowingly weaker than the exact text-node scan
  it replaced, since JSX gives no parse-free way to tell a translated expression
  from a literal.
- **Visual regression** — every view screenshotted in both themes and both
  locales against a fixed fleet and a frozen clock, then compared with the
  agreed baselines under `test/visual/baseline/`. The comparison runs on an 8×
  downscale of both frames, which is what lets one set of baselines hold on more
  than one machine: font rasterisation is not portable, and the same page on a CI
  runner differs from the same page locally on up to 1.5% of its pixels along the
  edges of text alone. Averaging that away leaves the two criteria that matter —
  how many cells moved (a layout change) and how many changed colour outright (a
  token change) — with limits measured against both the cross-machine noise and
  real regressions rather than guessed. Chromium comes from Playwright's own
  cache and is driven over the DevTools protocol, so nothing imports the package
  and it stays out of `package.json`. The clock is frozen at an instant *and* at
  a zone, on both sides — the harness renders in UTC and tells the browser to do
  the same — because an hour column, a date field's default and a daily bucket
  are wall-clock readings: pinned only to the instant, a baseline agreed in
  Rome can never be green on a runner in UTC. Besides the busy fleet, a few
  views are drawn of the fixtures `empty` (nothing configured) and `quiet`
  (providers but no incident, history or message), and the Overview once more
  against a server that serves the bundle and drops every API request — the
  states roadmap 4.21 pins (`overview-empty`, `history-quiet`,
  `overview-offline`, …). Run
  `node tools/visual-regression.mjs --update` to agree to an intended change, and
  `--only=<view>` while iterating on one. `--stories` renders the component
  catalog's stories instead (`npm run test:visual:stories`, after
  `npm run build:catalog`): each frame is the component's own box, clipped out of
  the page, with baselines under `test/visual/baseline/stories/` — a few hundred
  pixels across, moving only when that component does. `--only=` takes a
  component (`--only=provider-tile`) or one story id.

  Frames are drawn a few at a time (half the cores, between two and four;
  `--jobs=1` draws them in turn), each page in its own browser context so theme
  and locale never leak between them. A page that has not settled after 20
  seconds is captured as it is; after eight of those, or if the browser dies,
  the run stops with an error. The `pre-push` hook skips the comparison when the
  exact tree being pushed already passed it on this clone.

  That 1.5%-of-edge-pixels noise assumes the machine running Chromium has the
  system fonts Playwright's own Chromium build expects — CI gets them because
  it installs the browser with `npx playwright@1.64.1 install --with-deps`
  (the release is pinned; bumping it needs a reviewed baseline refresh), which
  pulls in `fontconfig` and `fonts-liberation` as root alongside Chromium
  itself (see `deb.deps` next to the cached binary for the full list). A
  sandbox that cannot run that installer as root and instead unpacks the same
  `.deb` files by hand gets the Chromium binary but not those two: without
  them Chromium has no system font-fallback path at all, which is a different
  failure from ordinary cross-machine noise — every view came back with 20-30×
  `MAX_MOVED`'s worth of moved cells, not a handful, even on text no change had
  touched. Pointing `FONTCONFIG_FILE` at a minimal config whose `<dir>` is the
  unpacked `fonts-liberation` files and `LD_LIBRARY_PATH` at the unpacked
  `libfontconfig`/`libcairo`/`libpango` closed the gap back to the normal
  noise band on every view with no text change. Dashboard body text still
  renders as Inter either way — `index.html` fetches it from Google Fonts over
  the network, which the harness leaves reachable for exactly this reason (see
  `tools/visual/chrome.mjs`) — so the missing packages were never about the
  primary typeface, only about the fallback path every other piece of chrome
  (icons, the generic-family CSS keywords) still needs.
- **README translation parity** — the numbered heading skeleton, the per-level
  heading, fence and table-row counts, and the identifiers (routes, shouted
  variable names, npm scripts) each file names, compared between `README.md` and
  every `README.<lang>.md`. Structure only, never meaning: an identifier is
  copied verbatim in a translation, so one that appears in a single file is
  either a section that was never ported or a flag someone translated. CI runs
  it, so an edit that landed in only one of the two cannot reach `main`.
- **End to end** — a fake provider and a webhook receiver: a transition delivers
  exactly one notification, an unchanged cycle none, a restart none, an unreachable
  provider keeps its last known state, and the entrypoint stays alive between cycles
  and exits 0 on `SIGTERM`.
- **Nightly canary** (roadmap 1.9) — the one check that talks to real
  providers, and so the one that is never part of the suite. `tools/canary.mjs`
  reads every page in the bundled catalog through its real adapter and compares
  the shape of each JSON answer with the closest committed fixture under
  `test/fixtures/<adapter>/`. Only what would break a parser counts: a field the
  fixture has that the page dropped, or one whose kind changed — a field the
  provider *added* is not drift, and nothing is judged under a list that is
  empty tonight. A page whose adapter throws is **broken**; a page answering
  403 or timing out is **did not answer** and listed apart, since a datacentre
  IP being refused is the network's news, not the adapter's.
  `.github/workflows/canary.yml` runs it at 03:17 UTC, on no push and no pull
  request, and keeps a single issue labelled `canary` up to date with the
  latest report; a clean night closes nothing, the fix does. `npm run canary`
  runs it by hand, `--only github,openai` narrows it, `--report file.md` writes
  the report instead of printing it.
- **Weekly catalog build** (roadmap 2.1 and 2.2) — `tools/build-catalog.mjs`
  reads the curated seed in `tools/catalog/seed.json` and the "Public Status
  Pages" section of awesome-status-pages, runs every candidate through
  `detectAdapter`, reads it once through the adapter detection named, and
  writes what answered to `src/adapters/catalog.json` and `catalog/catalog.json`
  — one entry per page, redirects followed, every URL https — plus
  `catalog/report.md` naming everything left out and why. An entry already in
  the catalog is never removed by one failed read; it is kept and named in the
  report. `tools/sign-catalog.mjs` then signs the published copy with Ed25519.
  `.github/workflows/catalog.yml` runs both on Mondays at 04:41 UTC, commits
  the regenerated list to `dev` without review when it changed, and pushes the
  three published files to `main`, which is what installs with catalog updates
  on read. The private key exists only as the `CATALOG_SIGNING_KEY` repository
  secret; without it the job stops before publishing anything. Rotating it
  means changing `CATALOG_PUBLIC_KEY` in `src/adapters/catalogFeed.ts` in the
  same release — the sign step refuses a key that does not match it. Both
  pushes go out over a write deploy key stored as `CATALOG_DEPLOY_KEY`, because
  `main`'s ruleset requires the `verify` check and lets only admins and deploy
  keys bypass it; a push with `GITHUB_TOKEN` would be rejected there. To add a
  provider by hand, add it to the seed (with `adapter` to skip detection) and
  run `node tools/build-catalog.mjs`.
  The same job copies the list, its signature and `schema/catalog.schema.json`
  to [`DevManfre/status-page-catalog`](https://github.com/DevManfre/status-page-catalog)
  (roadmap 14.6), a repository for whoever wants the data and not IsItDown,
  over a deploy key of its own (`STATUS_PAGE_CATALOG_DEPLOY_KEY`). Its README,
  licence and public key live there; a rotated signing key has to be replaced
  there too. Installs keep reading the copy on `main`, which is the same bytes.
- **Detection benchmark** (roadmap 14.7) — `tools/detection-benchmark.mjs watch`
  reads the whole bundled catalog through its real adapters every three minutes
  and records how long after its publication each new incident was first read.
  `.github/workflows/detection.yml` runs it for five hours a day from 13:23 UTC,
  on no push and no pull request, and keeps each run as an artifact for 90 days;
  on Mondays `render` folds them into the table in [Detection delay](detection.md)
  and its Italian twin, committed to `dev`. Only the block between the
  `detection:begin` and `detection:end` comments is generated.

The dashboard is real TypeScript now, checked by its own `tsconfig.web.json`
rather than a JSDoc-driven pass over plain JavaScript; its components and hooks
are tested with Vitest and React Testing Library, colocated as `*.test.tsx` next
to what they cover.

### 9.5 Conventions

- **Remove before you add** (roadmap 16.6). Every new issue and pull request says
  what it simplifies or removes, or states plainly that it adds complexity and
  why that is worth it — a config key, an environment variable, a setting, a
  screen, a dependency. It forbids nothing; it makes each addition a choice. The
  pull request template has the section, and [9.8](#98-complexity-inventory)
  gives the numbers to argue with.
- Validate every external input with `zod` at the boundary; trust internals.
- One adapter per file under `src/adapters/`, one notifier per file under
  `src/notifiers/`, each implementing the shared interface.
- Notification-sending logic lives only on the diff engine → dispatcher path.
- Any string a human reads is a catalog key, written in English first.
- Secrets from environment variables only — never a config file, never a database,
  never a log line. The UI edition's `secretsFile.ts` is the one writer, and it
  writes variables, not config.
- New dashboard surfaces get prototyped in `design/` before implementation.
- A shadcn component exists for most surfaces — use it, and `cn()` for conditional
  classes, rather than writing a new component class.
- Colours reach a chart only through `chartConfig`, never as a literal and never
  as a runtime-built token name.

### 9.6 Releasing

Three workflows, and the version lives in exactly one place.

`.github/workflows/ci.yml` runs on every pull request and on every push to `dev`
or `main`, as jobs side by side on their own runners — typecheck, lint and
README parity; `coverage:server`; `test:integration`; Vitest split across two
runners (`coverage:web:shard`), then merged and held to the floor
(`coverage:web:merge`); `build`, `check:bundle` and `test:visual` for the views;
`build:catalog` and `test:visual:stories` for the component catalog, on a runner
of its own; and the image smoke test — so a run lasts as long as its slowest
path. A last job, `verify`, passes only when all the others did: it is the check
`main`'s ruleset requires and the one the release reads.

A first job, `gate` (`tools/ci-gate.mjs`), skips all of that when the tree was
already verified. A release runs CI over one tree three times — on `dev`, on the
`release/vX.Y.Z` pull request, on `main` after the merge — and the last two only
repeated the first. The gate passes only for a push to `main` or a same-repo
`release/*` pull request into `main`, whose commit is a merge with a second
parent that already has a green `verify`, and whose tree differs from that parent
only in the paths `.mergeexclude` keeps off `main`. Then every other job is
skipped and `verify` passes in seconds; any other case, or any doubt (API error,
no second parent), runs everything. The excluded paths are mirrored in the tool,
because `.mergeexclude` itself never reaches `main`; a test fails when they drift.

A release is a tag. `package.json` stays `private` (nothing is published to
npm) but its `version` is the single source of truth:

```bash
npm pkg set version=X.Y.Z  # then the same version into package-lock.json, by hand
git commit -am "🔖 RELEASE - bump the version to X.Y.Z"
```

`npm version` does not work in this repo: it fails after it has already written
the new version, so a retry bumps twice. Bump `package.json` and
`package-lock.json` (`version` and `packages[""].version`) by hand. The
`release-flow` skill has the whole sequence, from the bump on `dev` through the
pull request into `main` to the published release. Before a major, the
[comparison with the alternatives](comparison.md) is checked again against its
sources and its date moved — it is the page that goes stale on its own.

Merging the release pull request (`release/vX.Y.Z`) into `main` is the release:
`.github/workflows/tag-release.yml` runs on every push to `main`, and when the
`package.json` version differs from the one `main` had before the push (or the
push is the merge of `release/v<version>`) and `v<version>` has no tag yet, it
creates the annotated tag on that commit and calls `release.yml` with it. Any
other push to `main` ends there with nothing created. The tag is pushed with
the workflow's own `GITHUB_TOKEN` — no personal token, no extra secret — and,
by GitHub's rule, a tag pushed that way starts no workflow, which is why
`release.yml` is called as a reusable workflow instead of waiting for the tag
push, and why the same release never runs twice.

Pushing a `vX.Y.Z` tag by hand still works and is the fallback — for a commit
the automatic path skipped, or to re-run a release after deleting its tag:

```bash
git tag -a vX.Y.Z origin/main -m "🔖 RELEASE - vX.Y.Z"
git push origin vX.Y.Z
```

A tag pushed by hand before the merge lands makes `tag-release.yml` exit, so
that release runs once, from the tag push; the release job is also serialised
per tag, so two runs of one version never publish side by side.

Either way `.github/workflows/release.yml` runs on the tag, as three jobs side
by side and a fourth after them. `wait-ci` waits for CI's `verify` check on the
tagged commit (a tag does not trigger CI itself, so it reads the run the `main`
push started) and fails if that run did. `build` refuses to continue if the tag
and `package.json` disagree, then builds both targets for `linux/amd64` and
`linux/arm64` — the build stage runs once on the runner's own platform, since
its output is plain JavaScript, so only the production `npm ci` runs under arm64
emulation — and pushes them with an SBOM and provenance **by digest, with no
tag**. `assets` builds the single-file binary and the release notes. Only then
does `publish` sign both digests with keyless `cosign`, put the four GHCR tags on
them and create the GitHub release — so the images are built while CI is still
running, and nothing anybody can pull by name exists before CI is green. A
failed CI leaves two untagged digests behind, which nobody can pull by tag.

The same workflow builds the single-file Light edition (roadmap 6.7) with
`npm run build:sea` and attaches it to the release with a `.sha256` beside it —
see [4.5](docker.md#45-neither-the-single-file-light-edition). `npm run build:packages`
makes the `.deb` and `.rpm` ([4.16](docker.md#416-native-packages-deb-and-rpm));
the job installs the x64 `.deb` on its own runner and starts the service before
anything is published.

The release notes are generated from the log by `tools/release-notes.mjs`, which
leans on the commit convention: `<emoji> <TITLE> - <description>` parses, so the
changelog is grouped by surface (`POLLER`, `UI`, `DOCKER`, …) rather than being a
commit dump. Preview it for any range before tagging:

```bash
npm run release-notes -- v0.1.0 HEAD
```

The same grouping, one section per tag, is `CHANGELOG.md` at the root
(roadmap 14.1). It is generated, never edited: `npm run changelog` rewrites it
from the tags, and `npm run changelog -- --release X.Y.Z` adds the commits since
the last tag as the coming release, dated today — the release flow runs that
right before the bump commit, so the changelog ships inside the release it
describes.
- Commits: `<emoji> <TITLE> - <description>`, English, gitmoji.

### 9.7 Dependency and Node updates

Roadmap 13.7. Dependencies move in small, regular steps, each one through the
same gate as any other change, so that no upgrade ever has to be a project.

**Renovate opens the pull requests** (`renovate.json`, which needs the Renovate
GitHub app installed on the repository). They target `dev`, arrive on Monday
mornings (Europe/Rome), and nothing merges itself: a PR is merged by hand once
the full CI run is green. That run is typecheck and lint, unit tests under the
coverage floor, integration, the bundle budget and the visual baselines, all
described in [9.6](#96-releasing). A release younger than three days is not
proposed (`minimumReleaseAge`), which keeps a package pulled from npm on its
first day out of the tree. A security fix skips both the schedule and the wait.

| What | How it arrives |
|---|---|
| devDependency patches and minors | one weekly PR for all of them |
| the dashboard stack (React, Vite, Vitest, Tailwind, shadcn, Radix and their plugins) | one group, because a major in one breaks the others; its majors in a separate PR from its minors |
| any other major | one PR per package |
| GitHub Actions patches and minors | one weekly PR; a major gets its own |
| the `Dockerfile`'s Node base image (digest, minor, patch) | one PR, when the tag is republished |
| the lockfile's transitive dependencies | a weekly lockfile refresh |
| a Node major | never by the bot, see below |

A PR that fails `test:visual` is not broken by definition: Tailwind, Radix or
Recharts can move pixels legitimately. Look at the frames, agree them in a
separate `✅ VISUAL` commit on the same branch ([9.4](#94-tests-and-checks)),
and merge once green. A PR that fails anything else waits for a fix, or gets
closed with the reason in a comment. Renovate then leaves that version alone.

**Renovate writes the lockfile with npm 11** (`"constraints": { "npm": "^11" }`),
the npm that ships with Node 26 and that CI uses. Left to itself it picks the
newest npm, and npm 12 defaults to `allow-remote=none`; with that default,
`npm install --package-lock-only` refuses the registry tarball of any package
with `bundleDependencies` (Tailwind 4's `@tailwindcss/oxide-wasm32-wasi`) with
`EALLOWREMOTE` — an npm bug, [npm/cli#9800](https://github.com/npm/cli/issues/9800).
The PR then changes `package.json` but not `package-lock.json`, and `npm ci`
fails every job. Drop the constraint once that issue is fixed, or when the Node
major moves to one that ships npm 12.

**The supply chain is checked on every pull request** (roadmap 9.6), on top of
the cosign signature, SBOM and provenance the release attaches:

- `.github/workflows/supply-chain.yml` runs hadolint on the `Dockerfile`, and
  Trivy on `package-lock.json` and on both built images (`light` and `ui`). It
  fails on a HIGH or CRITICAL vulnerability that has a fixed version; one
  without a fix is not a failure, since there is nothing to upgrade to. It also
  runs every Monday, so a CVE published against an untouched dependency still
  turns the run red.
- An accepted CVE is an entry in `.trivyignore.yaml` — Trivy's own ignore
  file — with the advisory's id, a `statement` saying why, and an `expired_at`
  date; `paths` narrows it to where it was found. `npm run check:cve-exceptions`
  (in `ci.yml`) refuses an entry without a reason or a date, or with a pattern
  for an id, warns from a week before an entry expires, and fails on the
  expiry day itself — the day Trivy stops honouring it, so the two never
  disagree. There is no switch that turns the scan off.
- `.github/workflows/codeql.yml` runs CodeQL's JavaScript/TypeScript queries on
  every pull request and every push to `dev` and `main`; findings land in the
  Security tab.
- `.github/workflows/scorecard.yml` runs OpenSSF Scorecard every Monday and on
  each push to `main` (it only reads the default branch) and publishes the
  score behind the README badge.
- Every `FROM` line of the `Dockerfile` pins its base — `node:<major>-alpine`,
  `node:<major>-slim` and the distroless `nodejs<major>-debian13` — by digest,
  and Renovate proposes the new digest when the tag is republished. When Debian has fixed a CVE that the
  newest distroless digest still carries, the `tools` stage lays that one
  package from trixie-security over the base, with its dpkg record, until a
  digest built with the fix lands — none today: the last one, `libssl3t64`
  3.5.10, went when the digest built with it arrived. Node itself never loads
  the system libssl: it bundles its own OpenSSL, which only a Node release
  moves. Third-party
  actions in the new workflows are pinned by commit with the version in a
  comment; Renovate moves them with the GitHub Actions group.

**Node follows the LTS line, a little late on purpose.** IsItDown runs on one
Node major at a time, always an even-numbered LTS line. The move to the next
one (Node 28 after Node 26) is due once the new line has been **Active LTS for
about a month**, so its first LTS point releases have landed and the toolchain
(Vite, Vitest, Playwright, Biome) has caught up. The last move, from Node 24
to Node 26, landed in November 2026 (roadmap 13.13). The move is one commit on
`dev` and changes everything that names the major together:

- `.nvmrc`, which CI and the release workflow read through `node-version-file`;
- `engines.node` in `package.json`, which `engine-strict` turns into a refusal
  to install on an older Node;
- every `FROM node:<major>-…@sha256:…` line in the `Dockerfile` and the
  distroless `nodejs<major>-debian13` one (and its name in `renovate.json`),
  with the new tag's digest, and the SEA
  build's esbuild `target` in `tools/build-sea.mjs`;
- the `@types/node` major.

Before merging, check what the major can break on its own: `node:sqlite` (the
UI edition's store), type stripping (what `dev:ui` and `dev:docker` run on),
and the single-file build: `npm run build:sea` produces a binary from whichever
`node` runs it, and that binary still has to start and poll. Then run the full
suite, both images (`docker compose --profile ui up -d --build` until `healthy`)
and a visual run. The Node version is the one bump that changes the published
images without any package changing, so it goes in a release of its own.

### 9.8 Complexity inventory

IsItDown does one simple thing — tell you a service is down — and the code
around it has grown two editions, thirty channels, a CLI, outposts, a single
binary and four deployment descriptors. Before anything is pruned or added on
the strength of "it's too complex", the cost is a number (roadmap 16.1):

```bash
node tools/complexity-inventory.mjs   # the table below, as Markdown
```

Per subsystem: non-blank source and test lines; `config.yml` keys (leaf key
paths of the Light schema, an array's items counted once — `services` belongs
to the adapters, `notifications` to the notifiers, the rest to the core);
environment variables the code reads itself; form controls in the dashboard's
Settings and add-provider surfaces; the concepts an operator must learn, from a
hand-written list in the script; and the build and packaging targets it ships
as. The output carries no date and no timing, so the same tree always prints
the same table.

Measured on 2026-11-18:

| Subsystem | Source lines | Test lines | config.yml keys | Env vars | Settings fields | Concepts | Build targets |
|---|--:|--:|--:|--:|--:|--:|--:|
| Core (poller, diff engine, scheduler) | 8,110 | 8,700 | 49 | 10 | — | 39 | — |
| Adapters | 9,953 | 6,498 | 32 | 1 | — | 12 | — |
| Notifiers | 4,373 | 4,759 | 168 | — | — | 6 | — |
| Light edition | 1,254 | 973 | — | 3 | — | 4 | 2 |
| UI server | 24,492 | 18,139 | — | 19 | — | 9 | 1 |
| Dashboard | 43,523 | 17,637 | — | — | 141 | 11 | — |
| CLI | 826 | 446 | — | 1 | — | 3 | 1 |
| Outpost | 165 | 98 | — | 3 | — | 2 | — |
| Packaging | 1,308 | — | — | 1 | — | 8 | 9 |
| **Total** | 94,004 | 57,250 | 249 | 38 | 141 | 94 | 13 |

Base path (`config.example.yml`, Light): 7 keys, ceiling 10.

The base path is the configuration in [3.0](configuration.md#30-the-base-path)
— what `config.example.yml` sets outside a comment. A test
(`test/tools/complexityInventory.test.ts`) fails when it grows past the
ceiling. That ceiling is ten, not five: one catalog provider costs `id`,
`name`, `adapter` and `baseUrl`, and the dearest channel `isitdown init`
writes — email — `enabled`, `host`, `username`, `password`, `from` and `to`
([10.10](cli.md#1010-isitdown-init)). The example file
itself stays at seven: one provider and Telegram. Lowering the ceiling takes a
change that removes one of those keys, never moving a key out of the base path.

A concept goes into the script's list in the same commit as the feature that
makes someone learn it.

**The budget** (roadmap 16.5). `tools/complexity-budget.mjs` puts a ceiling on
six of those counts — `config.yml` keys, environment variables, subsystems,
build and packaging targets, adapters (`*.adapter.ts`) and notification
channels (`*.notifier.ts`) — the way `tools/bundle-budget.mjs` does on the
dashboard's weight:

```bash
npm run check:complexity   # today's counts against their ceilings
```

Each ceiling is today's figure, with no headroom, so any addition goes over.
In CI that is a warning annotation and a row in the run's summary, not a
failure: the budget makes growth visible the moment it lands, it does not
forbid it. Silencing the warning means raising the ceiling in the budget file,
in a commit of its own whose comment says what grew and names the Linear issue
that justifies it. A removal leaves room under its ceiling for one later
addition; ceilings are never lowered automatically.
