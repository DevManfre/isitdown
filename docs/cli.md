[← README](../README.md)

## 10. Terminal client

A third entrypoint beside Light and UI, for whoever keeps a terminal panel
open next to their logs instead of a browser tab (roadmap 17.7). Its `watch`
command is a **read-only client** of the UI edition's HTTP API — not a second dashboard and
not a second engine — so everything it shows also appears at
`http://localhost:3000`, and none of it can change anything on the instance
it points at. The few commands that do write — `mute`, `unmute`, `poll`,
`annotate` ([10.11](#1011-isitdown-mute-unmute-poll-annotate)) — are separate,
need a token with the right scope, and ask before they act.

```bash
node dist/cli/index.js watch --url http://localhost:3000
```

or, from source, built once with `npm run build:cli` (see
[9.1](development.md#91-repo-structure) for where `src/cli/` sits and why it
never imports `src/ui`).

### 10.1 `isitdown watch`

```
usage: isitdown watch [--url <url>] [--token <token>] [--interval <seconds>]
```

| Option | Default | Meaning |
|---|---|---|
| `--url` | `http://localhost:3000` | The UI edition instance to read. |
| `--token` | `$API_TOKEN` | A read-only API token ([6](api.md#6-http-api)). Never printed, never logged — pass it as `--token` only where the environment isn't shared with something that would leak it. |
| `--interval` | `30` | Seconds between polling fallback reads while the live stream is unavailable. |

The view is one screen, redrawn in place: the fleet — provider, status, since
when it has held that status, and the timestamp of the last sample — and,
below it, a trailing queue of the most recent status changes as they arrive.
There is no navigation, no chart, and no second screen; that is deliberate,
not an interim state (see the parent issue's scope note) — the keyboard view
is its own command, [`isitdown tui`](#1014-isitdown-tui). `Ctrl+C` quits.

### 10.2 `isitdown discover`

```
usage: isitdown discover [path...] [--yaml | --json]
```

The second command (roadmap 2.3), and the one that needs no instance: it reads
a project's own files and proposes the catalog providers the project depends
on. Offline — it reads the bundled catalog and nothing else, fetches nothing
and writes nothing.

| File | What it reads |
|---|---|
| `package.json` | dependency names — `@aws-sdk/*` is AWS, `openai` is OpenAI |
| `docker-compose.yml`, `compose.yaml`, `Dockerfile` | image registries — a bare `postgres:16` is Docker Hub, `ghcr.io/…` is GitHub |
| `.env`, `.env.*` | URLs and host names in values |
| `*.tf` | provider sources and blocks — `hashicorp/aws`, `provider "azurerm"` |
| `requirements*.txt`, `pyproject.toml`, `Pipfile` | package names — `boto3`, `anthropic` |
| `go.mod` | module paths |
| `hosts` | host names |
| other `.yml`, `.json`, `.toml`, … | any URL |

A host matches a provider when its registrable domain is the status page's —
`api.sendgrid.com` and `status.sendgrid.com` are both `sendgrid.com` — so that
half grows with the catalog. A small table of hints in
`src/adapters/discover.ts` covers the providers whose dependencies do not share
a domain with their status page. A directory is walked to a depth of eight,
leaving out `node_modules`, `.git`, `vendor`, build output and virtualenvs;
`localhost`, `.internal`, `.local` and bare IP addresses are never proposed.

Each provider is printed with every line that pointed at it, then the hosts no
catalog entry matched — candidates to add by URL if they have a status page.
`--yaml` prints a `services:` block a Light edition `config.yml` accepts as it
is; `--json` the whole result.

### 10.3 `isitdown import`

```
usage: isitdown import <file> [--from <tool>] [--yaml | --json]
```

The third command (roadmap 2.4), and like `discover` it needs no instance:
it reads another monitoring tool's export and says what each monitor becomes
here, before anything is added. Offline — the bundled catalog is the only other
thing it reads.

| Tool | The file |
|---|---|
| `uptimekuma` | the backup — Settings → Backup → Export, the JSON with a `monitorList` |
| `gatus` | its `config.yaml` — the inverse of the Gatus export ([6](api.md#6-http-api), `/export/gatus.yaml`) |
| `statping` | the output of `statping export` |
| `statusgator` | a board's monitor list, as its API answers it: `curl -H "Authorization: Bearer $TOKEN" https://statusgator.com/api/v3/boards/<board>/monitors` |

`--from` names the tool; without it, the shape of the file says which. Each
monitor lands in one of four places:

- **Probes** — HTTP, keyword, TCP and DNS checks become `http`, `tcp` and `dns`
  providers, with their expected status, body text, cadence and group.
- **Status pages the catalog recognises** — a URL whose host is a catalog
  entry's status page becomes that provider, read by its own adapter rather than
  probed as a web page. A StatusGator service monitor the catalog does not know
  is listed, to be added by URL so detection names its adapter.
- **Heartbeats** — Uptime Kuma push monitors, Gatus external endpoints with a
  heartbeat interval and Statping check-ins are jobs that call in, and become
  `heartbeat` providers ([3.19](configuration.md#319-heartbeats--the-dead-mans-switch)).
- **Not imported** — ping, gRPC, databases, a method other than `GET` or `HEAD`,
  a DNS record type the probe cannot ask for — each with the reason.

What does not carry over is said per monitor rather than guessed at: a Gatus
condition with no equivalent, a regular expression on the body, and headers,
authentication or a request body — credentials never travel into a config.
`--yaml` prints a `services:` block a Light edition `config.yml` accepts as it
is, heartbeats left out with a comment, since the Light edition has no URL a
job could call; `--json` the whole result. The UI edition answers the same
question at `POST /config/import/neighbour`.

### 10.4 How `watch` stays live

The client opens `GET /events` — the same server-sent-events stream
`src/ui/routes/events.routes.ts` serves the dashboard — and re-reads
`GET /status` on every `cycle` frame, not only the ones that name a changed
provider: a cycle with nothing to report still moves the "last sample" column,
and a view that only redrew on a change would look stalled on every quiet
cycle, which is most of them. The stream itself never carries a provider's
data, only the fact that a cycle finished; `/status` is the read that can never
drift from it.

If the stream cannot be opened at all, or drops after it was, the client falls
back to polling `/status` on `--interval` while it keeps trying the stream in
the background — a dropped connection becomes slower updates, never a frozen
screen, and reconnecting is silent: nothing has to be restarted by hand.

### 10.5 `watch` errors

A server that is unreachable, a token the instance rejects (`401`/`403`), or a
response that isn't the JSON this client expects all show up as the panel's
own connection line — never as a stack trace that breaks the layout. A
rejected token is the one case that stops rather than retries: no amount of
waiting fixes a wrong credential.

### 10.6 What `watch` deliberately does not do

Every request this client makes is a `GET`. It has no code path that writes —
no polling trigger, no mute, no configuration change — so a token handed to it
only ever needs read access, and pointing it at an instance can never be
mistaken for administering one. Adding write access or another view is out
of scope for this page; each would be its own roadmap row. `discover` (10.2)
and `import` (10.3) are separate commands that read local files, not the
instance.

### 10.7 `isitdown mcp`

```
usage: isitdown mcp [--url <url>] [--token <token>]
```

The fourth command (roadmap 7.1): the same instance `watch` reads, served to
an AI assistant as a [Model Context Protocol](https://modelcontextprotocol.io)
server over stdio — so it can answer "was Cloudflare degraded when our error
rate went up yesterday at 15:00?" from the data the dashboard already has.
`--url` and `--token` mean what they mean for `watch` (10.1), `$API_TOKEN`
included. Nothing on the server changes: every tool is a `GET` to routes the
dashboard uses ([6](api.md#6-http-api)), each answer validated with zod as
`watch`'s are, and none of them can write.

| Tool | Arguments | What it answers | Reads |
|---|---|---|---|
| `fleet_status` | `providers?` | Current status, open incidents, active maintenance, 90-day uptime | `/status` |
| `provider_history` | `provider`, `days?` or `from`+`to` | Each day's worst status and uptime, the window's incidents and downtime | `/history` |
| `incidents_search` | `provider?`, `q?`, `state?`, `from?`, `to?`, `limit?` | Incidents newest first, by provider, name text and the days they started in | `/incidents` |
| `status_at` | `at`, `providers?` | The incidents open at one instant, the status they imply, and the worst status and uptime of that day | `/incidents/timeline`, `/history` |
| `annotations_list` | `provider?`, `days?` or `from`+`to` | The operator's markers — deploys and the like | `/annotations` |

`days` is `7`, `30` or `90`, and `from`/`to` are `YYYY-MM-DD`, as the API takes
them. `status_at` has no endpoint of its own: an open incident's impact gives
its status (`minor` degraded, `major` partial outage, `critical` major outage),
and a day nothing was measured is `unknown` rather than operational. It reaches
back 90 days, the timeline's widest window. A failed call — wrong arguments, an
unreachable instance, a rejected token — comes back as the tool's own error, with
the API's reason, so the assistant can correct itself.

The protocol is written by hand (`src/cli/mcp/server.ts`, four methods over
newline-delimited JSON-RPC) rather than taken from the MCP SDK: a read-only
server with tools only needs no more, and the CLI build gains no dependency.

**Claude Code** — from the directory where IsItDown is built:

```bash
claude mcp add isitdown --env API_TOKEN=$API_TOKEN -- node "$PWD/dist/cli/index.js" mcp --url http://localhost:3000
```

or, shared with a project in its `.mcp.json`, the token expanded from each
person's own environment rather than written in the file:

```json
{
  "mcpServers": {
    "isitdown": {
      "command": "node",
      "args": ["/path/to/isitdown/dist/cli/index.js", "mcp", "--url", "http://localhost:3000"],
      "env": { "API_TOKEN": "${API_TOKEN}" }
    }
  }
}
```

**Claude Desktop** — the same block in `claude_desktop_config.json`
(Settings → Developer → Edit Config), with the token itself in `env`, since the
desktop app does not expand variables: the file stays on your machine, and the
token only ever reads. Leave `env` out when the instance has no `API_TOKEN`.

```json
{
  "mcpServers": {
    "isitdown": {
      "command": "node",
      "args": ["/path/to/isitdown/dist/cli/index.js", "mcp", "--url", "http://localhost:3000"],
      "env": { "API_TOKEN": "<read-only token>" }
    }
  }
}
```

### 10.8 `isitdown status`

```
usage: isitdown status [--url <url>] [--token <token>] [--provider <id,id>] [--json] [--exit-code]
```

The fifth command (roadmap 12.2): the fleet read once, for a script rather than
a person — "don't deploy while GitHub is down", a git hook, a cron job. Like
`watch` and `mcp` it only ever sends a `GET /status`.

- **Default output** is one line per provider that is not operational
  (`GitHub (github): Major outage`), or a single `all 12 providers operational`.
- **`--provider github,cloudflare`** keeps only those ids — for the output and
  for the exit code. Repeatable. An id the instance does not monitor (or has
  disabled) is an error, so a typo cannot pass as "all clear".
- **`--json`** prints this shape instead, and nothing else on stdout:

  ```json
  {
    "overall": "down",
    "serverNow": "2026-11-27T10:00:05.000Z",
    "providers": [
      { "id": "github", "name": "GitHub", "status": "major_outage", "fetchedAt": "2026-11-27T10:00:00.000Z" }
    ]
  }
  ```

  `overall` is `operational`, `degraded` or `down`; `status` is the provider's
  own reading, one of `operational`, `degraded`, `partial_outage`,
  `major_outage`, `unknown`. Disabled providers are left out.
- **`--exit-code`** makes the fleet's state the exit code:

  | Code | Means |
  |---|---|
  | `0` | Everything kept is operational |
  | `1` | Something is degraded, in partial outage, or `unknown` — nothing is down |
  | `2` | Something is in major outage |
  | `3` | The instance could not be read: unreachable, token rejected, unexpected answer |
  | `64` | Wrong usage: an unknown option, a bad `--url`, a `--provider` the instance does not monitor |

  Without `--exit-code` the command exits `0` whatever the fleet's state, and
  still `3` or `64` when it could not answer. `64` sits outside 0–3 on purpose:
  a broken script must not read as "something is down".

`--url` falls back to `$ISITDOWN_URL`, then `http://localhost:3000`; `--token`
to `$ISITDOWN_TOKEN`, then `$API_TOKEN` — the variable `watch` and `mcp` read —
so a script stays one line.

**GitHub Actions — skip the deploy while a dependency is down.** The runner has
to reach the instance (a self-hosted runner on the same network, or an instance
published behind a reverse proxy). Exit code `2` means down; `1`, degraded,
still deploys:

```yaml
jobs:
  deploy:
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - name: Build the IsItDown CLI
        run: |
          git clone --depth 1 https://github.com/DevManfre/isitdown /tmp/isitdown
          cd /tmp/isitdown && npm ci && npm run build:cli
      - name: Are our providers up?
        id: providers
        env:
          ISITDOWN_URL: ${{ vars.ISITDOWN_URL }}
          ISITDOWN_TOKEN: ${{ secrets.ISITDOWN_TOKEN }}
        run: |
          set +e
          node /tmp/isitdown/dist/cli/index.js status --provider github,cloudflare --exit-code
          code=$?
          echo "code=$code" >> "$GITHUB_OUTPUT"
          [ "$code" -le 2 ]   # 3 or 64: the check itself failed, fail the job
      - name: Deploy
        if: steps.providers.outputs.code != '2'
        run: ./deploy.sh
```

**A pre-push hook** that refuses to push while GitHub is down, and says why —
`.git/hooks/pre-push`, executable:

```bash
#!/bin/sh
node /path/to/isitdown/dist/cli/index.js status --provider github --exit-code
case $? in
  2) echo "GitHub is down: push again later, or skip this check with --no-verify" >&2; exit 1 ;;
  *) exit 0 ;;   # up, degraded, or the instance is off: don't block the push
esac
```

### 10.9 `isitdown doctor`

```
usage: isitdown doctor [--url <url>] [--token <token>]
```

The installation's housekeeping, from a terminal (roadmap 12.5): one line per
check, `✓` passed, `✗` needs fixing — with what to do on the line below it —
and `·` for something that cannot be proven either way and does not fail.

```
✓ instance at http://localhost:3000 answers, version 2.59.0
✗ version 2.60.0 is available
    → pull the new image and recreate the container: docker compose --profile ui pull && docker compose --profile ui up -d
✓ last poll cycle finished 2 min ago
✓ telegram: last message delivered 3 days ago
· ntfy: has never delivered a message
    → send a test from Settings → Notifications to prove it works
✓ no dead letters in the last 24 hours
✓ 20.0 GiB free on the data volume, database 12.0 MiB
✓ database integrity: ok (quick_check)
✗ no outbound heartbeat: nothing notices if this instance dies
    → set HEARTBEAT_URL to a Healthchecks.io or Uptime Kuma push URL
✓ last backup 10 h ago
✓ installation checklist: 6/6 ok
```

| Line | ✗ when |
|---|---|
| Instance | It cannot be read: unreachable, token rejected, an answer of the wrong shape. Nothing else is checked then. |
| Version | A newer release is out. `·` when the update check is off or has not answered yet. |
| Poll cycle | None has finished, or the last one is older than three intervals — the same rule as `/ready`. |
| Channels | None is enabled. Each enabled channel gets its own line; one that has never delivered a message is `·`. |
| Dead letters | A message spent every retry and was lost in the last 24 hours. |
| Disk | Less than 256 MiB free on the data volume — the self-monitor's own threshold. |
| Integrity | `PRAGMA quick_check` found a problem: see [4.8](docker.md#48-a-database-that-will-not-open). |
| Heartbeat | No `HEARTBEAT_URL` ([3.39](configuration.md#339-pinging-out--isitdowns-own-dead-mans-switch)): nothing outside notices a dead instance. |
| Backup | No backup yet — scheduled, or downloaded from Settings — the scheduled one failed last time, or the newest is more than 30 days old. |
| Checklist | Settings' installation checklist (roadmap 5.16) has an item to look at, or a provider looks abandoned. |

Exit code `0` when nothing is `✗`, `1` when something is, `64` on a usage
error — so it fits a cron job as well as a terminal. Read-only, like every
command here: it sends `GET /config/doctor` and `GET /config/health` and
nothing else, so a read-only token is enough. `--url` and `--token` fall back
to the same variables as [`status`](#108-isitdown-status).

### 10.10 `isitdown init`

```
usage: isitdown init [--dir <path>]
```

The Light edition's [base path](configuration.md#30-the-base-path) as three
questions instead of a YAML file (roadmap 12.6). It needs no instance, and
runs from a clone after `npm ci && npm run build:cli`:

1. **Providers** — type part of a name to search the bundled catalog, then
   pick by number; or paste any status page URL. One the catalog knows is
   taken from it; any other is read once to find the adapter that understands
   it. An empty line moves on.
2. **Channel** — Telegram, ntfy, Discord, Slack, a webhook or email: the ones
   whose setup fits the base path's ten-key ceiling. Email asks for host, user
   name, password, sender and recipients, and uses port 587 with STARTTLS;
   another port, and every other channel, are in
   [3.6](configuration.md#36-notification-channels), after this.
3. **Credentials** — asked one by one, with the variable each goes in.

Then it writes `config.yml` — the `$schema` line first, so an editor checks it
as it is typed, and every credential as a `${VAR}` reference — and `.env`, with
mode `0600`, the only place a secret goes. It runs the Light edition's own
[`check`](configuration.md#39-validating-a-configyml--the-check-command) on both and offers to send a test message through
the channel just configured.

Nothing is written until every question is answered: Ctrl-D, or input that
ends, cancels with the folder as it was. An existing `config.yml` or `.env` is
replaced only after a yes. Exit code `0` when the files were written and the
check and the test passed, `1` otherwise.

### 10.11 `isitdown mute`, `unmute`, `poll`, `annotate`

```
usage: isitdown mute <provider> [<duration>]
       isitdown unmute <provider>
       isitdown poll [<provider>]
       isitdown annotate <label> [--provider <id>] [--at <time>]
```

The only commands that change the instance they point at (roadmap 12.1) —
kept apart from `watch`, `status`, `doctor` and `mcp`, which cannot write by
construction and stay that way.

| Command | Sends | Token scope |
|---|---|---|
| `mute github 2h` | `POST /providers/github/mute` with `{ minutes: 120 }`; no duration is the server's two hours. Durations: `90m`, `2h`, `1d`, `1h30m`, or bare minutes. | `mute` |
| `unmute github` | `DELETE /providers/github/mute` | `mute` |
| `poll` / `poll github` | `POST /poll` — the whole fleet, or `{ provider }` for that one alone | `push` |
| `annotate "deploy v3" --provider github --at 2026-12-11T09:30+01:00` | `POST /annotations` — no `--provider` is the whole fleet, no `--at` is now | `annotations:write` |

Run from a terminal, each asks first — `Mute github for 120 minutes on
http://localhost:3000? [y/N]` — and anything but `y` changes nothing. `--yes`
(`-y`) skips the question; a script whose stdin is not a terminal is never
asked. `--url` and `--token` fall back to the same variables as
[`status`](#108-isitdown-status); the token needs the scope in the table
([3.12](configuration.md#312-reaching-the-api-from-another-host)), and a missing one or one without
it is refused with the sentence that names the scope. On the instance's own
machine with no `API_TOKEN` set, no token is needed, as for the dashboard.

Exit code `0` when done, `1` when refused, unreachable or declined, `64` on a
usage error. A deploy pipeline's marker, unattended:

```bash
node dist/cli/index.js annotate "deploy $CI_COMMIT_SHORT_SHA" --yes
```

A runner with no checkout of this repository uses the GitHub Action or the
GitLab CI recipe instead ([API §6.8](api.md#68-deploy-markers-from-ci)): the
same request, with nothing to build.

### 10.12 `isitdown prompt`

```
usage: isitdown prompt [--url <url>] [--token <token>] [--format <template>]
```

The fleet's worst state as one short symbol, for a shell prompt or a tmux
status line (roadmap 12.3): **nothing** when every provider is operational,
`◐ 2` when two are degraded, `● GitHub` when GitHub is down (`● GitHub +1`
when another is too). `--format` takes a template with `{symbol}`, `{count}`
and `{name}`, e.g. `--format '[{symbol} {name}]'`.

It never waits for the network. It answers from a cache,
`$XDG_CACHE_HOME/isitdown/prompt.json` (`~/.cache/isitdown/` by default), and
once that is a minute old starts a detached `isitdown prompt --refresh` and
answers with what the cache says now — the prompt is one refresh behind,
never late. An instance it cannot reach prints nothing and exits `0`: a
prompt is no place for an error. The command's own work is about 20 ms; Node's
startup adds 60 or so before it, so on a slow machine prefer tmux's
`status-interval` or Starship's `command_timeout` over a prompt on every
keystroke.

**Starship** — `~/.config/starship.toml`:

```toml
[custom.isitdown]
command = "isitdown prompt"
when = true
format = "[$output]($style) "
style = "bold yellow"
```

**oh-my-zsh** — `~/.zshrc`:

```zsh
setopt PROMPT_SUBST
RPROMPT='$(isitdown prompt)'
```

**tmux** — `~/.tmux.conf`:

```tmux
set -g status-right '#(isitdown prompt) %H:%M'
set -g status-interval 15
```

`isitdown` stands for however the CLI is run here — `node
/path/to/isitdown/dist/cli/index.js`, or an alias for it. `ISITDOWN_URL` and
`ISITDOWN_TOKEN` in the shell's environment point it at the instance.

### 10.13 `isitdown history` and `isitdown report`

The Light edition's [transitions log](configuration.md#what-changed-and-when--the-transitions-log),
read where it lies (roadmap 11.3). Unlike every command above, these two talk
to no instance: they read `transitions.jsonl` and the month files beside it, so
they work on a copy of the data volume, on a stopped container, or inside a
running one.

```bash
isitdown history --since 30d --provider github
# 2026-10-03 14:00 UTC  github  Operational → Major outage — Git operations degraded
# 2026-10-03 20:00 UTC  github  Major outage → Operational

isitdown report --month 2026-10 > october.md
```

`history` prints every recorded change, oldest first, one line each — or the
records themselves with `--json`. `--since` takes a duration (`30d`, `12h`,
`90m`) or a date (`2026-10-01`), and `--provider` a comma-separated list of ids.

`report` writes a month's uptime report as Markdown: fleet uptime, one row per
provider with its uptime, time not operational and number of changes, and the
incidents seen open during the month. Uptime is computed from the transitions
alone — a status is taken to hold until the next recorded change, and time
before a provider's first reading is not counted as observed — and, as in the
UI edition, it is the share of that time spent `operational`. With no
`--month` it reports the current month so far, and says so. The report is in
English, like the UI edition's monthly report: it is a document to paste
elsewhere.

Both read `--file`, defaulting to `transitions.jsonl` beside `$DATA_PATH` (the
variable the Light edition itself reads, so `docker exec` needs no flag) and
otherwise `data/transitions.jsonl` under the current folder. A line a crash cut
short is skipped and counted on stderr, never in the output.

### 10.14 `isitdown tui`

`watch` with a keyboard (roadmap 12.4): the same instance, browsed rather than
watched.

```
usage: isitdown tui [--url <url>] [--token <token>] [--refresh <seconds>]
```

| Option | Default | Meaning |
|---|---|---|
| `--url` | `$ISITDOWN_URL`, then `http://localhost:3000` | The UI edition instance to read. |
| `--token` | `$ISITDOWN_TOKEN`, then `$API_TOKEN` | An API token ([6](api.md#6-http-api)). Without one the TUI only reads, and the write keys are not offered. |
| `--refresh` | `30` | Seconds between reads of the provider list. |

Two screens. The **list** shows every provider with its status in words,
its 90-day uptime and whether it is muted; `/` filters it by name or id as
you type, and it scrolls under the cursor however long the fleet is. **Enter**
opens a provider: its components, its open incidents, its last 90 days as one
Unicode glyph per day — `█` operational, `▆` degraded, `▄` partial outage,
`▂` major outage, `·` no data, so the chart reads without colour — with the
window's incident count and downtime, and its most recent incidents.

| Key | Does |
|---|---|
| `↑` `↓` or `j` `k`, `PgUp` `PgDn` | move |
| `Enter` or `→` | open the provider |
| `Esc`, `←` or `Backspace` | back to the list; in the filter, clear it |
| `/` | filter the list |
| `r` | read again now |
| `m` / `u` / `p` | mute (the instance's default length), unmute, poll — with a token only, and after a y/N |
| `q` or `Ctrl+C` | quit |

The write keys are the write commands of
[10.11](#1011-isitdown-mute-unmute-poll-annotate) behind a key: the same
routes, the same scopes, the same y/N, and a refusal says which scope the
token lacks. The screen fits any terminal from 80×24 down and redraws on a
resize. It needs one, too: piped or run from a script it stops and points
at `isitdown status --json`. No dependency was added for it — escape codes by
hand, like `watch`.
