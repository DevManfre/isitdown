[← README](../README.md)

## 7. How it works

### 7.1 Data flow

```
                 ┌──────────────┐
                 │  Scheduler   │  setTimeout re-armed after each cycle, ±10% jitter
                 └──────┬───────┘
                        │ every cycle, re-read from scratch
                        ▼
                 ┌──────────────┐         config.yml (Light)
                 │ ConfigSource │◀────────  or SQLite (UI)
                 └──────┬───────┘
                        ▼
   ┌────────────────────────────────────┐      ┌──────────────┐
   │              Poller                │─────▶│   Adapters   │──▶ provider status pages
   │  stagger · retry · isolate failures│      └──────────────┘
   └──────┬──────────────────────┬──────┘
          │ previous state       │ new state
          ▼                      ▼
   ┌──────────────┐       ┌──────────────┐
   │  StateStore  │       │ Diff Engine  │  the only thing that decides
   │ JSON │ SQLite│       └──────┬───────┘  whether anything notifies
   └──────────────┘              │ StatusChange[]  (usually empty)
                                 ▼
                        ┌────────────────┐
                        │   Dispatcher   │  the only caller of Notifier.send
                        └───────┬────────┘
                                ▼
                   Telegram · webhook · Discord · Slack · …

   UI edition only: an Express server in the same process serves the dashboard and
   the API from the same StateStore, and can ask the scheduler for a cycle now.
```

The core engine is edition-agnostic. `src/core`, `src/adapters` and `src/notifiers`
never import from `src/light` or `src/ui` — a test enforces it. Editions differ only
in the `ConfigSource` and `StateStore` they inject.

### 7.2 Components

1. **Scheduler** — runs a cycle immediately, then re-arms a `setTimeout` at the
   interval ±10% jitter, so a slow cycle delays the next rather than overlapping it
   and a fleet of instances never hits a provider in lockstep. It re-reads the
   configuration every cycle, which is what makes UI changes take effect with no
   restart. A cycle that throws is logged and the loop keeps running. The tick is
   the shortest cadence anything asked for: it takes the configuration's own
   shortest interval and then asks the poller, which may only ask for *sooner* —
   that is how an open incident tightens the loop without an interval change.

2. **Poller** — staggers providers — each request is offset by a hash of its id, bounded to a tenth of its cadence and 20s — then runs them under
   `Promise.allSettled` so one provider's failure cannot affect another's result.
   Up to `maxRetries` attempts each, exponential backoff plus jitter, every request
   under its own timeout. On exhausted retries it records the failure and leaves the
   stored status untouched. It also decides who is *due*: a provider is polled when
   its own cadence has elapsed — its `intervalMinutes`, the global one when it names
   none, `adaptiveIntervalMinutes` while it has an open incident, or up to
   `calmCeilingMinutes` once it has kept saying the same thing (roadmap 8.5) — so a tick
   pulled down to a minute by one provider in trouble does not sweep the whole fleet
   along with it.

3. **Adapters** — turn a provider's raw response into the normalised shape:

   ```ts
   interface NormalizedStatus {
     provider: string;                 // "github"
     overallStatus: "operational" | "degraded" | "partial_outage" | "major_outage" | "unknown";
     activeIncidents: { id: string; name: string; impact: string; status: string; updatedAt: string }[];
     fetchedAt: string;                // ISO 8601, UTC
   }
   ```

   `statuspage.adapter.ts` is generic and configured by base URL alone, which covers
   every Atlassian-hosted page. It throws on a network error, a non-2xx or an
   unparseable body so the poller's retry can act, but degrades quietly on a missing
   individual field — an incident with no title becomes an empty string, not a crash.
   The payload is validated with `zod`; a login page or an error blob is rejected.

4. **State Store** — the last known `NormalizedStatus` per provider, the consecutive
   failure count, and whether the "monitoring degraded" warning has already been
   sent. Light writes a JSON file through a temporary file and a rename, so a crash
   mid-write cannot truncate it; UI uses the built-in `node:sqlite` and also records
   the history the charts read. Both pass the same contract suite, so they are
   provably interchangeable.

   A failed fetch never overwrites the stored status. Keeping the last known state is
   what stops the next successful poll from being reported as a recovery that never
   happened.

   A cycle reads every provider first and writes after, all in one transaction: one
   commit — one fsync — per cycle, not two or three per provider. Each provider's
   writes are a unit inside it, so one that fails costs that provider only. If the
   commit itself fails (a full disk), nothing from the cycle is recorded and nothing
   is announced; the next cycle finds the same news and says it then.

5. **Diff Engine** — pure, synchronous, and the single authority on whether anything
   notifies. See [7.3](#73-when-a-notification-fires).

6. **Dispatcher** — the only caller of `Notifier.send` in either edition. One payload
   per change per enabled channel, all under `Promise.allSettled`: a channel failure
   is recorded and logged but never blocks another channel or another change.
   Notifiers are rebuilt from the configuration every cycle, which is why enabling a
   channel needs no restart.

7. **Notifiers** — one file per channel under `src/notifiers/`: Telegram, generic
   webhook, Discord, Slack, email, ntfy, PagerDuty and the rest of the
   channels in [configuration §3](configuration.md#3-configuration). Message assembly is shared
   (`src/notifiers/formatting.ts`), so channels cannot drift apart in what they
   report; only the transport differs. A channel with a structured native format
   asks for the same message in pieces (`renderParts`) rather than composing its
   own. Emoji, colour and layout live in the notifier, the words come from the
   shared catalogs.

### 7.3 When a notification fires

This table *is* the behaviour — it is the diff engine's test suite, and new edge
cases get added as rows rather than as one-off tests.

| Previous | New | Notifies |
|---|---|---|
| nothing yet (first poll) | anything | **no** — a baseline is not news, so a fresh container never bursts |
| operational | operational | no |
| operational | degraded | yes — `status_change` |
| degraded | major_outage | yes — escalation |
| major_outage | operational | yes — `status_change` plus `incident_resolved` |
| any | a new incident id appears | yes — `incident_opened` per incident |
| any | same incident, `status` or `impact` changed | yes — `incident_updated` |
| any | same incident, only `updatedAt` or the title changed | **no** — a provider bumping a timestamp is not an event |
| any | same incidents, different order | **no** — compared by id, so ordering cannot false-positive |
| `unknown` | anything | **no** `status_change` — there is no real baseline to compare |
| anything | `unknown` | **no** `status_change` — a transition *into* "we don't know" is not news |
| N consecutive failed cycles | | yes, **once** — `monitoring_degraded`, and not again until a success clears it |
| no window running | a declared window starts | yes — `maintenance_started` |
| a window running | the same window ends | yes — `maintenance_ended`, naming the status the provider came out in |
| a declared window is within `maintenanceNotice.leadMinutes` of starting | the first reading that sees it (off by default) | yes, **once** per window — `maintenance_upcoming`, before the window opens rather than when it does |
| a window running | anything else changes upstream (status, components, incidents) | **no** — suppressed until the window ends |
| a mute is running (`mutedUntil` in the future) | anything | **no** — the operator said they already know; polling and recording carry on |
| `confirmSamples: N` | a change seen fewer than N polls in a row | **no**, *yet* — the baseline is held, so the same change is announced once N polls agree |
| `confirmSamples: N` | a change that reverts before N polls agree | **no**, ever — a page disagreeing with itself was never news |
| `correlationThreshold: N` | N providers go bad inside `correlationWindowMinutes` | yes, **once** — `correlated_outage` replaces this cycle's individual alerts |
| `correlationThreshold: N` | the same providers are still down next cycle | **no** — the shared failure was already announced |
| a probe with `crossChecks` fails | the provider's page still says operational, no incident open | yes, **once** — `silent_outage`, and not again until the two agree |
| a probe with `crossChecks` fails | the provider's page already says degraded, or has an incident open | **no** — the page is not hiding anything |
| a status page answers in its usual time | it answers far slower, twice in a row | yes, **once** — `slow_status_page`, a *monitoring* event, and not again until a reading is back inside the band |
| a status page answers in its usual time | every page in the cycle answers far slower | **no** — that is our network, not theirs |

**Mute** is the same rule with the operator standing in for the provider: it is
an input to the diff engine rather than a filter on the way out, which is why a
muted provider shows a badge on the dashboard instead of just going quiet. A mute
also keeps the notification baseline current, so lifting it does not replay what
happened while it ran.

**Flap damping** (`confirmSamples`) moves the *notification baseline*
independently of the samples: readings keep being recorded every poll, so the
dashboard always says what the page says right now, while the baseline stays put
until a change has been seen the configured number of polls in a row. A real
outage therefore costs at most `confirmSamples - 1` polls of delay, and a
one-cycle disagreement costs nothing at all.

**The silent-outage cross-check** (`crossChecks`, roadmap 1.10) is the one
thing here that is not in anybody's status page: it watches the page's
*honesty*. A provider that is down and says so is already a `status_change`; a
provider that is down and says nothing is the outage an operator hears about
from their own users first, and a probe pointed at the same service
(`adapter: http`, `tcp` or `dns`) is the evidence that turns it into an alert.

It is narrow on purpose, because the failure mode is a false accusation. The
probe must have taken a reading — `unknown` is not one — and it must be worse
than operational; the page must say operational *and* carry no open incident,
so a provider halfway through admitting an outage is never called a liar. The
check is skipped entirely on a cycle that already looks like our own network
failing, since a container that cannot reach anything must not spend that
outage accusing status pages. The probe's own alert still stands beside it:
this change adds the sentence the probe cannot say, which is that the page has
not caught up.

**Slow status pages** (roadmap 1.10) are the other early sign a provider gives
before it admits anything: a page that answers in 200 ms on an ordinary day and
in 4 s now is often struggling with the same thing its service is. Every full
read of a page already measures its answer time, so the poller keeps each page's
last 60 and draws a band from them — the median, and six scaled median absolute
deviations above it. Both are robust to the spikes they are meant to spot, which
a mean and a standard deviation are not. Two floors sit on top, so a page that
barely ever varies is not flagged for 90 ms against its usual 60: a reading has
to be at least three times the median *and* a full second slower. Nothing is
judged before 20 readings, a 304 answered from cache is left out (it is faster
by construction), and probes are left out entirely — a probe's answer time is
the service itself, which its reading already says.

A reading over the line is not news on its own; two in a row are, and then the
change says so once — `slow_status_page`, carrying the time it took, the usual
time and the line it crossed — until a reading comes back inside the band. It is
classed **monitoring**, not status, so a routing rule can keep it off a phone,
and it never counts as a worsening for correlated-outage detection. A mute or a
declared maintenance window holds it back like anything else about the
provider, and a cycle in which every page came in slow is taken as our own
network: nobody is accused, and none of those readings is folded into a band.
The band lives in memory, so a restart costs its first 20 readings of silence.

**Correlated-outage detection** (`correlationThreshold`, roadmap 2.7) is the
one rule that *replaces* alerts rather than delaying them, which is why it is
off until an operator asks for it. Three providers going bad inside ten minutes
is what a shared upstream failure looks like from here, and three separate
messages is the least useful way to be told about it — so the cycle sends one
change that names them all, attributed to the worst-hit provider so routing,
the delivery log and the dashboard still have a real subject.

The window spans cycles rather than sitting inside one: providers are staggered
and on their own cadences, so three pages rarely go bad in the same cycle. Only
worsenings count — a transition into something worse than it was — so a
provider that was already down and stays down is not evidence of anything new,
and a page we could not read is not a page that reported trouble. The
suppression is deliberately small: the member alerts *from the cycle that
crossed the threshold* are folded into the one change, alerts that already went
out stand, and a fourth provider joining later gets its own alert, because that
is news the shared-failure message did not carry. The window lives in memory,
so a restart costs at most one folded alert — in the direction of saying too
much rather than too little.

**Declared dependencies** (`dependsOn`, roadmap 2.9) let that one message say
*why*. A provider lists what it runs on — `dependsOn: [cloudflare]` on Vercel and
on Linear — and when the providers in a shared failure name the same upstream,
two or more of them, the message adds "Probable cause: cloudflare". The
operator declares it and IsItDown never infers it: a dependency graph guessed
from outages would call a coincidence a cause. It changes the wording and
nothing else — it does not start a correlation the window did not find, and it
does not require the upstream to be monitored here. Ties go to the id that
sorts first, so the same window always names the same cause.

Everything in the table above is the diff engine deciding what is *news*. What
happens to a change after that is the delivery policy's business — quiet hours,
a digest window, an hourly cap, one message per incident — and that is
[3.8](configuration.md#38-delivery-policy--quiet-hours-digests-caps). The order is deliberate
and never the other way round: the engine answers "did something change", the
rules answer "who covers it", and the policy answers "does it reach them now".

**Suppression rule**: while any maintenance window a provider declared is
running, nothing else about that provider is news — a status change, a new or
updated incident, a component flip, all of it stays quiet until the window
closes. The only exception is the window's own start and end. This means an
incident that opens *inside* a window and is still open when the window closes
never gets its own `incident_opened` message — the only announcement for it is
the open-incident count carried on `maintenance_ended`. If it is still open
once the window is long gone, nothing chases it further; check the dashboard.

Two things this does *not* change: maintenance rows are merged into the
dashboard's incident timeline, but only on the timeline's first page — older
maintenance history is available from `/maintenances`, not the timeline.
Uptime percentages are also unchanged — a sample taken while a window is
running counts exactly as it does today, maintenance or not.

A restart notifies nothing: state is reloaded from the store, and reloaded state
compares equal to what produced it. Both store implementations are tested for this.

### 7.4 Notification format

```
🔴 GitHub — MAJOR OUTAGE

Incident: API requests failing intermittently
Status: Investigating
Updated: 2026-08-19 14:32 UTC

https://www.githubstatus.com
```

```
🟢 GitHub — RESOLVED

Incident "API requests failing intermittently" has been resolved.
Updated: 2026-08-19 15:10 UTC

https://www.githubstatus.com
```

```
⚪ AWS — monitoring degraded

5 consecutive fetches failed. Last known status: Operational.
Updated: 2026-08-19 22:04 UTC
```

Emoji by severity: 🟢 operational · 🟡 degraded · 🟠 partial outage · 🔴 major
outage · ⚪ unknown. A monitoring warning is always ⚪ — it is about IsItDown's
own fetching, not the provider's state, so it never borrows the provider's colour.
Timestamps stay UTC with an explicit suffix in every language.

### 7.5 Resilience

- **Provider unreachable** — log it, keep the last known state, retry next cycle.
  After `failureThreshold` consecutive failed cycles, one "monitoring degraded"
  warning; never a silent forever.
- **Malformed response** — validated at the boundary. A missing optional field
  degrades; a fundamentally broken body throws so retry and failure accounting can
  act. One bad provider never crashes a cycle.
- **Duplicate notifications** — structurally prevented: the diff engine is the only
  thing that decides, and the dispatcher is the only thing that sends.
- **Restart** — state is reloaded from the store, so no false "everything changed"
  burst. Tested in both editions, including in the container.
- **Rate limiting** — each provider's request is offset by a hash of its id, bounded
  to a tenth of its cadence, and the interval itself carries jitter, so neither one
  instance nor a fleet hammers a provider on the same second; because the offset is
  anchored on the id, adding a provider does not move everyone else's request. A
  provider's stored validator turns most cycles into a `304` with no body, and a
  provider that publishes twice a year can be given its own slower cadence with
  `intervalMinutes`. The connection itself is kept between cycles (230 seconds
  idle, longer than a default cycle takes to come round), so the next read
  skips the TCP and TLS handshake: measured against 19 public status pages, a
  cycle three minutes later opened no new connection instead of 19, and the
  median read went from 245 ms to 62 ms.
- **A provider that asks for room** — a `429`, or any answer carrying `Retry-After`,
  is honoured: that provider sits out the cycles until the window it stated has
  passed, instead of being retried inside it. A bare `503` stays an ordinary failure,
  a `429` with no header gets a one-minute default, and a stated window is capped at
  six hours so a provider cannot take itself off the dashboard for a week. A manual
  poll from the dashboard still asks — that is one request the operator chose.
- **Untrusted timestamps** — a provider's `updatedAt` ahead of our clock cannot start
  an incident in the future; the start time is pinned to the poll that first saw it,
  while the provider's own claim is still recorded.
- **Concurrent writes** — a cycle mutates state for every provider at once, so the
  file store serialises writes and gives each its own temporary file.

### 7.6 What uptime means

Every percentage on the dashboard — the headline, the per-provider figure, the
month bars, the SLA budget, the badge — is one fraction, computed in one place
(`src/ui/history.ts`) and never re-derived in the browser. This is that
fraction, written down so it can be disagreed with:

> **Uptime is the share of readings in the window whose status was
> `operational`.**

Everything below follows from that sentence, and each line is asserted by a
table-driven test in `test/ui/uptimeDefinition.test.ts`:

| Question | Answer |
| --- | --- |
| Does `degraded` count as up? | **No.** `degraded`, `partial_outage` and `major_outage` all count as down. There is no half credit: a reading is `operational` or it is not. |
| Does a maintenance window count as down? | **Yes, if the provider says it is degraded during it.** Maintenance silences *notifications* (7.3); it does not rewrite the readings. A provider that stays `operational` through its own window is up throughout it. |
| Does a failed fetch count as down? | **No — it is not counted at all.** A cycle that could not read the page writes no sample: the failure is our monitoring's, and recording it as the provider's downtime would blame a provider for our network. It surfaces as a "monitoring degraded" warning instead. |
| Does an `unknown` reading count as down? | **Yes**, when one was recorded: `unknown` is not `operational`. A day holding nothing but unknowns is drawn as unknown rather than as an outage, but its samples still sit in the denominator. |
| What about a day with no samples at all? | **It is left out of both sides.** A day nobody measured is not a day at 100% and not a day at 0%; it is drawn as a gap and excluded from the fraction. |
| Are days weighted equally? | **No — readings are.** A day with 12 samples contributes 12 readings, not one day. A provider on a slower cadence therefore weighs less per day, which is the honest reading of "how much of what we saw was good". |
| Is the fleet figure a mean of providers or of readings? | **Of providers.** One provider, one vote, across the providers with samples in the window. A busy provider polled more often must not drag the fleet's number. |
| What does a window with no samples read? | **0% beside a sample count of zero**, which is how the view says "never measured". The delta against the previous window reads `—` rather than a fall of 92 points. |
| Does a gap in our own polling lower it? | **No, and that is why coverage is published beside it** (7.6 continues below). |

**Coverage.** Because a stretch when nothing was running leaves no samples, it
leaves the fraction untouched: 100% uptime over an hour of watching and 100%
over a month say the same thing and mean very different ones. So the poller
records every finished cycle, a silence longer than twice the cadence it was
running at is an absence, and the share of the window actually watched is
reported next to the percentage — as a sentence under the headline, and as
hatching on the days it happened. Days before the first cycle the database ever
recorded report *no answer* rather than zero: there is no evidence either way,
and drawing an install's past as our own outage would be a claim made out of
missing data.

### 7.7 Which source is the record

IsItDown reads status pages *and* takes readings of its own (HTTP, TCP and DNS
probes). Those are two different products in one binary, and they do not agree
about what a provider's status **is**: an aggregator reports what the provider
admits, a monitor reports what it measured. Left unsaid, that ambiguity lands on
every figure — the same 93% on one row means "their page said so" and on the next
means "we measured it".

So every provider carries an `authority`, and the dashboard prints it beside the
adapter:

| Value | The record is | A contradiction is |
| --- | --- | --- |
| `declared` | The provider's own status page. | News in its own right — the silent-outage alert (§7.3) says the page has not caught up. The page's word is still what the provider's status *is*. |
| `observed` | Our own reading. | The page is an opinion. The same alert fires, worded to say that our measurement is what counts here. |

The default is not stored: it comes from the adapter. A probe is `observed`
because it *is* the reading; everything that parses somebody's page is
`declared`. That keeps the rule a rule instead of freezing the answer onto each
row the day it was added — a provider migrated from a probe to a real status
page follows the rule without anybody remembering to change a field. Setting
`authority` explicitly, in `config.yml` or from the provider dialog, is only for
the case where the operator disagrees with the default: a status page they have
learned to distrust, or a probe they do not want treated as the record.

What this changes today is what the dashboard and the alerts **say** — the badge,
and which sentence a silent-outage message uses. It does not change which samples
back a percentage: an `observed` provider's uptime is still computed from that
provider's own samples, as §7.6 describes, because a probe and the page it
cross-checks are two separate providers with two separate histories. Folding one
into the other is a larger change and is deliberately not made here.

### 7.8 How fast an incident is detected

"How quickly would we have heard?" is a number, not an opinion: the provider
page and the poller each say when, and the difference is the detection delay.
The provider page shows the median and the worst case over the window, beside
the uptime, and an incident's own page shows its delay as **Detected after**.

Two timestamps are stored on every incident:

- **Declared** — when the provider *published* the incident, by its own clock.
  Only a publication stamp counts: Statuspage's `created_at`, Google Cloud's
  `created`, Cachet's `created_at`, Slack's `date_created`, Uptime Kuma's
  `createdDate`. A page that publishes only when an incident *began* (Instatus,
  Uptime.com, Better Stack, AWS, Azure, RSS) has no declared time, because an
  incident is routinely backdated — "degraded since 09:00", posted at 09:40 —
  and measuring from 09:00 would charge IsItDown for the forty minutes the
  provider took to say anything.
- **First seen** — the poll that first carried it. Left empty when that poll was
  the provider's very first reading: an incident already open the day a page is
  added predates the watching rather than being detected late.

An incident missing either one is left out of the figures, never counted as a
zero — so a page that publishes no creation time shows no detection figure at
all. A provider clock running ahead of ours reads as an instant detection
rather than a negative one. Time IsItDown itself was not running counts against
it: an incident declared while the container was stopped was detected late,
and the figure says so.

The delay is to the first *reading*, not to the first *notification*. Quiet
hours, routing and digests decide when — or whether — an operator is told, and
folding that into the figure would make it measure policy instead of detection.
This is the number to look at before shortening `POLL_INTERVAL_MINUTES`: if the
median is already a minute, a faster cadence buys little. What each adapter
manages on the public catalog is measured in [15. Detection delay](detection.md).

### 7.9 Suspected status

A status page says what the provider admits. When a probe cross-checking it
(`crossChecks`, §7.3) measures trouble while the page still says operational and
admits nothing, IsItDown holds a second, weaker reading: a **suspicion**. It is
what powers the silent-outage alert, and since roadmap 1.3 it is also kept and
shown, rather than living only in that one message.

The accuser need not be a probe. Since roadmap 1.4 a mailbox reading (`imap`,
[configuration §3.5](configuration.md#the-imap-adapter--the-vendors-own-email))
with `crossChecks` does the same job from the other direction: the vendor's
support desk mailed customers about trouble its page has not admitted. The
suspicion, the alert and the hatch are the same; the note is the mail's subject.

| | Declared | Suspected |
| --- | --- | --- |
| Source | The provider's own page | A probe's reading the page contradicts |
| Stored as | `overallStatus`, samples, incidents | A list of suspicions beside the provider's state, one per accusing probe |
| Counts toward uptime, history, the headline | Yes | No |
| Drawn as | Solid status colour | The measured status colour, hatched at 45°, dashed outline |

A suspicion opens on the cycle the probe first disagrees, keeps its start time
while the disagreement lasts, and closes the moment the two agree — the probe
recovers or the page admits something. It is persisted (in SQLite, or the Light
edition's state file), so a restart neither forgets an open disagreement nor
announces it a second time. Once the page itself admits trouble, its own word is
the news and the suspicion is no longer shown, even before the probe is read
again.

On the dashboard a suspected provider is drawn in the colour of what the probe
measured, hatched, with a tooltip naming the probe, its note and how long the
disagreement has run. The Overview keeps its headline on the provider's word and
lists suspected providers on a line of their own; the provider page carries a
**Suspected** badge and says, side by side, what the page reports and what the
probe measured. The 45° hatch is deliberately unlike the 135° coverage hatch
(§7.6): one says "we saw it, they did not say", the other "we were not watching".

When the operator has declared the probe the record for that provider
(`authority: observed`, §7.7), there is nothing unconfirmed to mark: the probe's
reading is drawn in solid colour and counted as off the line like any declared
outage. Provider groups ([3.10](configuration.md#310-provider-groups--my-stack)) are still composed from the declared status only.

### 7.10 Outposts and consensus

With outposts configured ([Docker §4.7](docker.md#47-outposts--a-second-point-of-view-for-probes)),
a probe's reading is a vote rather than a verdict. Each cycle the poller sends
the probe to every outpost at the same moment it takes its own reading, so an
outpost costs the provider no time of its own, then keeps the **worst severity a
strict majority sees as at least that bad**:

| Votes | What it takes to be "down" |
| --- | --- |
| This container alone | Its own reading, as without outposts |
| This container + 1 outpost | Both — one outpost can veto a local "down", never invent one |
| This container + 2 outposts | Any two of the three |

Only a point that saw something votes. An outpost that did not answer abstains,
and so does a reading of `unknown`; a local `unknown` is never overturned by
outposts alone. The local read keeps its retries; an outpost's is a single
attempt, so one slow outpost cannot hold a provider past its cadence.

What is stored is the decided reading, so notifications, flap damping,
cross-checks and uptime all see one status per poll exactly as before. When the
vote overrules the local reading, or an outpost disagreed or said nothing, the
provider's diagnostics note says so — `connection refused … — overruled by the
outposts: here major_outage, vps-1 operational, vps-2 operational`. A probe
overruled to operational also drops its "never answered" mark, so a target that
answered the outposts is not counted toward the "this looks like our own
network" check (§7.3).

### 7.11 Suspect readings

An adapter that stops reading a page rarely fails loudly. A scraper whose
selector no longer matches reads "operational" forever; a parser that lost its
way through a reshaped page reads fewer of the components it used to. Both
look exactly like a calm provider. Since roadmap 1.8 IsItDown keeps, for every
provider read by a page adapter (never a probe — a service that stays up is not
a parser that went blind), a small record of how its reading behaves, and flags
the reading as **suspect** when it stops looking alive:

| Verdict | When |
| --- | --- |
| `unchanged` | The page has changed at least three times before, and has now held still for both a week and three times the longest it ever held still |
| `shrunk` | The reading carries fewer than half the selected components it once did |

The yardstick is the provider's own record, not a fixed number of days: a month
without a change is alarming on a page that moves every few days and
unremarkable on one that has had two incidents in a year. A gap of more than a
day between two reads — the container stopped, or the page failed to read —
restarts the clock, because the days nobody watched are not days the page held
still. A smaller set of components that lasts a month is taken as the provider
retiring them, and the verdict clears.

The flag changes nothing else. The reading stays what the adapter read, uptime
and notifications carry on as before, and no message is sent: it is a doubt
about IsItDown's own eyesight, not news about the provider. The log says it
once, when it starts (`a provider's reading has stopped looking alive`); the
UI edition shows a **Suspect reading** badge on the provider's card and page,
with a tooltip saying which verdict and since when, and `/status` carries it as
`stale`. The record is persisted beside the provider's state (SQLite, or the
Light edition's state file), so a restart keeps the days of evidence it took
to build.

### 7.12 Incidents edited after resolution

Status pages rewrite resolved incidents quietly — the duration shrinks, the
impact drops a step — and the history a provider shows next quarter is kinder
than the one it showed on the day. Since roadmap 1.11 the UI edition reads each
enabled provider's own incident history back every six hours (and once at
boot), for every adapter that has one, and keeps the **first version** of each
resolved incident it reads: its impact, its start and its end. Every later read
is compared against that first version, never against the last one, so a
provider that edits twice shows both edits measured from where it started.

The first impact is the one already on record — the impact last seen live while
the incident was open, or the one backfill read — because the commonest rewrite
of all is a downgrade made at resolution, and it would be invisible against a
feed that was already edited. The times cannot be taken that way: a live row's
are our own polls, not the provider's stamps. An incident still open, in the
feed or in our own reading, is left alone; the same instant written with
another offset, an unparseable stamp and an empty impact are not edits. The
title is not compared at all — a reworded title is a typo fixed far more often
than anything hidden.

An edit is recorded once, with when IsItDown noticed it (no page says when it
was made). It sends no message: an edit to last month's incident is evidence
about the page, not news to wake anybody for. It shows instead on the incident's
page, as an **Edited after resolution** tile — *Impact changed: Major → Minor*,
*End moved: …* — and as a fourth axis on the status-page accuracy card (roadmap
8.1): how many of the page's incidents resolved inside the window it
edited afterwards, out of how many were read back. A page with no history feed
reads back nothing, and says so rather than claiming "0 of 0". Both tables
follow the retention window like the incidents they describe.
