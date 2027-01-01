[← README](../README.md)

## 14. Compared with the alternatives

**Last checked: 2026-12-15.** Prices, counts and release dates move; every
figure below links to where it was read. This page is checked again before
every major release.

IsItDown answers one question: *is a service I depend on down, by its own
account?* It reads the vendors' public status pages, on your own machine, and
tells you when one changes. Most tools people compare it with answer a
different question — *is my own service up?* — by probing it. Both are useful,
and plenty of people should run one of each.

### 14.1 At a glance

| | Reads vendors' status pages | Probes your own endpoints | Runs where | Licence | Price |
|---|---|---|---|---|---|
| **IsItDown** | Yes — 207 in the catalog, plus any Statuspage, instatus, Better Stack, cState… page by URL | Yes: HTTP, TCP, ICMP, DNS, Docker, IMAP | Your machine (container) | MIT | Free |
| [StatusGator](https://statusgator.com/) | Yes — 13,570+ services | No | Hosted | Proprietary | Free plan; paid from $79/month ([plans](https://statusgator.com/plans)) |
| [IsDown](https://isdown.app/) | Yes — 6,320+ services | No | Hosted | Proprietary | 14-day trial; from $27/month ([pricing](https://isdown.app/pricing)) |
| [Uptime Kuma](https://github.com/louislam/uptime-kuma) | No | Yes: HTTP, keyword, JSON, TCP, ping, DNS, push, Docker… | Your machine | MIT | Free |
| [Gatus](https://github.com/TwiN/gatus) | No | Yes: HTTP, ICMP, TCP, UDP, DNS, gRPC, SSH, TLS… | Your machine | Apache-2.0 | Free |
| [Upptime](https://github.com/upptime/upptime) | No | Yes: HTTP, from GitHub Actions | GitHub (Actions, Issues, Pages) | MIT | Free |
| [Statping-ng](https://github.com/statping-ng/statping-ng) | No | Yes: HTTP, TCP | Your machine | GPL-3.0 | Free |

| | Notification channels | History | Public status page |
|---|---|---|---|
| **IsItDown** | 33, from Telegram and ntfy to PagerDuty, MQTT and Grafana annotations | Raw readings for `retentionDays` (120 by default), daily rollups beyond | Yes, with per-provider privacy ([3.18](configuration.md#318-the-public-status-page)) |
| StatusGator | Slack, Teams, Discord, Google Chat, email, SMS, PagerDuty, Opsgenie, webhook… | 1 month (free) to 24 months, by plan | Yes, 1–5 boards by plan |
| IsDown | 20+; PagerDuty, Opsgenie and webhooks from the Premium plan | 6–24 months, by plan | Yes, 2 to unlimited by plan |
| Uptime Kuma | 90+ | Not documented | Yes, several, each on its own domain |
| Gatus | About 40 | Last 100 results per endpoint by default (configurable) | Yes |
| Upptime | Slack, Teams, Telegram, Discord, email and SMS gateways… | Every check, in git | Yes, on GitHub Pages |
| Statping-ng | Email, Slack, Twilio and more | Not documented | Yes |

Sources: the projects' READMEs and release pages, and the vendors' pricing
pages, all read on 2026-12-15.

### 14.2 Where the other one wins

- **StatusGator** — sixty-odd times the vendors, with nothing to run.
  Crowd-sourced early warnings can fire before a vendor admits a problem;
  IsItDown only knows what the page says, plus what your own probes measure.
  Team accounts and long history come with the plan.
- **IsDown** — the same, cheaper: thousands of vendors, no ops, status pages
  your own customers can subscribe to.
- **Any hosted service, for failover** — when your network or your host is
  down, a self-hosted IsItDown is down with it, and cannot tell you. A hosted
  checker keeps watching from outside.
- **Uptime Kuma** — the best choice for probing your own services: more monitor
  types, 90+ notification services, a polished UI and a very large community.
  IsItDown's probes exist to cross-check a vendor's page, not to replace Kuma.
- **Gatus** — assertions on the response (body, certificate expiry, response
  time) written as configuration, in a very small footprint.
- **Upptime** — no infrastructure at all, and a free public status page whose
  whole history is a git log.
- **Statping-ng** — a small single binary with a status page built in. Its last
  release, v0.93.0, is from 2025-06-04, and nothing has been committed since
  ([commits](https://github.com/statping-ng/statping-ng/commits)).

### 14.3 Where IsItDown fits

- You depend on vendors (a code host, a CDN, a payment processor, a model API)
  and want to know when *they* say they are down — without a subscription, and
  without sending the list of your vendors to a third party.
- You want that next to a few probes of your own boxes, in one place, with the
  vendors' components, incidents and maintenance windows rather than a single
  up/down bit.
- You want to know how late the news arrives: the delay between a vendor
  publishing an incident and IsItDown reading it is measured and published, per
  adapter ([15](detection.md)).
- You already run one of the tools above: `isitdown import` reads an Uptime
  Kuma, Gatus, Statping or StatusGator export ([10.3](cli.md#103-isitdown-import)).

Something here out of date or unfair to a project? Open an issue — the point of
this page is that it is right.
