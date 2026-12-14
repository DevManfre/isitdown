# A small team on Slack and PagerDuty

**Ready config:** [`examples/recipes/small-team.yml`](../../examples/recipes/small-team.yml)

Everything goes to the team channel; only what is worth waking someone for
pages; and nights stay quiet.

## What it adds to the base path

- **Two channels** — Slack in place of Telegram, PagerDuty beside it.
- **Routing by severity** — two rules, first match wins
  ([3.7](../configuration.md#37-notification-routing)): a major outage goes to
  both, everything else to Slack only. The recovery from an outage carries the
  outage's severity, so PagerDuty also hears the all-clear and resolves the
  incident.
- **Quiet hours** — from 22:00 to 08:00 only a major outage gets through, and
  that one also pages ([3.8](../configuration.md#38-delivery-policy--quiet-hours-digests-caps)).
  Set `timeZone` to yours.

```yaml
routing:
  - provider: "*"
    minSeverity: major_outage
    channels: [slack, pagerduty]
  - provider: "*"
    channels: [slack]

delivery:
  quietHours:
    enabled: true
    start: "22:00"
    end: "08:00"
    timeZone: "Europe/Rome"
    minSeverity: major_outage
```

## Variables

| Variable | What |
|---|---|
| `SLACK_WEBHOOK_URL` | the channel's incoming webhook |
| `PAGERDUTY_ROUTING_KEY` | the Events API v2 integration key of the service to page |

## Next

- Flapping pages are the first complaint: `confirmSamples: 2` waits for two
  agreeing polls before anything is sent.
- If a provider matters more than the rest, put a rule naming it above the two
  catch-alls.
