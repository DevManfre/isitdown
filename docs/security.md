[← README](../README.md)

## 11. Security

What IsItDown trusts, what it keeps and where, and what someone in a given
position can do to it. This page is the threat model; how to report a
vulnerability is in [SECURITY.md](../SECURITY.md).

### 11.1 The deployment this model assumes

One operator, one instance, on a machine they control. The UI edition's
dashboard is meant for the loopback or a LAN the operator trusts; the
Compose file publishes it on `127.0.0.1:3000` and nowhere else. The Light
edition has no HTTP server at all.

Everything below follows from that. Where a feature reaches past it — a token
for another host, a public page, a provider's push — it is opt-in, off by
default, and named in [11.4](#114-surfaces-reachable-from-off-the-machine).

### 11.2 What is trusted

| Who or what | Trusted with | Why |
|---|---|---|
| Whoever can reach the UI edition's port, with no `API_TOKEN` set | Everything: every route, read and write | The port *is* the boundary. Bound to `127.0.0.1`, that is the operator. |
| A request from the loopback, with `API_TOKEN` set | Everything (unless `API_LOCAL_BYPASS=false`) | Keeps the operator's own dashboard working with no token in the browser. |
| Whoever knows `DASHBOARD_PASSPHRASE` | Everything, from any host, for 30 days per login | Roadmap 9.2: one shared secret, not accounts. Once set, this machine is no longer trusted on its address alone — only a session or a token gets in ([configuration §3.12](configuration.md#312-reaching-the-api-from-another-host)). |
| The holder of `API_TOKEN` | Reading: `GET` and `HEAD`, from any host | One key, no identities, no expiry; it must never be worth more than reading ([configuration §3.12](configuration.md#312-reaching-the-api-from-another-host)). |
| Whoever writes `config.yml` (Light) | Everything, including private addresses | Only the operator writes it. |
| A plugin in `PLUGINS_DIR` | Everything the poller can do, every resolved credential | It is code, loaded into the process ([configuration §3.14](configuration.md#314-adapter-plugins)). |
| A provider's status page | Nothing | Every response is validated with zod before use; a malformed one is an error on that provider. |
| The host and the container runtime | Everything | Whoever controls the host reads the data volume. |
| A reverse proxy listed in `TRUSTED_PROXY` | Naming the user (`IDENTITY_HEADER`) and the real client (`X-Forwarded-For`) | Roadmap 9.3: the name only labels the history and markers, it grants nothing; the client address decides the local bypass. Unset, no proxy is trusted ([Docker §4.13](docker.md#413-behind-an-authenticating-reverse-proxy)). |

Not trusted: `X-Forwarded-For` and the identity header from any address outside
`TRUSTED_PROXY` (a client writes them, so they never decide whether a request is
local or who made it — the identity header is removed before any route sees it), a browser `Origin` that is not the dashboard's own (writes are
refused with `403`), a `Host` that is not `localhost`, an IP address or a name in
`ALLOWED_HOSTS`.

**The container.** The image is distroless (no shell, no package manager) and
runs as uid 1000. The shipped Compose file starts it with a read-only root
filesystem, `/tmp` as tmpfs, every capability dropped and `no-new-privileges`
([Docker §4.3](docker.md#43-volumes-healthchecks-users)); the Helm chart and
`deploy/k8s/` do the same. A code-execution bug in a dependency therefore cannot
persist a file outside the data volume or find a shell to use. Without a
container, the systemd unit in `deploy/systemd/` draws the same lines and more
— a throwaway user, no capability, a system-call filter — and rates 1.2 on
`systemd-analyze security` ([Docker §4.14](docker.md#414-without-containers-a-hardened-systemd-service)).

### 11.3 What is stored where

| What | Where | At rest |
|---|---|---|
| Channel credentials, `AI_API_KEY` (UI) | `secrets.env` beside the database, mode `0600` | AES-256-GCM with `SECRETS_KEY` set (roadmap 9.8); otherwise plain text, protected by file mode and the volume |
| Channel credentials (Light) | The container's environment; `config.yml` holds only `${VAR}` references | Wherever the environment comes from (`.env`, `env_file`) |
| Configuration, history, incidents, notes, delivery log (UI) | SQLite in the data volume | Plain text. Holds variable *names*, never credential values |
| Web-push key pair (UI) | Two rows in the database | Plain text |
| State (Light) | The state file in the data volume | Plain text, no credentials |
| Downloaded and scheduled backups | Wherever they are saved or uploaded | A copy of the database, with `secrets.env` and the web-push key pair left out |
| Backup upload credentials | `BACKUP_WEBDAV_URL`, `BACKUP_S3_URL`, in the environment | As above for environment variables |

IsItDown encrypts one thing itself: the saved credentials, when `SECRETS_KEY`
is set ([configuration §3.4](configuration.md#34-how-secrets-are-handled)) —
the key must live outside the data volume, or a copy of the volume still opens
them. Everything else is left to the host's disk encryption. No API response, page, log line or error message contains a resolved
secret, and tests assert it; the dashboard can *set* a credential but never read
one back ([configuration §3.4](configuration.md#34-how-secrets-are-handled)).

### 11.4 Surfaces reachable from off the machine

Each is off until the operator turns it on.

| Surface | Turned on by | Protected by | What it gives |
|---|---|---|---|
| The API with a token | `API_TOKEN` | The token, read-only | Every `GET`: configuration (without credential values), history, incidents |
| The dashboard behind a passphrase | `DASHBOARD_PASSPHRASE` | The passphrase, ten guesses a minute per client; then a signed `HttpOnly`, `SameSite=Strict` cookie | Everything the operator can do |
| `/public` | `PUBLIC_PAGE=true` | Nothing — it is public on purpose | The providers in `PUBLIC_PAGE_PROVIDERS` (all enabled ones when unset), minus any a provider's own `publicPage` setting hides, aliases or limits ([3.18](configuration.md#318-the-public-status-page)); it takes no request input |
| `/push/:id` | `PUSH_TOKEN` | The token in the URL; `404` when unset | A trigger to read that provider *now* — the body is never parsed into a status |
| `/heartbeat/:id` | `HEARTBEAT_TOKEN` | The token in the URL | A ping recorded for one heartbeat provider |
| The outpost's `POST /probe` | Running the outpost | `OUTPOST_TOKEN`, required to start | One probe run from the outpost's network; status-page adapters are refused |
| `/health`, `/ready` | Always | Nothing | Whether the process is up; never gated, for container probes |

A token in a URL (`/push`, `/heartbeat`) ends up in the provider's settings and
in any proxy's access log: treat it as a credential and rotate it by changing the
variable.

**Rate limits** (roadmap 9.9). A leaked push URL, or anything else that can
reach the dashboard, cannot hammer it: every request but a read draws from a
per-client token bucket, and over the limit the answer is `429` with
`Retry-After`, counted in `isitdown_rate_limited_total`. Three buckets, per
minute by default — `push` 120 (`/push/:id`, `/heartbeat/:id`, any method),
`outbound` 10 (the writes that make IsItDown read someone else's server: manual
poll, channel test, adapter probe, detection and previews, incident summary),
`write` 120 (everything else). `RATE_LIMITS` changes them
([configuration §3.3](configuration.md#33-environment-variables)). The client is
the socket's address; `X-Forwarded-For` counts only from a `TRUSTED_PROXY`, so a
client cannot buy a fresh bucket by writing the header. The limiter runs before
the API token check, so guessing a token spends the same bucket. It is in
memory: a restart refills every bucket.

**Browser headers** (roadmap 9.10). Every response carries
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a
`Permissions-Policy` that turns off camera, microphone, geolocation and the
other powerful features. Its Content-Security-Policy depends on what it is:

| Response | Policy |
|---|---|
| The dashboard (`/`) | Scripts and styles from the instance itself, plus a nonce fresh on every response for the pre-paint theme script and the `<style>` tags libraries write at runtime; Google Fonts; images from any `https:` origin (provider favicons); connections to the instance only. Never framed: `frame-ancestors 'none'`. |
| `/public` | Its own `<style>`, allowed by hash, and nothing else. Framable anywhere: it is public and read-only. |
| The monthly report | Its own `<style>` by hash, nothing else, never framed. |
| Everything else (JSON, SVG, CSV, files) | `default-src 'none'`: loads nothing, runs nothing, never framed. |

None of them allows `unsafe-inline` or `unsafe-eval`. A `<style>` or `<script>`
smuggled into the page as markup has no nonce, so the browser refuses it.

### 11.5 What each attacker can do

**On the LAN, with the dashboard published beyond the loopback and no token.**
Everything the operator can: read the configuration, add or delete providers,
change channels, restore a backup, send notifications through the configured
channels. This is why the Compose file binds to `127.0.0.1`; publishing the port
wider is the operator's decision, and the answer is a reverse proxy with its own
authentication in front, plus `API_TOKEN` and `API_LOCAL_BYPASS=false`.

**With the dashboard passphrase.** Everything the operator can, like the row
above, from any host that reaches the port. A stolen session cookie is worth
the same until it expires or the passphrase changes; guessing the passphrase
from a captured cookie means one scrypt derivation per guess. This is why a
passphrase shorter than 12 characters is warned about at startup, and why the
cookie is `Secure` whenever the request arrived over HTTPS.

**With the API token.** Read everything a `GET` returns. Write nothing: any other
method answers `403`, from this machine as much as from anywhere.

**With write access to the dashboard.** Beyond changing the configuration, two
things worth knowing:

- *Reaching the network through the probes.* A provider or probe address is
  checked against the egress policy on the address it resolves to, on every
  redirect hop: the UI edition refuses private, loopback and link-local
  addresses (cloud metadata included) unless `EGRESS_ALLOW` lists them
  ([configuration §3.38](configuration.md#338-the-egress-policy--what-a-probe-may-reach)).
  The Light edition reads private and loopback addresses, because only the
  operator writes its configuration; `OUTBOUND_BLOCK_PRIVATE=true` makes it
  refuse too. Link-local is refused in both.
- *Reading credentials.* Not possible through the dashboard: values go in, never
  out. A credential can be *replaced*, so a channel can be pointed elsewhere.

**With the Docker socket mounted.** The Docker API has no read-only mode, and
`:ro` on the socket does not make one: whoever holds it controls the daemon, and
so the host. Use the socket proxy the `docker` adapter's documentation shows,
which answers only the container list.

This is why the dashboard has no "update now" button (roadmap 10.14, decided
against): it would need that socket, handing root on the host to a page that
has no login by default. It shows the command to copy instead.

**With a plugin in `PLUGINS_DIR`.** Anything the process can do. A plugin is
installed by the operator, on the operator's judgment, like any other code.

**Upstream, as a provider or a probed host.** It can send a malformed or
hostile response; the adapter's zod schema rejects what it does not expect, and
the worst outcome is a wrong reading of that one provider. With incident
summaries on ([configuration §3.36](configuration.md#336-incident-summaries--settings--ai-implementation)),
a provider's incident text reaches the model the operator named; the summary is
shown as the model's text, never acted on.

**Receiving the webhook.** Anyone who learns the webhook URL can post to the
receiver. Set `WEBHOOK_SECRET` and verify `X-IsItDown-Signature` and its
timestamp, so a forged or replayed request can be told apart
([configuration §3.6](configuration.md#36-notification-channels)).

### 11.6 Out of scope

- **Several users.** No accounts, no roles, no per-user audit. One operator is a
  declared non-goal.
- **Exposure to the Internet without a proxy.** The dashboard has no
  authentication of its own; putting it on a public address without an
  authenticating reverse proxy in front is outside what this model covers. The
  one exception is `DEMO_MODE=true`: made-up data, every write refused, no
  outgoing HTTP request ([3.2](configuration.md#a-demo-with-a-past--demo_seed)).
- **A compromised host or container runtime.** Whoever has it has the data
  volume and the running process's environment — `SECRETS_KEY` included, so an
  encrypted `secrets.env` does not hold against it.
- **Encryption at rest beyond the saved credentials.** The database and state
  file are left to the host's disk encryption.
- **Status pages behind a login.** Only public status pages are read.
