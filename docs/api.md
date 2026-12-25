[← README](../README.md)

## 6. HTTP API

UI edition only. Every response is JSON, including errors
(`{ "error": { "message": "..." } }`) — a browser fetch that gets an HTML error page
back reports a parse failure instead of the real problem.

Unauthenticated by default: this is a single-operator dashboard bound to the
machine it runs on. Setting `API_TOKEN` turns on one read-only bearer token —
`GET` and `HEAD` from any host, everything else refused, `/health` and `/ready`
never gated. Named tokens with scopes (`read`, `annotations:write`, `mute`,
`push`, `admin`) are created at `/config/tokens` below, and creating the first
one turns the same gate on (roadmap 9.11); each operation in the
[OpenAPI document](#61-the-openapi-document) names its scope as
`x-required-scope`. See [3.12](configuration.md#312-reaching-the-api-from-another-host).

A write whose browser `Origin` is not the dashboard's own host is refused with
`403`, as is one whose `Host` is not `localhost`, an IP address or a name listed in
`ALLOWED_HOSTS` (comma-separated extra hostnames the dashboard may be served under,
e.g. a reverse proxy's name). Requests without an `Origin` (curl, scripts) and the
`/push/`, `/heartbeat/` and `/public` routes are unaffected.

A `GET` answer of a kilobyte or more is compressed with brotli or gzip, whichever
`Accept-Encoding` prefers — the dashboard's own files included; the event stream
([§6.5](#65-live-updates)) never is (roadmap 8.3). Every JSON read carries an
`ETag` and answers a repeat with `If-None-Match` with `304` and no body. On
`/status` the `ETag` covers everything but `serverNow`, so it holds for a whole
poll cycle; the server's clock travels in `X-Server-Now` as well, since a `304`
hands the client back its cached `serverNow`.

The outpost (shipped in the Light image) is a separate, much smaller server: `POST /probe`, behind `Authorization: Bearer $OUTPOST_TOKEN`, runs one probe the poller sends it and answers `{ status, note? }`; `GET /health` answers `{ ok: true }`. It refuses a status-page adapter (`400`) — see [Docker §4.7](docker.md#47-outposts--a-second-point-of-view-for-probes).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Liveness, and only that: the process answers. `{ status, providers, lastCycleAt, backfilling }`. `lastCycleAt` is `null` until the first cycle has run — the place to read "has it polled yet", since `/ready` does not wait for it. `backfilling` is `true` while the history is being rebuilt ([§6.3](#63-history-backfill)). Never fails because a provider is unreachable. |
| `GET` | `/ready` | Readiness: whether polling is working. `200` with `{ status: "ready", providers, failed, lastCycleAt, ageSeconds, staleAfterSeconds }`, or `503` with the same shape plus `reason` — the last cycle is more than three poll intervals old (or none has completed three intervals after start), or every provider failed in it. A freshly started instance is ready before its first cycle, with `lastCycleAt: null`: the first cycle waits out the per-provider stagger, and a probe counting those seconds restarted the container. This is what the container's healthcheck asks. |
| `GET` | `/status` | Current status of every provider, plus last and next poll, plus `maintenance: { active, upcoming }` — windows running now and windows whose `startsAt` is still in the future; a window that has already ended but is still in the stored payload appears in neither list. A pure database read — safe to poll every 30s, which the dashboard does. Never reaches upstream. Also carries `groups` — one entry per provider group with its derived status, members and affected members (roadmap 2.6, §3.10). Each provider also carries `suspected` — roadmap 1.3: `{ status, probeId, since, note? }` while a probe cross-checking it measures trouble the page does not admit (the page still says operational with no open incident), `null` otherwise. It sits beside `overallStatus`, never in place of it: uptime, history and every count stay on the page's own word. And `stale` — roadmap 1.8: `{ reason, since, longestStillMs?, components?, expected? }` when the reading has stopped looking alive (`unchanged`: a page that used to move has held still far longer than ever before; `shrunk`: fewer than half the selected components it once had), `null` otherwise — see [How it works §7.11](how-it-works.md#711-suspect-readings). Each provider also says whether the operator starred it, as `favorite` (roadmap 5.14, [3.30](configuration.md#330-starred-providers)) — always present, `false` when not. And `backfilling` at the top level, `true` while the history is being rebuilt ([§6.3](#63-history-backfill)). |
| `GET` | `/sla` | Monthly targets and error budgets — roadmap 4.13. `{ month, providers: [{ providerId, target, uptime, budgetMinutes, spentMinutes, remainingMinutes, burnRate, projectedUptime, willMiss, elapsedMinutes, monthMinutes, measuredMinutes }] }`. One entry per provider that carries a target; providers without one are absent rather than reported at 100%. `uptime`, `burnRate` and `projectedUptime` are `null` for a month nothing measured — which is not 0%. See [3.13](configuration.md#313-sla-targets-and-error-budgets). |
| `GET` | `/search` | One text search over incident titles, operator notes on incidents and annotations — roadmap 4.15. `?q=` (case-insensitive, at least two characters); answers `{ query, incidents, notes, annotations }`, at most eight of each, newest first, for the enabled providers only. Shorter text answers three empty lists rather than every row. A note carries `incidentName` (null once the incident row is gone). Component names are not searched here: the command palette matches those against the status it already holds. |
| `GET` | `/history/latency` | Response-time percentiles for one provider — roadmap 4.14. `?provider=` (required) and `?range=24h\|7d\|30d` (default `7d`); answers `{ provider, range, slowMs, summary: { p50, p95, samples, overSlow } \| null, points: [{ at, p50, p95, samples }] }`. `slowMs` is the provider's own threshold and is `null` when it declares none (then `overSlow` is `null` too). Percentiles are nearest-rank over the raw readings; a sample with no reading is left out, and a bucket nothing was read in is absent, not 0. `400` for another range, `404` for an unknown provider. |
| `GET` | `/history/components?provider=&days=` | Per-component daily history for one provider: `{ provider, days, components }`. `provider` is required and `days` accepts `7`, `30` or `90`, like `/history`; a missing `provider` or another `days` is a `400`, an unknown provider a `404`. |
| `GET` | `/map` | The geographic map's points: `{ points: [{ providerId, providerName, componentId, name, lat, lon, status, source }], unlocated: [{ providerId, providerName, count }], generatedAt }`, for enabled providers only. `unlocated` counts the components that could not be placed; `generatedAt` is the *oldest* observation in the snapshot, so a stale provider is never hidden behind a fresh one. |
| `GET` | `/trust?days=` | How closely each cross-checked status page tracked what a probe observed — roadmap 8.1. One card per probe that names a page in `crossChecks`: `{ days, windows, cards: [{ key, pair, counted, delay, coverage, never, afterRecovery, excluded, resolutionMinutes, revisions }] }`. Separate axes, never one score. `revisions` is `{ revised, resolved }` — how many of the page's incidents resolved inside the window it edited afterwards, out of how many were read back (roadmap 1.11); it is not built from episodes, so it is present below the floor too. `days` accepts `30`, `90` or `365` and falls back to 90. A card whose window holds fewer than ten counted episodes carries `{ counted, floor }` and nothing else — the axes are absent rather than zeroed. A fleet with no probe answers `cards: []`, and the dashboard shows no section at all. |
| `GET` | `/trust/:key/episodes?days=` | Every disagreement behind one card, newest first, keyed `<probe>-><page>` or `<probe>-><page>#<component>`. Excluded episodes are included with their reason (`maintenance`, `fleet_blind`): they are how the card's excluded counts can be checked. `404` on a pair nothing cross-checks. |
| `GET` | `/history/calendar?provider=` | A year of day cells for one provider — roadmap 5.20. `{ providerId, days, cells: [{ day, status, uptime }], uptime, measuredDays }`, oldest first, gap-filled: an unsampled day is `unknown` with `uptime: null`, never `0`. The window is fixed at 365 days and named in the answer, so it takes no `days`. `404` on an unknown provider. |
| `GET` | `/history/compare?from=&to=&basis=&provider=` | A period beside the same one a year earlier — roadmap 6.2, [3.32](configuration.md#332-daily-rollups--what-retention-keeps). `basis` is required: `date` matches calendar dates, `weekday` goes back 52 weeks. `{ basis, current, previous, fleetDelta }`, the two periods as range reports and the delta in percentage points (`null` when either measured nothing). `400` for a missing basis or a half-given `from`/`to`, `404` for an unknown provider. |
| `GET` | `/history?provider=&days=` | Pre-aggregated daily buckets, 7/30/90-day uptime, month columns. `days` accepts `7`, `30` or `90`; anything else is a 400 naming them. Without `provider`, a summary across all of them. Each provider also carries `detectionDelay` — `{ medianMinutes, worstMinutes, measured }` over the window's incidents, `null` when none can be measured (see [7.8](how-it-works.md#78-how-fast-an-incident-is-detected)). |
| `GET` | `/history?provider=&from=&to=` | The same payload over an arbitrary range (roadmap 5.5), `YYYY-MM-DD` and both ends included — which is what the History view's **Custom** pill asks for. The two travel together: one alone is a 400, as is a reversed pair or a span wider than 366 days. A range that ended in the past reads the samples inside it, not the last N days. Incidents inside a range are the ones that were *running* in it; the fixed windows keep counting the ones that *started* in them. |
| `GET` | `/notifications/preview?kind=` | What every configured channel would say about one invented transition — roadmap 14.1. `{ kind, provider, channels: [{ channel, enabled, locale, templated, text, parts: { heading, detail, url } }] }`. Nothing is sent and nothing is recorded: it renders from the same two pure functions every notifier builds its body with, so it cannot drift from a real send without the notifiers drifting too. `text` is the whole message, byte for byte, for a channel that posts text; it is `null` for one that assembles a structure of its own (a Slack block kit message, a Teams adaptive card, a PagerDuty event), and `parts` is what that channel builds from — deliberately not a mock-up of the structure, which would be a drawing of the message rather than the message, and which would be believed once it drifted. Disabled channels are included: setting a channel up is exactly when it is not enabled yet. `kind` is one of `status_change`, `incident_opened`, `incident_resolved`, `maintenance_started`, `maintenance_upcoming`, `monitoring_degraded`, `silent_outage`, `slow_status_page`, `channel_failing`. |
| `GET` | `/reliability?days=` | Per-provider MTTR, MTBF and the longest outage, plus incidents by weekday and hour — roadmap 12.2 and 12.3, over rows the poller already wrote. `{ days, providers: [{ providerId, incidents, mttrMinutes, resolved, mtbfMinutes, longestOutageMinutes, downtimeMinutes, previousIncidents }], byWeekdayHour }`. `mttrMinutes` averages only the incidents that have actually been resolved — an open one is left out rather than measured to now, which would report a provider mid-outage as terrible and then improve it the moment the outage ended — and `resolved` is that average's own sample size. `mtbfMinutes` is `null` below two incidents: one has nothing to be between. Every figure is `null` rather than `0` when the window cannot answer. `byWeekdayHour` is `[weekday][hour]`, Monday first, in the operator's zone, counted by when an incident *started*. Providers are worst first, by downtime. `forecast` (roadmap 6.7) is `{ basisDays, incidents, perWeek, probability }`: the chance, in whole percent and never above 99, of at least one incident in the next 7 days as `1 − e^(−rate × 7)`, with the rate taken over the last 90 days whatever `days` asks — `null` until the provider has been watched for 90 days. |
| `GET` | `/reliability/words?days=` | What keeps breaking (roadmap 6.9): `{ days, incidents, words, phrases, components }`. `words` and `phrases` are terms from the titles of incidents that started in the window, each `{ term, incidents, providers }` and counted once per incident; a phrase is a run of two or three words seen in at least two incidents, and a shorter one that only ever appears inside a longer one is dropped. `components` is `[{ providerId, componentId, name, badDays }]`, the selected components by days spent not operational, worst first. Titles only — update text is not stored. |
| `GET` | `/coincidence?days=` | Pairs of providers whose incidents overlap far more often than chance — roadmap 2.10, over rows the poller already wrote. `{ days, pairs: [{ providerId, otherId, together, incidents, rate, lift, declared }] }`. Not a causal claim: a shortlist of pairs worth declaring as a `dependsOn` (roadmap 2.9). `providerId` is the one with fewer incidents, and `together` of its `incidents` overlapped one of `otherId`'s ("7 of 9"). `lift` is `rate` over the share of the window `otherId` was itself open, so a provider that is always down, and overlaps everything, scores about 1 and is not listed. A pair needs at least 3 overlaps and a lift of 3. `declared` is `true` when either side already names the other. Best lift first. |
| `GET` | `/annotations?days=&from=&to=&provider=` | The operator's own timeline markers over a window — roadmap 12.1. `{ annotations: [{ id, at, label, colour, providerId, createdAt, createdBy }] }`, oldest first. `createdBy` is the name a trusted reverse proxy sent when the marker was made (`TRUSTED_PROXY`, roadmap 9.3), `null` without one. The window is asked for exactly as `/history` asks for one. `provider` **widens** rather than narrows: it returns that provider's markers *and* the fleet-wide ones, because a deploy that broke one provider's page is the marker wanted on its chart. |
| `POST` | `/annotations` | Writes one marker, `{ at, label, colour, providerId? }`. `at` is an ISO timestamp, `label` 1 to 120 characters, `colour` one of `accent`, `warn`, `danger`, `neutral` — token names, never a hex value, so a marker stays legible in both themes. Omitting `providerId` means the whole fleet, which a deploy usually is; naming an unknown provider is a `404`. Answers the stored marker, with `createdBy` filled in from the trusted proxy when there is one. Wiring a deploy pipeline to this endpoint is one line of CI, and it turns "was it our release or theirs?" into a glance. |
| `DELETE` | `/annotations/:id` | Removes one. `204` on success, `404` on an id that is not there — a stale id is never a silent no-op. |
| `GET` | `/incidents?provider=&state=&q=&days=&page=&pageSize=` | One page of the incident list: `{ active, page: { items, page, pageSize, total }, counts: { all, active, resolved } }`. `state` is `all` (default), `active` or `resolved`; `q` searches incident names, case-insensitively, and `days` keeps only incidents that started within that window (both narrow the page **and** the counts); `pageSize` defaults to 20 and is capped at 100. A nonsense `page`, `pageSize`, `state`, `q` or `days` falls back to the first page of everything rather than a 400. `counts` carries all three states whatever the filter, and `active` is the open list the dashboard's hero card shows on every page — outside the search, so a card cannot vanish while the operator types. |
| `GET` | `/incidents/timeline` | Every incident running at any point of a window, for the dashboard's Gantt — roadmap 4.12. `?days=7\|30\|90` (default `30`); answers `{ days, incidents: [{ providerId, incidentId, name, impact, startedAt, resolvedAt }] }`, not paged (capped at 5000), enabled providers only. An incident that began before the window and was still open in it is included. |
| `GET` | `/incidents/:providerId/:incidentId` | Detail: the incident, the observed timeline, the action log — what was sent about this incident, from its start until a few minutes after its end, not the fleet's latest sends — the provider's other open incidents, up to the last 500 polls (the page draws its strip from the newest 24 and the incident's shape over time from all of them), the operator's own notes on it (roadmap 5.3), and `revisions` — every field the provider edited after resolving it, `[{ field, before, after, observedAt }]` with `field` one of `impact`, `started_at`, `resolved_at` (roadmap 1.11). The incident carries `declaredAt` and `firstSeenAt` when they are known — roadmap 1.1, the two ends of its detection delay, and `cost` — the incident priced at the provider's `outageCostPerHour` (roadmap 6.3), `null` without one. |
| `POST` | `/incidents/:providerId/:incidentId/summary` | A plain-language summary of the provider's updates — roadmap 6.10, [3.36](configuration.md#336-incident-summaries--settings--ai-implementation). Body `{ locale? }`. `{ summary, model, updates, generatedAt }`; nothing is stored. `409` while AI is off or its key or CLI is missing, `422` when the provider posted no updates, `502` when its page or the model cannot be reached; the error carries a `code` (`not-configured`, `no-key`, `no-cli`, `refused`, `failed`, `updates`, `no-updates`). |
| `GET` | `/incidents/:providerId/:incidentId/postmortem.md` | The incident as a Markdown postmortem — roadmap 6.4, [3.34](configuration.md#334-the-postmortem-export): duration, cost, one UTC timeline of observations, provider edits, notifications, notes and annotations, and the overlapping providers with a Mermaid chart. Works on an open incident. `404` for an unknown incident. |
| `POST` | `/incidents/:providerId/:incidentId/notes` | Writes one note, `{ body }`, 1 to 2000 characters. The incident has to exist, so a typo in a URL cannot quietly accumulate notes about nothing. Answers the stored note. |
| `DELETE` | `/incidents/:providerId/:incidentId/notes/:id` | Removes one. Scoped to the incident it was written on: the same id addressed through another incident is a `404`, not a match. |
| `PUT` `DELETE` | `/incidents/:providerId/:incidentId/follow` | Follows an open incident, or stops — roadmap 3.6, [3.22](configuration.md#322-following-one-incident). While followed, every update reaches every enabled channel until it resolves, whatever the routing rules say; quiet hours still apply. Answers `{ followed }`; the detail above carries the same `followed`. A resolved incident is `409`, an unknown one `404`; `DELETE` is idempotent. |
| `GET` | `/export/incidents.csv?provider=&state=&q=&days=` | The incident search's own result as a download — the same filters `/incidents` takes, without paging: `provider_id,incident_id,name,impact,status,started_at,updated_at,resolved_at`. RFC 4180, so a name carrying a comma, a quote or a newline stays one field. Capped at 20 000 rows; a capped export answers with `X-IsItDown-Truncated: true` rather than looking complete. |
| `GET` | `/export/incidents.json?provider=&state=&q=&days=` | The same rows as `{ generatedAt, filter, count, truncated, incidents }` — `filter` echoes what the export was taken with, so a file found later still says what it is. |
| `GET` | `/export/history.csv?provider=&days=` | Uptime history as one row per provider per day: `provider_id,day,worst_status,uptime_pct`. `days` accepts `7`, `30` or `90`, like `/history`; `provider` narrows to one (`404` on an unknown id), and without it, every enabled provider. |
| `GET` | `/export/history.json?provider=&days=` | **Deprecated**, removed in 3.0 ([Deprecations](deprecations.md)). The same window as `{ generatedAt, days, providers }`, each provider carrying the buckets, the daily series and the window's percentages the charts are drawn from. |
| `GET` | `/export/trust.csv?days=` | **Deprecated**, removed in 3.0 ([Deprecations](deprecations.md)). One row per trust episode with the pair repeated on each: `probe_id,page_id,component_id,probe_down_at,probe_up_at,page_admitted_at,outcome,excluded,delay_minutes,observed_minutes,admitted_minutes,resolution_minutes`. |
| `GET` | `/export/trust.json?days=` | **Deprecated**, removed in 3.0 ([Deprecations](deprecations.md)). The cards with their episodes, as `{ generatedAt, days, vantagePoint, pairs }`. Carries what it excluded and why, the error bar the poll cadence imposes, and the fact that all of it was seen from one container on one network — this is the export that gets quoted at a provider, and a median with no error bar reads like a measurement rather than an observation. |
| `GET` | `/export/monthly.md?month=` | One calendar month written up as Markdown (roadmap 4.7): uptime, downtime, incident count and worst day per provider, the fleet figure, and every incident that was open at any point in the month. `month` is `YYYY-MM` and defaults to the current one; a month still running is reported as far as today and says so in the document rather than being refused. A provider with no samples that month reads `—`, never `0%`. |
| `GET` | `/export/monthly.html?month=` | The same month as one self-contained HTML page (roadmap 6.6): the same figures and order as the Markdown, plus an uptime bar per provider and a day-by-day strip, drawn as inline SVG. Served inline rather than as a download, with print styles and nothing fetched from the network — open it and use the browser's *Print → Save as PDF* to attach it to a mail. |
| `GET` | `/export/sla-evidence.md?provider=&month=` | One provider's month as evidence for an SLA credit claim (roadmap 6.5): the committed and measured uptime, the downtime the commitment allows against the downtime measured, every downtime window to the poll (UTC, rebuilt from the raw samples) with the provider's own incident references beside it, and the provider's incidents for the month. Says plainly whether the month is below target. Polls retention has already rolled up are counted as missing rather than read as uptime. `409` when the provider has no `slaTarget`, `404` for an unknown provider; `month` as above. The dashboard's error-budget card links it when the running month is below target. |
| `GET` | `/export/sla-evidence.json?provider=&month=` | **Deprecated**, removed in 3.0 ([Deprecations](deprecations.md)). The same evidence as JSON, for a ticketing system or a script. |
| `GET` | `/export/report-card.md?quarter=` | The quarterly vendor report card (roadmap 6.8): one row per provider with a grade A–E for availability, admission delay (from the trust card, ten outages needed), MTTR and incident count, never combined into one grade, then the fixed scale it was graded on. `quarter` is `YYYY-Qn` and defaults to the current one; a running quarter is covered up to today and flagged, a malformed or future one is a `400`. |
| `GET` | `/export/report-card.json?quarter=` | **Deprecated**, removed in 3.0 ([Deprecations](deprecations.md)). The same card as JSON, with the `scale` it was graded on. |
| `GET` | `/export/gatus.yaml` | The fleet as a Gatus `config.yaml` endpoint list (roadmap 17.4). Only `http`, `tcp` and `dns` probes have a Gatus equivalent — a status-page adapter is a document to read, not a thing Gatus can check itself, so it is skipped and counted in the file's own header rather than turned into a check against its status page. A disabled provider is included with `enabled: false`; a removed (soft-deleted) one is not included at all. A `dns` probe left on the system resolver is skipped too: Gatus needs an explicit server address to query. |
| `GET` | `/feeds/incidents.xml?provider=&state=&q=&days=` | The incident search's own result as an RSS 2.0 feed — roadmap 4.9. The same filters `/incidents` takes, newest 200, served inline so a reader subscribes instead of saving a file. Each item links back into the dashboard's own route for that incident, and its `guid` is the `provider/incident` pair rather than the link. |
| `GET` | `/feeds/incidents.ics?provider=&state=&q=&days=` | The same rows as an iCalendar file, one `VEVENT` per incident: it starts when the incident was first seen and ends when it resolved, or at the last update while it is still `TENTATIVE`. |
| `GET` | `/maintenances?provider=&days=` | Declared maintenance windows — running, upcoming and past — as `{ maintenances }`. `days` bounds how far back a closed window is still returned (default 90, max 365); `provider` narrows to one. Without `provider`, every enabled provider. Each row also carries `revision` (how many times the window changed since first seen) and `cancelledAt` (set when a window that had not started stopped being declared). |
| `GET` | `/feeds/maintenances.ics?provider=github,cloudflare` | Declared maintenance windows as an iCalendar file to subscribe to — roadmap 7.3. One `VEVENT` per window, the providers' and your own, upcoming and started in the last 30 days, newest 200. The `UID` is the window's own id, so a calendar redraws a moved window instead of duplicating it; `SEQUENCE` climbs on every change; a window the provider stops declaring before it starts stays in the file as `STATUS:CANCELLED`. `provider` takes a comma-separated list; omitted, every enabled provider. |
| `GET` | `/notifications?limit=` | What was actually sent, newest first. Capped at 200. |
| `GET` | `/notifications/log?state=&channel=&page=&pageSize=` | One page of the delivery log: `{ page: { items, page, pageSize, total }, counts: { all, sent, failed } }`. `state` is `all` (default), `sent` or `failed`; `channel` narrows to one channel; `pageSize` defaults to 25 and is capped at 200. A nonsense `page`, `pageSize` or `state` falls back rather than 400s. `counts` carries every outcome whatever the filter. Each item carries `attempts`: a failed send with more than one is a dead letter. |
| `GET` | `/notifications/:id/replay` | Why did I get this alert? (roadmap 5.12, [3.31](configuration.md#331-why-did-i-get-this-alert)) The delivery log row `id` is the one `/notifications/log` returns. The provider's saved readings are played back through the live diff engine, flap damping, routing and quiet hours, and the answer is `{ notification, replayedWith, replayable, available, reproduced, previous, trigger, path }`, `path` being the decisions in order. It replays with the settings in force **now** (`replayedWith: "current-settings"`): `reproduced: false` says they would not produce that alert, `available: false` says the readings were trimmed, `replayable: false` is a report or a failing channel. Sends nothing and records nothing. `400` for an id that is not a positive integer, `404` for a row that does not exist. |
| `GET` | `/config` | Services, polling settings (`adaptivePolling`, `adaptiveIntervalMinutes` and `calmCeilingMinutes` included), `retention`, `delivery` (quiet hours, digest, cap, `updateInPlace`, `maintenanceNotice` — see [3.8](configuration.md#38-delivery-policy--quiet-hours-digests-caps)), channels, routing, `publicPage` (`enabled`: whether `PUBLIC_PAGE` is on, roadmap 9.12), `installMethod` (`kubernetes`, `container` or `source`: how the instance runs, as far as it can tell, roadmap 10.14), `removed` — providers taken out but still restorable — and `managed` — what the file `CONFIG_SOURCE` names owns (roadmap 7.14): `{ source, services, channels, settings, routing, recipients, appliedAt, checkedAt, error }`, `null` when no file is followed. Any write to something in it answers `409`. Channel credentials appear as variable **names** with an `isSet` flag — never values. |
| `GET` | `/config/export` | The whole configuration as a Light edition `config.yml`, as a download (roadmap 4.3) — polling, delivery, services, routing and channels. Credentials leave as `${VAR}` references, never values, and `webpush` is skipped: a browser subscription has no meaning in an edition with no browser. The file starts the Light image as it stands. |
| `POST` | `/config/import` | The same file, read back. Takes the YAML as the request body (`text/yaml`) or as `{ yaml }`. Validated through the Light edition's own file schema before anything is written, so a bad file changes nothing; a literal credential is refused outright. A service the file does not mention is removed the way the dashboard removes one — soft, restorable, history intact — and an absent `routing` block leaves the rules alone. Answers `{ added, updated, removed, channels, routingRules, settings }`. |
| `POST` | `/config/import/preview` | What `POST /config/import` would do with the same body, without doing it (roadmap 5.9). Refuses exactly what the import refuses. `{ services: { added, removed, changed: [{ id, changes: [{ path, from, to }] }] }, settings: [{ path, from, to }], channels: [{ id, changes }], routing, recipients, empty }` — `routing` and `recipients` are `{ from, to }` counts when the file would replace them and `null` when it leaves them alone; `empty` is true when the import would change nothing. |
| `POST` | `/config/reconcile` | Reads the file `CONFIG_SOURCE` names again, now (roadmap 7.14, [3.2](configuration.md#following-a-configyml--config_source)). Answers `{ changes, managed }`, `managed` as in `GET /config`. `409` when no file is followed; `422` with the reason when the file cannot be read or applied, and then nothing has changed. |
| `GET` | `/config/history` | The configuration history (roadmap 5.7): every value a write moved, newest first, as `{ entries: [{ id, at, actor, method, route, kind, target, field, before, after, revertible }] }`. `kind` is `service`, `setting`, `channel`, `routing`, `recipients` or `credential`; a provider added or removed as a whole has `field: "*"`. Filter with `?kind=`, `?target=` and `?limit=` (1–500, default 100). The trail is derived by reading the configuration before and after each write, so every route is covered; the last 5000 entries are kept. `actor` is the name the trusted reverse proxy sent in `IDENTITY_HEADER` (roadmap 9.3; read only from an address in `TRUSTED_PROXY`), `local` otherwise. Credentials appear only as events — `set` or `cleared` — never as values. |
| `POST` | `/config/history/:id/revert` | Writes an entry's old value back. An ordinary write, so the revert is recorded too. `409` when the old value can no longer be written (a credential, a provider removed for good, a value the schema now refuses); `404` on an unknown id. |
| `GET` | `/config/tokens` | API tokens — roadmap 9.11: `{ tokens: [{ id, name, scopes, createdAt, lastUsedAt, revokedAt }] }`, oldest first, revoked ones included. Never the token, never its hash. `admin` scope. |
| `POST` | `/config/tokens` | `{ name, scopes }` → `201` with the same fields plus `token` (`iid_…`) — the only time it is shown. `name` 1 to 80 characters, `scopes` at least one of `read`, `annotations:write`, `mute`, `push`, `admin`. Audited as a credential, without its value. `admin` scope. |
| `DELETE` | `/config/tokens/:id` | Revokes a token: `204`, and it answers `401` from the next request on. Unknown or already revoked `404`. `admin` scope. |
| `GET` | `/config/snapshots` | Named configuration snapshots (roadmap 5.8), newest first: `{ snapshots: [{ id, name, createdAt, services }] }`. |
| `POST` | `/config/snapshots` | Saves the configuration as it stands, as the `config.yml` export kept under `{ name }` (1–80 characters, unique). `201` with the new entry, `409` when the name is taken. Credentials are `${VAR}` references in it, so nothing secret is stored; history is never part of a snapshot. |
| `GET` | `/config/snapshots/:id/preview` | What restoring the snapshot would change — the same diff as `/config/import/preview`. |
| `POST` | `/config/snapshots/:id/restore` | Puts the snapshot back through the file import. The configuration it replaces is first saved as `Before restoring <name> <time>`, so a restore is undoable. `{ report, safety }`. |
| `DELETE` | `/config/snapshots/:id` | Deletes a snapshot. |
| `GET` | `/config/backup` | The whole database as one file (roadmap 4.4), taken with `VACUUM INTO` so it is a consistent snapshot rather than a file being written to as it is read. Downloads as `isitdown-<date>.db`, and carries `X-IsItDown-Secrets: excluded`: the channel credentials live in `secrets.env` beside the database and stay there. The web-push VAPID key pair (two `settings` rows) is left out too, and a restore keeps the target instance's own pair. |
| `GET` | `/config/backup/schedule` | Scheduled backups (roadmap 10.1): `{ cron, keep, dir, source: { cron, keep }, uploads: [{ kind, label }], nextAt, lastAttemptAt, lastOkAt, lastFile, lastError }`. `cron` is empty while they are off; `source` is `env` for a field `BACKUP_CRON` / `BACKUP_KEEP` sets. Upload targets are listed by label, never with their keys. |
| `PUT` | `/config/backup/schedule` | `{ cron?, keep? }`. A cron expression that is not one is a 400 naming the field; a field the environment sets is a 409. Answers the schedule as it now stands, the next run armed. |
| `POST` | `/config/backup/run` | A scheduled backup now — same folder, rotation and uploads. Answers the schedule; 500 with `lastError` when the copy failed. |
| `POST` | `/config/restore` | That file, put back. Send the bytes as `application/octet-stream`. Checked before anything is deleted — the SQLite magic, the tables, and a schema version that may be older but never newer than this build reads — then brought up to the current schema as its own database and copied in table by table inside one transaction, so no restart is needed and a failure half way leaves the database as it was. Replaces every row this edition stores; `secrets.env` is untouched. Answers `{ tables, fromSchemaVersion, schemaVersion, secretsKept }`. |
| `GET` | `/config/catalog` | The provider catalog in force (roadmap 5.11): `{ providers: [{ id, name, adapter, baseUrl, configured }] }`. Answered from memory — the list the image shipped, or, with catalog updates on (roadmap 2.2), the last signed copy downloaded in the background when it is newer; no request leaves the server to answer it. `configured` marks an id already watched: the row stays in the menu saying so rather than disappearing from it. Detection stays the path for a page the list does not have. |
| `GET` | `/config/catalog/proposals` | Configured providers whose catalog entry has moved — roadmap 2.2. `{ proposals: [{ serviceId, name, from: { adapter, baseUrl }, to: { adapter, baseUrl } }] }`, empty unless a downloaded catalog is in force. Never applied by the server: accepting one is `PATCH /config/services/:id` with `to`. |
| `POST` | `/config/catalog/proposals/:id/dismiss` | Turns one proposal down for the exact value it offers — `204`, or `404` when there is none. The catalog moving again asks again. |
| `POST` | `/config/discover` | A project's files mapped onto the catalog in force — roadmap 2.3, the same function as `isitdown discover`. Body `{ files: [{ path, content }] }`, 1 to 50 files inside the 64 kB body limit. `{ providers: [{ entry, evidence: [{ file, found }], configured }], unmatchedHosts, files }`. Nothing is added and nothing is fetched. |
| `POST` | `/config/import/neighbour?from=` | Another monitoring tool's export read into proposed providers — roadmap 2.4, the same function as `isitdown import` ([10.3](cli.md#103-isitdown-import)). The body is an Uptime Kuma backup, a Gatus `config.yaml`, a Statping export or a StatusGator monitor list — as a text body (up to 256 kB), as `{ content }`, or as the export's own JSON. `from` is `uptimekuma`, `gatus`, `statping` or `statusgator`; absent, it is detected. `{ tool, services: [{ source, type, kind, service, notes, configured }], skipped: [{ source, type, reason, detail }] }`, `kind` being `probe`, `page` or `heartbeat`. Nothing is added and nothing is fetched. |
| `POST` | `/config/services` | Add a service. `201`, or `409` on a duplicate id, or `400` naming the invalid field. |
| `PATCH` | `/config/services` | Edit several services at once — roadmap 5.5. `{ ids, patch, addTags?, removeTags? }`: `patch` takes only the fleet-wide fields (`enabled`, `intervalMinutes`, `group`, `mutedUntil`, `tags`; `null` clears), `addTags` / `removeTags` change each service's own tags instead of replacing them. All or nothing: `404` naming any unknown id, `400` for a field that is not fleet-wide or a cadence a service's adapter refuses, and nothing is written. `{ services }` on success. |
| `POST` | `/config/services/detect` | Which adapter reads the page at `{ url }`, and the base URL that adapter wants: `{ adapter, baseUrl, probes }`. Tries the shapes IsItDown already reads, in order (Statuspage's `/api/v2/summary.json`, Instatus's `/summary.json`, Better Stack's `/index.json`, Cachet's `/api/v1/components`, Uptime Kuma's `/api/status-page/default`, an Uptime.com page's `/ajax`, then a feed), and recognises the four single-provider adapters by host with no request at all. A page nothing recognised is a `200` with `adapter: null` and the probes it tried — only an unusable URL is a `400`. Records nothing and notifies nothing. |
| `POST` | `/config/services/preview-components` | The component list of a provider that is not saved yet, from the form's own `{ adapter, baseUrl }` — what the component picker shows. `{ supported, components }`; `supported: false` with an empty list when the adapter cannot list components. `400` on an unknown adapter, `502` with the adapter's own message when the page cannot be read. Records nothing and notifies nothing. |
| `PATCH` `DELETE` | `/config/services/:id` | Edit, or remove. A removal is a **soft delete**: the provider leaves the dashboard and the poll cycle at once, and the response says how long it stays restorable (`{ removed, removedAt, restoreUntil }`). `404` on an id that is unknown or already removed. |
| `GET` | `/config/services/:id/impact` | What a permanent removal would take, read before the confirmation names it: `{ samples, componentSamples, incidents, maintenances, routingRules, historyDays }`. `404` on an unknown id. |
| `POST` | `/config/services/:id/restore` | Undo a removal inside its window. Nothing was taken, so nothing is rebuilt; the gap in history from the days it was removed is backfilled. `404` if it is not a removed service. |
| `DELETE` | `/config/services/:id/permanently` | The destructive half, on its own path so nothing reaches it by accident: cascades to that provider's samples, incidents, maintenances, state and routing rules. This also happens on its own once the restore window closes. |
| `PATCH` | `/config/settings` | Polling settings — including `adaptivePolling`, `adaptiveIntervalMinutes` (1–1440) and `calmCeilingMinutes` (0–15) — `retentionDays`, how long history is kept, 7 to 3650 days, and `delivery`, the policy of [3.8](configuration.md#38-delivery-policy--quiet-hours-digests-caps). The delivery patch is partial at every level, so one field can be changed without writing back the rest. Two switches sit beside them: `updateCheckEnabled` (roadmap 15.11a) and `catalogFeedEnabled` (roadmap 2.2) — turning the second on starts a catalog check at once, in the background. `GET /config` reports both, with their last result, as `updateCheck` and `catalogFeed`. |
| `PUT` | `/config/routing` | Replaces every routing rule at once, in order — `{ rules }`. A rule naming a channel that does not exist is a `400` that says which rule, and nothing is written. Answers the stored routing, as `GET /config` carries it. |
| `PUT` | `/config/recipients` | Replaces every recipient at once — roadmap 3.5, [3.21](configuration.md#321-recipients--one-person-several-channels): `{ recipients: [{ id, name, channels }] }`, channels in order of preference. At least two channels each, a channel in at most one recipient, every channel one that exists — anything else is `400` and writes nothing. Answers the stored list; `GET /config` carries it as `recipients`. |
| `GET` | `/config/ai` | Settings → AI implementation (roadmap 6.10): `{ provider, model, baseUrl, defaults, key, cliToken, claudeCli }`, each credential `{ envVar, set, saved }`. Never carries a value; `saved` is true only when the dashboard saved it. |
| `GET` | `/config/ai/models` | The model menu's choices for the chosen provider: `{ models: [{ id, label }], error? }`. Anthropic: the API's own list once a key is saved, a fixed list of current models before. OpenAI-compatible: the server's `/models`. Local CLI: `opus`, `sonnet`, `haiku`. A list that cannot be read comes back with `error` beside the fallback, never as a failure. |
| `PATCH` | `/config/ai` | `{ provider?, model?, baseUrl? }` — `provider` is `off`, `anthropic`, `openai` or `claude-cli`; a blank `baseUrl` means OpenAI's own endpoint. |
| `PUT` | `/config/ai/:credential` | `{ value }`, write-only, audited as set without its value. `key` is saved as `AI_API_KEY`, `cli-token` (from `claude setup-token`) as `CLAUDE_CODE_OAUTH_TOKEN`, in the secrets file beside the database. Any other name is a `404`. |
| `DELETE` | `/config/ai/:credential` | Forgets a saved credential. `409` when it comes from the container's environment instead. |
| `GET` | `/config/series` | The operator's own metrics (roadmap 6.11): `{ series: [{ id, name, unit, source, url, query, points, createdAt }] }`. |
| `POST` | `/config/series` | `{ source: "prometheus", name, unit?, url, query }` or `{ source: "csv", name, unit?, csv }`. A Prometheus series stores only where to ask; a CSV one stores its `timestamp,value` rows (ISO 8601 or Unix seconds, header allowed, up to 50,000 — an unreadable row is a `400` naming its line). At most 10. `201` with the stored series. |
| `DELETE` | `/config/series/:id` | Removes a series and its points. `204`. |
| `GET` | `/series/:id?from=&to=` | One series over a window (ISO 8601, at most 400 days), thinned to about 300 points keeping each bucket's largest value. Prometheus is asked with `query_range`; the query must return one series (wrap it in `sum(...)`), and a bearer token comes from `PROMETHEUS_TOKEN`. `502` when Prometheus refuses or cannot be reached. |
| `GET` | `/config/release-notes` | What's new — roadmap 10.15: `{ currentVersion, releases }`, the running version's notes and up to nine before it, newest first, read from the `CHANGELOG.md` shipped with the build. Each release is `{ version, date, sections }`, each section `{ surface, items: [{ emoji, text }] }`, features, fixes and speed-ups only. No network. |
| `GET` | `/config/update-check/notes` | The newer version's notes — roadmap 10.15: `{ version, url, date, sections }`, read from its GitHub release the first time they are asked for, then kept. `404` unless the update check is on and has found a newer version; `sections: null` when GitHub did not answer, with `url` still the release's page. |
| `GET` | `/config/usage-report` | The opt-in usage report — roadmap 16.3, [Deprecations §13.2](deprecations.md#132-telling-us-what-you-use): `{ edition, version, providers: { total, enabled, byAdapter }, channels, delivery, routingRules, recipients, features, deprecatedInUse }`. Counts and ids only; read when the operator asks, sent nowhere. |
| `GET` | `/config/storage` | What retention costs: the database's size on disk, the sample count, measured bytes per sample (`measured: false` when the database is too small to measure and the server's own figure stands in), and samples a day at the current provider count and interval. |
| `POST` | `/config/storage/maintenance` | `PRAGMA integrity_check`, then `VACUUM` — roadmap 6.13. Answers `{ ok, integrity, bytesBefore, bytesAfter, reclaimed, durationMs }`. A failed check is `200` with `ok: false` and sqlite's own words: the file was checked, not rewritten. Deletes nothing. |
| `GET` | `/config/health` | Installation health (roadmap 5.15 and 5.16): `{ abandoned, checks }`. `abandoned` lists providers switched off, or never read successfully, for 30 days — `{ id, name, reason, since }` with `reason` `disabled` or `failing`. `checks` is the checklist — `channels`, `channel-test`, `backup`, `retention`, `version`, `token` — each `{ id, state, fix, days? }` with `state` `ok`, `warn` or `unknown` (an update check that is off or has not answered) and `fix` a dashboard route or a link to the manual. Read-only. |
| `PATCH` | `/config/channels/:id` | Enable/disable, set variable names, and set the channel's own `locale` ([3.11](configuration.md#311-per-channel-locale-and-template)) and `template` ([3.11](configuration.md#311-per-channel-locale-and-template)). **Refuses** a literal secret. An empty string clears the locale or the template back to the default; a template naming an unknown token is a `400` that says which. |
| `PUT` | `/config/channels/:id/secrets` | Save credential **values** — `{"fields":{"<field>":"<value>"}}`. Write-only: the value goes to `secrets.env` beside the database and into the process environment, effective immediately, and the response is the usual names-and-`isSet` shape. `400` for an unknown field or an unusable value. |
| `DELETE` | `/config/channels/:id/secrets/:field` | Forget a saved value. `409` if the variable came from the container's environment instead. |
| `POST` | `/config/services/:id/test` | One live fetch against that provider. Records nothing. |
| `POST` | `/config/channels/:id/test` | One test notification, through the dispatcher. |
| `GET` | `/config/push` | The web push channel's VAPID public key, `{ publicKey }`: what a browser needs to subscribe. The private half never leaves the process. |
| `GET` `POST` | `/config/push/subscriptions` | The subscribed browsers, as `{ devices }` (`id`, `label`, `createdAt` — never the endpoint or its keys). `POST` stores one, `{ endpoint, keys: { p256dh, auth }, label }`, `endpoint` an `https://` address; `201` with the updated list, `400` naming the invalid field. |
| `DELETE` | `/config/push/subscriptions/:id` | Forgets one browser. `204`, or `404` on an unknown device. |
| `GET` `PATCH` | `/api/preferences` | `{ theme, accentColor, instanceName, logoUrl, uiLocale, notificationLocale, mapView, density, fleetOrder, groupOrder, timeZone, lastSeenAt, seenVersion }`. `theme` is `light`, `dark`, `system` or one of the variants `contrast`, `colorblind`, `oled` (roadmap 4.18). `accentColor` is `#rrggbb` or `""` for the product's own, `instanceName` is up to 40 characters, and `logoUrl` is an `http(s)` address or a path starting with a single `/` (roadmap 4.19) — anything else, `data:` and `javascript:` included, is refused; an empty string puts the default back. `lastSeenAt` is when the Overview's "while you were away" summary (roadmap 4.4) was last acknowledged, ISO 8601 or `null` for never; `null` in a `PATCH` clears it. `seenVersion` is the version whose "What's new" card (roadmap 10.15) was last closed, `null` on a fresh install; `null` in a `PATCH` clears it. `density` is `comfortable` or `compact` — how tightly the fleet lists pack (roadmap 13.1), stored rather than derived from the viewport because it is about how many providers there are. `fleetOrder` and `groupOrder` are the operator's manual order for providers and groups (roadmap 4.24): lists of distinct slugs, `[]` for the automatic order. `/status` returns its `providers` and `groups` in that order; an id not listed follows the listed ones in the automatic order. `timeZone` is `auto` — this browser's own — or an IANA name; anything the runtime cannot format a date in is refused. |
| `GET` | `/dashboards/default` | The Overview's widget layout (roadmap 4.1): `{ id, name, layout, isDefault, updatedAt }`, where `layout` is `{ version: 1, widgets: [{ id, type, width, props }] }`. One never customised answers the built-in layout with `isDefault: true`; a stored one this version cannot read answers the same, plus `layoutInvalid: true`. |
| `PUT` | `/dashboards/default` | Saves a layout, `{ layout, updatedAt }`, `updatedAt` being the version the edit started from. `400` names the field at fault (`layout.widgets.0.width: …`); `409` means someone saved since, and carries their copy as `current`. |
| `DELETE` | `/dashboards/default/layout` | Forgets the customisation: the Overview follows the built-in layout again. Answers the dashboard as `GET` would. |
| `GET` | `/dashboards` | Every named dashboard, in the rail's order (roadmap 4.2): `[{ id, name, home, isDefault, updatedAt }]`, no layouts. Exactly one is `home`, the one the Overview opens on; `GET /dashboards/:id` carries the same `home`. The three routes above take any of these ids in place of `default`. |
| `POST` | `/dashboards` | Creates one, `{ name, layout? }`. The id comes from the name (`Vendor che pago` is `vendor-che-pago`) and never changes, so a rename does not break a bookmark. No `layout` follows the built-in one. `409` when the name is taken (ignoring case) or there are already 20. |
| `PATCH` | `/dashboards/:id` | Renames it or makes it home, `{ name?, home?: true }`. Neither moves `updatedAt`, so an edit open in another tab still saves. Home is handed over, never put down: `home: false` is a `400`. |
| `DELETE` | `/dashboards/:id` | Deletes it. If it was home, the first one left becomes home; the last dashboard cannot be deleted (`409`). Answers the removed row, `{ id, name, layout, position, home }`, for Undo. |
| `POST` | `/dashboards/restore` | Undoes a delete: takes back what `DELETE` answered, with the same id, at the same place in the rail, home again if it was. `409` if that id or name has been taken since. |
| `GET` | `/dashboards/:id/export` | The dashboard as a file to share: `{ format: "isitdown.dashboard", version: 1, name, layout }`, sent as an attachment. One following the built-in layout exports what it draws, not a placeholder. |
| `POST` | `/dashboards/import` | Creates a dashboard from that file. A name already in use is numbered — `Overview (2)` — rather than refused; anything that is not an export is a `400` naming what is wrong. |
| `GET` | `/debug/adapters` | Adapter diagnostics: per provider, its adapter, base URL and options, and the last twenty read outcomes (duration, attempts, whether it was a `304`, and the error in full). In memory — diagnostics for the run in front of you, not history, so a restart empties it. |
| `GET` | `/debug/adapters/:id/explain` | Why a provider shows the status it shows (roadmap 5.11): `{ id, name, adapter, reading, components, rule, told, damping }` — the last reading (`null` for a provider nothing has read yet), its components, the rule that folded them (`scoped` to the selection, or `overall`), the status the operator was last told, and flap damping as `{ confirmSamples, count, held }`. Read off the state the poller already keeps: it never polls, so `404` only for an unknown id. |
| `POST` | `/debug/adapters/:id/probe` | One read of that provider's page, right now, reported in full: the whole parsed reading on success, the adapter's own error on failure (as `200` with `ok: false`, like the connection test). Records nothing and notifies nothing. `404` on an unknown id. |
| `POST` | `/config/services/preview-read` | One read of a provider that is not saved yet (roadmap 5.10), from the form's own `adapter`, `baseUrl`, `options`, `components` and `scopeToComponents` — the same read as `/debug/adapters/:id/probe`, so a wrong selector or base URL shows before the first cycle. `{ ok, durationMs, status }` on success, `{ ok: false, durationMs, error }` when the page cannot be read (still `200`); `400` on an unknown adapter or options the adapter refuses. Records nothing and notifies nothing. |
| `POST` | `/providers/:id/ack` | Says you are on a provider's current trouble — roadmap 3.1. What a web push toast's *I'm on it* button calls. Answers `{ newly, by, at }`: the first press wins, a second answers `newly: false` with who got there first. Lets go by itself once the provider is operational with nothing open. Unknown provider `404`. Read-only API token holders cannot call it. |
| `POST` | `/providers/:id/mute` | Mutes a provider — roadmap 3.1. What the toast's *Mute 2h* calls. Writes the same `mutedUntil` the dashboard's mute button does and answers `{ mutedUntil }`. Optional body `{ minutes }`, 1 to 43200, default 120. Unknown provider `404`. Read-only API token holders cannot call it. |
| `DELETE` | `/providers/:id/mute` | Unmutes a provider now — roadmap 12.1, what `isitdown unmute` calls. Answers `{ mutedUntil: null }`; unknown provider `404`. Needs the `mute` scope. |
| `GET` | `/drills/current` | The running fire drill, or else the last one — roadmap 15.10. `{ drill, reached }`: `drill` is `{ id, providerId, startedAt, endsAt, endedAt }` (`endedAt` null while it runs) or null when there has never been one; `reached` is `[{ channel, sent, failed }]`, read off the delivery log. |
| `POST` | `/drills` | Starts a fire drill — roadmap 15.10. `{ providerId, minutes? }`, 1 to 120, default 15. The diff engine announces a pretend major outage of the provider through the real routing, quiet hours, escalation and channels, every message headed by the drill marker; after `minutes` the all-clear follows on its own. Nothing is written to the history, the uptime or the provider's state; the messages stay in the delivery log, marked `drill: true`. Sends real messages to real people. `201 { drill }`; `409` while another drill runs; unknown provider `404`. `admin` only. |
| `POST` | `/drills/:id/end` | Ends a running drill now and sends its all-clear. `{ drill }`; `404` when it is not running. `admin` only. |
| `POST` | `/push/:providerId?token=` | A provider's own webhook — roadmap 2.10. Registered as the subscriber URL on a Statuspage page; the body is a trigger, not a reading, so the provider is then read through its adapter and goes through the same diff engine a scheduled cycle does. Needs `PUSH_TOKEN` set and matched, or `404`/`401`. Posts within ten seconds of one another are `202 coalesced`. The one route the read-only API token does not gate. See [3.15](configuration.md#315-provider-push-instead-of-poll). |
| `GET` | `/config/provider-push` | What subscribing each provider's webhook takes — roadmap 1.2. `{ enabled, tokenRevealed, providers: [{ providerId, eligible, url, lastReceivedAt, received }] }`. `enabled` is whether `PUSH_TOKEN` is set, `eligible` whether the provider is enabled and the dashboard has a subscription guide for its adapter (Atlassian Statuspage today), `url` the address to paste — `null` unless both are true. The URL carries the push token only for a request that could also write; a read-only `API_TOKEN` holder gets `<PUSH_TOKEN>` in its place, and `tokenRevealed` says which. `lastReceivedAt` and `received` count every accepted post, coalesced ones included, and survive a restart: Statuspage sends no test event, so a real post arriving is the only proof a subscription works. |
| `GET`, `POST` | `/heartbeat/:providerId?token=` | A job's dead-man's-switch ping — roadmap 2.5. Records the call and reads that one `heartbeat` provider now, so a late job that has called resolves at once; the verdict is the adapter's, through the diff engine. Needs `HEARTBEAT_TOKEN` set and matched, or `404`/`401`; a provider that is not an enabled heartbeat is `404`. Calls within ten seconds of a read are `202 recorded`. Not gated by the read-only API token. See [3.19](configuration.md#319-heartbeats--the-dead-mans-switch). |
| `GET` | `/config/heartbeats` | Every heartbeat provider's ping URL — roadmap 2.5. `{ enabled, tokenRevealed, heartbeats: [{ providerId, url, lastPingAt, pings }] }`. `enabled` is whether `HEARTBEAT_TOKEN` is set; `url` is `null` while it is not, or while the provider is disabled. The token is in the URL only for a request that could also write; a read-only `API_TOKEN` holder gets `<HEARTBEAT_TOKEN>`, and `tokenRevealed` says which. |
| `POST` | `/poll` | Run a cycle now, through the scheduler. Returns the cycle summary. Optional body `{ provider }` reads that one provider alone and leaves the schedule as it is (roadmap 12.1, `isitdown poll <provider>`); unknown provider `404`. |
| `GET` | `/events` | Server-sent events, one long-lived response per open tab. `hello` on connect (`lastPollAt`, `nextPollAt`, `serverNow`, and the stream's position: `stream`, `seq`), then `cycle` as each cycle finishes (`finishedAt`, `providers`, `failed`, `changedProviders`, and `status` — the `/status` rows the cycle moved, roadmap 8.7), and `schedule` (`nextPollAt`) once the scheduler has armed the next deadline. Every event carries `seq`. Not JSON — see [6.5](#65-live-updates). |
| `GET` | `/metrics` | Prometheus exposition. The one non-JSON endpoint — see [6.4](#64-prometheus-metrics). |
| `GET` | `/badge.svg` | An SVG badge for the whole fleet: the worst reading anything is showing. Not JSON — see [6.6](#66-badges-and-the-widget-summary). |
| `GET` | `/badge/:providerId.svg` | The same for one provider. `404` (still as a badge) when nothing knows that id. |
| `GET` | `/widget` | One flat summary object for a homelab dashboard's custom-API widget — see [6.6](#66-badges-and-the-widget-summary). |
| `GET` | `/render/fleet.png`, `/render/fleet.svg` | The fleet as a still black-and-white picture (roadmap 4.25), for an e-ink frame, a TRMNL, a kiosk Kindle or a chat. `?w=` and `?h=` set the size in pixels, clamped to 200–2000 (default 800×480). Not JSON — see [6.6](#66-badges-and-the-widget-summary). |
| `GET` | `/homeassistant` | One flat object per provider for Home Assistant's `rest` integration (roadmap 4.12): `state` is `ON` for anything but operational, which is what `device_class: problem` expects, plus a `fleet` sensor that is on when anything is. Keyed by provider id, so a `value_template` reads `value_json.providers.github.state` rather than searching a list. |
| `GET` | `/homeassistant/configuration.yaml` | That fleet's Home Assistant configuration, generated and ready to paste: one `rest` resource, one binary sensor per provider. |
| `GET` | `/openapi.json` | The whole API, machine-readable (roadmap 4.10) — OpenAPI 3.1, for a generated client. |
| `GET` | `/openapi.yaml` | The same document as YAML, for reading. |
| `GET` | `/` | The dashboard. |

### 6.1 The OpenAPI document

`GET /openapi.json` (and `/openapi.yaml`, the same document) describes every
route on this page in OpenAPI 3.1 — roadmap 4.10. It is served by the instance
rather than only committed to the repository, so the spec a client is generated
against is the one that instance implements.

It is written by hand in `src/ui/openapi.ts` and the per-area modules under
`src/ui/openapi/`, deliberately: Express routes carry no type information about
what they answer with, and a spec inferred from them would describe every
payload as `object` and be worth nothing to a generated client. Three checks
keep it honest (roadmap 13.3):

- `test/ui/openapi.test.ts` walks the running app's own router and fails when a
  route is registered without being described, or described without existing.
- `test/helpers/openapiContract.ts` rides along every server and integration
  test (`node --import`): each JSON response a test provokes is validated
  against the schema documented for its route and status. The check reads every
  object schema as closed, so a field the code adds and the spec does not name
  fails CI; the published document stays open, so a new field is not a
  breaking change for a client. An object that really is a map says so with
  `additionalProperties`.
- `test/ui/openapi.requests.test.ts` generates bodies the spec rules out — the
  wrong JSON type, a required field missing, a field of the wrong type, a value
  outside its enum — and expects the `400` every operation with a body
  documents.

`info.version` is the *API contract's* version, not the product's: a client
generated against this document has no reason to be regenerated because the
dashboard's CSS changed.

No security scheme is declared, and that is a statement rather than an
omission: IsItDown is a single-operator dashboard bound to the machine it runs
on (see the non-goals in `README.md`).

### 6.2 Home Assistant

`GET /homeassistant/configuration.yaml` writes the block to paste into Home
Assistant's `configuration.yaml`, for the fleet this instance is watching right
now — one `rest` resource and one binary sensor per provider, plus a fleet
sensor that is on when anything at all is not operational:

```yaml
rest:
  - resource: "http://isitdown:3000/homeassistant"
    scan_interval: 60
    binary_sensor:
      - name: "IsItDown GitHub"
        unique_id: isitdown_github
        device_class: problem
        value_template: "{{ value_json.providers.github.state }}"
```

It is generated rather than written out here because the interesting part is one
block per provider, and transcribing eight of them from a table is how one
entity ends up pointing at the wrong key. The resource URL is the address the
request came in on: inside Home Assistant's own container, `localhost` means
Home Assistant.

This is the way with no broker: one request feeds every sensor — Home
Assistant fetches the resource once per `scan_interval` and each template reads
its own key out of it — and the whole thing is a SQLite read that never touches
a provider. With a broker already running (the Mosquitto add-on, say), MQTT
discovery does the same with nothing to paste, and in the Light edition too:
the mqtt channel's `discovery` switch
([configuration](configuration.md#36-notification-channels), roadmap 7.6). IsItDown
speaks MQTT itself, so neither way adds a runtime dependency.

### 6.3 History backfill

At startup — and whenever a provider is added from the dashboard — the UI
edition reconstructs up to 90 days of history from the provider's public
incident feed (`/api/v2/incidents.json` for Statuspage-based providers), so
the uptime bars are not empty on a fresh container.

It runs alongside the first poll cycle, not ahead of it: the server answers,
`/ready` passes and the first cycle starts while the history is still being
read (at 500 providers that takes about a minute). Until it is done
`/status` and `/health` carry `backfilling: true`, and the dashboard says
the bars are still filling in, then re-reads them when it finishes.

Reconstructed history is derived, not measured: a day is marked degraded or
down only when a known incident overlapped it, and covered days without
incidents are assumed operational. The public feed returns at most its 50
most recent incidents, so coverage varies per provider; days older than the
feed's reach stay grey ("no data") and are excluded from the uptime
percentages. Backfill never triggers notifications and never overwrites
observed samples.

### 6.4 Prometheus metrics

`GET /metrics` answers in the Prometheus text exposition format
(`text/plain; version=0.0.4`), so any Prometheus can scrape IsItDown with no
adapter in between:

```yaml
scrape_configs:
  - job_name: isitdown
    static_configs:
      - targets: ["isitdown-ui:3000"]
```

Like `/status`, a scrape is a pure read of stored state and never reaches a
provider, so scraping every 15 seconds costs nothing upstream. Only enabled
providers are exported: a disabled one has rows in the database but no cycle
will ever refresh them, and an alert on a frozen gauge is worse than no series.

The Light edition exports the same series on its optional `LIGHT_HTTP_PORT`
(roadmap 11.1, see
[3.1](configuration.md#health-metrics-and-a-badge--light_http_port)), all but
`isitdown_rate_limited_total`: it has no rate-limited route to count.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `isitdown_providers_total` | gauge | — | Providers currently being polled. |
| `isitdown_provider_up` | gauge | `provider`, `name` | `1` when the provider reports itself fully operational, `0` otherwise — including before its first poll. |
| `isitdown_provider_status` | gauge | `provider`, `status` | `1` on the current normalised status, `0` on the other four. Tells `degraded` apart from `major_outage`, which `_up` cannot. |
| `isitdown_provider_active_incidents` | gauge | `provider` | Open incidents on that provider's status page. |
| `isitdown_provider_failure_count` | gauge | `provider` | Consecutive failed poll cycles. Non-zero means *our own* view is degraded, not that the provider is down. |
| `isitdown_provider_last_fetch_timestamp_seconds` | gauge | `provider` | When its status was last read successfully. Absent until the first success. |
| `isitdown_poll_duration_seconds` | gauge | `provider` | How long its last poll took, retries included. |
| `isitdown_polls_total` | counter | `provider`, `outcome` | Polls attempted since start, `outcome` being `success` or `failure`. |
| `isitdown_notifications_total` | counter | `channel`, `outcome` | Delivery attempts since start, `outcome` being `sent` or `failed`. |
| `isitdown_rate_limited_total` | counter | `kind` | Requests refused with `429` since start, by bucket: `push`, `outbound` or `write` (roadmap 9.9, `RATE_LIMITS`). Every bucket is exported from zero. |
| `isitdown_last_cycle_timestamp_seconds` | gauge | — | When the last cycle finished. Absent until this process has run one. |

The counters are per process, not per database: they start at zero on restart —
which is what Prometheus expects of a counter — rather than being derived from
the `notifications` table, which is pruned with the rest of the history and
would make a counter go backwards.

Two alerts worth having, and neither is "provider is down":

```yaml
groups:
  - name: isitdown
    rules:
      # The provider says it is down, and has for ten minutes.
      - alert: ProviderDown
        expr: isitdown_provider_up == 0
        for: 10m
      # Our own monitoring is blind — no successful cycle in fifteen minutes.
      - alert: IsItDownStalled
        expr: time() - isitdown_last_cycle_timestamp_seconds > 900
```

A Grafana dashboard is committed alongside them (roadmap 4.14):
`docs/grafana/isitdown.json`. Import it with **Dashboards → New → Import →
Upload JSON**, then pick the Prometheus that scrapes IsItDown — the file carries
a datasource variable rather than a hardcoded uid, so nothing has to be edited
first. Three rows: the fleet (providers polled, providers not operational, open
incidents, time since the last cycle, providers we have gone blind on) over a
per-provider status timeline, polling (duration and failure rate per provider),
and notifications (deliveries per channel and outcome, and a day's failures per
channel). A test checks every query in the file against the metric names
`/metrics` actually exports, so a renamed series fails the build rather than
quietly emptying a panel. The dashboard also overlays the annotations the
`grafana` channel writes (roadmap 7.2, [Configuration
§3.6](configuration.md#36-notification-channels)): turn that channel on and a
provider's outage shows as a region across every panel.

There is no authentication: this is a local, single-operator dashboard. Do not
publish port 3000 to a network you do not trust.

---

### 6.5 Live updates

The dashboard is pushed to rather than polling: it opens `/events` once,
patches its copy of `/status` with what a cycle moved, and re-reads the rest
an event names.

```bash
curl -N localhost:3000/events
#   event: hello
#   data: {"lastPollAt":"...","nextPollAt":"...","serverNow":"...","stream":"...","seq":12}
#   event: cycle
#   data: {"startedAt":"...","finishedAt":"...","providers":4,"failed":0,"changedProviders":["github"],
#          "status":{"providers":[{"id":"github",...}],"reads":{"base":"...","offsets":[null,0,1830,412]},
#                    "pollIntervalMinutes":3,"lastPollAt":"...","backfilling":false},"seq":13}
#   event: schedule
#   data: {"nextPollAt":"...","serverNow":"...","seq":14}
```

Server-sent events, not a WebSocket: nothing the dashboard sends needs a socket
— every write it makes is already an HTTP request — and SSE rides plain HTTP
with reconnection handled by the browser, so it costs no new dependency.

Since roadmap 8.7 a cycle event carries `status`: the `/status` rows that cycle
moved, whole and built by the same function as the route, plus `reads` — rows
read again without changing, as one instant and each row's offset from it in
milliseconds, in fleet order (`null` for a row that did not move). The stream is
not compressed, so the read times travel compactly. The dashboard patches its
copy instead of re-reading the fleet; the next deadline follows as `schedule`,
because the scheduler arms it only after the cycle event has gone out. On a
100-provider fleet a cycle that moves one provider sends about 1.4 KB, where the
re-read it replaces was a request plus about 2 KB of gzipped `/status`.

Patches only add up applied in order, every one of them, so every event is
numbered. A tab that skips a number, or reconnects to a `hello` whose `stream`
or `seq` is not where it left off (a restart, a cycle missed while it was
away), throws its copy away and re-reads everything. So does `status:
{"resync":true}`, which the server sends when it has nothing to diff against —
the first cycle after the first tab connects — or when providers were added,
removed or reordered.

A cycle event also re-reads the cheap keys (incidents, notifications,
maintenance); the 90-day history and the map are re-read only when
`changedProviders` is non-empty, which for most cycles it is not. Polling does
not go away, it steps back: with the stream connected every query drops to a
two-minute safety interval, because a stream the browser still believes is open
but whose events stopped arriving — a proxy that dropped it, a suspended laptop
— would otherwise leave the dashboard frozen with no sign of it. When the
stream drops, the queries return to the 30-second rhythm until it reconnects,
and the header's next-poll label carries a **Live** badge whenever the push is
what is keeping the page fresh.

Behind a reverse proxy, the stream needs buffering off (the response sends
`X-Accel-Buffering: no` for nginx) and a read timeout longer than a heartbeat,
which is written every 20 seconds.

---

### 6.6 Badges and the widget summary

Two read-only endpoints aimed outward rather than at the dashboard.

`GET /badge/github.svg` renders a flat badge — the provider's name, its current
reading, and the colour that goes with it — for pasting into a README:

```markdown
![GitHub](http://localhost:3000/badge/github.svg)
```

`GET /badge.svg` does the same for the fleet, reporting the worst reading
anything is showing. Both are drawn here rather than fetched from shields.io, so
an instance with no outbound internet access still serves them, and both are
`Cache-Control: max-age=60` — long enough that a popular README is not a load
generator, short enough that a badge is not still green an hour into an outage.
A provider that has never been polled reads `unknown`, in grey: never green.

`GET /widget` answers the shape `homepage` and Dashy expect from a custom API
widget — counts and one word, no nested history:

```json
{
  "version": 1,
  "status": "major_outage",
  "providers": 4,
  "operational": 2,
  "degraded": 1,
  "down": 1,
  "unknown": 0,
  "muted": 1,
  "incidents": 2,
  "lastPollAt": "2026-08-19T14:32:07.000Z",
  "retentionDays": 120
}
```

Neither endpoint contacts a provider and neither records anything: both are
reads of stored state, which is what makes them safe to poll often.

The summary is a public, versioned API (roadmap 7.7): the home-page recipes
below name its fields, and so does any config an operator wrote from them. A
field may be added at any time; one renamed or removed bumps `version`. A test
pins the shape, and another reads every recipe in `docs/widgets/` and fails if
one names a field `/widget` does not answer.

`GET /render/fleet.png?w=800&h=480` draws the fleet as a picture for a screen
that has no colour and no browser (roadmap 4.25): a 1-bit PNG, black ink on white,
for an e-ink photo frame, a TRMNL, a Kindle in kiosk mode, or a chat that wants one
image. Status is said in words (`OK`, `DEGRADED`, `PARTIAL OUTAGE`, `DOWN`,
`UNKNOWN`) and by shape: a provider that is not operational is drawn inverted,
white on a black bar, and the worst rows come first, so a fleet too long for the
panel loses its healthy tail and a last line says `+N MORE`. The text is as large
as the whole fleet allows. It is rasterised in the server with a built-in 5×7
font — capitals, digits and the punctuation a name carries; anything else draws
as `?` — so it needs no extra package. `/render/fleet.svg` is the same page as
vector text. Both are `Cache-Control: max-age=60` and, like the badge, read stored
state without contacting a provider.

#### Homelab home pages

Roadmap 7.7. Four ready recipes for the home pages a homelab usually runs, each
tried against a live instance and drawn in the picture below it (Homepage
2.10, Homarr 2.16, Glance 0.8.8, Dashy 4.10). Each one is
a file in [`docs/widgets/`](widgets/): copy it, then change
`http://isitdown.local:3000` to your instance's address. The home page fetches
`/widget` from its own server (Dashy through its proxy), so that address is the
one the home page's container can reach — on a shared Compose network, the
service name, e.g. `http://isitdown:3000`.

| Home page | Recipe | How |
|---|---|---|
| [Homepage](https://gethomepage.dev) | [`isitdown.homepage.yaml`](widgets/isitdown.homepage.yaml) | A `customapi` service widget: paste the entry into `services.yaml`. `remap` turns the status word into a sentence. |
| [Homarr](https://homarr.dev) (v2) | [`isitdown.homarr.json`](widgets/isitdown.homarr.json) | A `homarr-custom-widget-v2` definition: *Manage → Custom widgets → Import*, confirm the address it shows, then add *IsItDown* to a board. Needs no credential. |
| [Glance](https://github.com/glanceapp/glance) | [`isitdown.glance.yaml`](widgets/isitdown.glance.yaml) | A `custom-api` widget: paste it into a column's `widgets:` in `glance.yml`. The status line turns green, red or grey with it. |
| [Dashy](https://dashy.to) | [`isitdown.dashy.yaml`](widgets/isitdown.dashy.yaml) | A `customapi` widget: paste it into a section's `widgets:` in `conf.yml`. `useProxy: true` because IsItDown sends no CORS header. |

| Homepage | Homarr |
|---|---|
| ![IsItDown in Homepage](img/widgets/homepage.png) | ![IsItDown in Homarr](img/widgets/homarr.png) |
| **Glance** | **Dashy** |
| ![IsItDown in Glance](img/widgets/glance.png) | ![IsItDown in Dashy](img/widgets/dashy.png) |

All four poll once a minute (Homarr every 30 seconds); `/widget` is a read of
stored state, so a shorter interval costs IsItDown nothing but shows nothing
newer than the last poll cycle either. None of them can be iframed instead:
the dashboard answers `frame-ancestors 'none'`.

#### Phone home-screen widgets

Roadmap 4.30. The "no mobile app" non-goal rules out a native app, not a widget:
both recipes below read `/widget` and add no code to IsItDown. The phone has to
reach the instance — the same Wi-Fi, a VPN, or a tailnet name.

- **iOS, with [Scriptable](https://scriptable.app).** Copy
  [`docs/widgets/isitdown.scriptable.js`](widgets/isitdown.scriptable.js) into
  Scriptable, set `BASE_URL`, then add a Scriptable widget to the home screen and
  choose the script. It shows the worst status in words and colour, the counts,
  and the last poll; a tap opens the dashboard. Without a reply it says
  `Unreachable` rather than the last good answer.
- **Android, with [KWGT](https://kustom.rocks).** Add a Text layer and use the
  web-get formula, which returns one field of the JSON per call:

  ```text
  $wg("http://isitdown.local:3000/widget", json, ".status")$
  $wg("http://isitdown.local:3000/widget", json, ".operational")$/$wg("http://isitdown.local:3000/widget", json, ".providers")$ up
  ```

  Set the layer's update interval to five minutes; a tap action on the widget can
  open the dashboard URL. Colour by status with `$if(wg("…", json, ".status") = major_outage, #f87171, #34d399)$`.

#### Launchers and the system tray

Three read-only [community](docker.md#what-is-official-and-what-is-community) clients, in [`integrations/`](../integrations/), each with its own README. They read `/status` with an optional `Authorization: Bearer <token>` (a `read` token is enough), share no code with the server, and open a provider at `#/providers/<id>`.

- **[Raycast](../integrations/raycast/README.md)** (macOS): a provider list with status icons and filtering, plus a menu bar command for the worst status.
- **[Alfred](../integrations/alfred/README.md)** (macOS): an Alfred 5 workflow, keyword `isd`, ready to import as [`IsItDown.alfredworkflow`](../integrations/alfred/IsItDown.alfredworkflow) (`./build.sh` rebuilds it).
- **[Windows tray](../integrations/windows-tray/README.md)**: one PowerShell script, a notification-area dot in the worst status colour.

  ![The IsItDown tray menu on Windows](img/integrations/windows-tray-menu.png)

### 6.7 The public status page

Two routes, off unless `PUBLIC_PAGE` is `true`, both answering `404` when it is
not set (see [3.18](configuration.md#318-the-public-status-page)):

```bash
curl -s localhost:3000/public | head -5
#   <!doctype html>
#   <html lang="en">

curl -s localhost:3000/public/summary.json | jq '{overall, providers: (.providers | length)}'
#   {
#     "overall": "degraded",
#     "providers": 4
#   }
```

One entry per published provider:

```json
{
  "title": "Acme status",
  "overall": "degraded",
  "generatedAt": "2026-09-17T10:00:00.000Z",
  "providers": [
    {
      "id": "github",
      "name": "GitHub",
      "status": "degraded",
      "statusUrl": "https://www.githubstatus.com",
      "uptime90": 99.94,
      "days": [{ "day": "2026-06-19", "status": "operational", "uptime": 100 }],
      "openIncidents": [
        { "title": "Elevated API errors", "status": "investigating", "updatedAt": "2026-09-17T09:12:00.000Z" }
      ],
      "maintenance": null
    }
  ]
}
```

`statusUrl` is `null` for the `http`, `tcp`, `dns` and `uptimekuma` adapters,
whose base URL is your own host rather than a vendor's public page.

A provider can be hidden, shown under an alias, or limited to its status
(`publicPage` on `PATCH /config/services/:id`, see
[3.18](configuration.md#318-the-public-status-page)); the response then simply
has no such entry, or a `provider-N` id, an alias for `name`, and no incidents,
maintenance or `statusUrl`.

Both responses are cached for a minute. `summary.json` sends
`access-control-allow-origin: *`, because a published projection with nothing
private in it is exactly the thing someone wants to fetch from their own page.
Neither route is gated by `API_TOKEN`.

### 6.8 Deploy markers from CI

A deploy pipeline can mark every release on the charts (roadmap 7.5), so
"was it our release or theirs?" is a glance at the History trend rather than a
search through two timelines. Both recipes below post to
[`POST /annotations`](#6-http-api) with a token holding only the
`annotations:write` scope — create one under **Settings → API tokens**
([3.12](configuration.md#312-reaching-the-api-from-another-host)) and keep it in
the CI system's secrets. Neither installs anything: they need `curl` and `jq`,
which hosted runners already have.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="img/deploy-marker-dark-en.png">
  <img src="img/deploy-marker-light-en.png" alt="A deploy marker, the dashed line labelled acme/api@4f2c9e1 by maria, on the History trend chart" width="880">
</picture>

**GitHub Actions** — the composite Action in
[`integrations/github-action`](../integrations/github-action/action.yml), pinned
to a release tag:

```yaml
- name: Mark the deploy on IsItDown
  uses: DevManfre/isitdown/integrations/github-action@v2.67.0
  with:
    url: https://isitdown.example.com
    token: ${{ secrets.ISITDOWN_TOKEN }}
    # Optional:
    # text: "api ${{ github.ref_name }}"    # default: <repo>@<short sha> by <actor>
    # providers: github, stripe             # default: the whole fleet
    # colour: warn                          # accent (default), warn, danger, neutral
```

**GitLab CI** — the same script, fetched at the same tag:

```yaml
annotate-deploy:
  stage: .post
  image: alpine:3
  needs: [deploy]
  variables:
    ISITDOWN_URL: https://isitdown.example.com
    ISITDOWN_ANNOTATION_TEXT: "$CI_PROJECT_PATH@$CI_COMMIT_SHORT_SHA by $GITLAB_USER_LOGIN"
    # ISITDOWN_ANNOTATION_PROVIDERS: "github, stripe"
  script:
    - apk add --no-cache curl jq
    - curl -fsSL -o annotate.sh https://raw.githubusercontent.com/DevManfre/isitdown/v2.67.0/integrations/github-action/annotate.sh
    - sh annotate.sh   # ISITDOWN_TOKEN comes from a masked CI/CD variable
```

One marker for the whole fleet unless providers are named, then one per
provider. The label is the API's 120 characters at most — a longer commit
message is cut with an ellipsis rather than refused — and quotes or newlines in
it are escaped, never spliced into the request. A refusal fails the step with
the instance's own reason (`HTTP 403 (this token lacks the annotations:write
scope)`), never with the token; mark the step `continue-on-error: true`
(`allow_failure: true` on GitLab) if a monitoring hiccup must not fail a
release. CI runs the Action against the built image on every push, through a
token with this scope alone.
