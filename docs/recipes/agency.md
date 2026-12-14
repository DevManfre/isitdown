# An agency watching its clients' vendors

**Ready config:** [`examples/recipes/agency.yml`](../../examples/recipes/agency.yml)

One IsItDown for every client: know which client a vendor outage touches before
they ring, and tell the clients who asked to be told.

## What it adds to the base path

- **One group per client** — `client-acme`, `client-globex`. Each client's stack
  gets one combined status, and one routing rule covers it however many vendors
  it gains ([3.10](../configuration.md#310-provider-groups--my-stack)).
- **Tags for what is shared** — a provider has one group, so a vendor every
  client uses carries `tags: [shared]` instead
  ([3.26](../configuration.md#326-tags)).
- **Routing per client** — the agency's Slack hears everything; Globex asked for
  major outages on their Teams, so a `group:client-globex` rule above the
  catch-all sends those to both.

```yaml
routing:
  - provider: group:client-globex
    minSeverity: major_outage
    channels: [slack, teams]
  - provider: "*"
    channels: [slack]
```

## Variables

| Variable | What |
|---|---|
| `SLACK_WEBHOOK_URL` | the agency's own channel |
| `GLOBEX_TEAMS_WEBHOOK_URL` | the Power Automate trigger URL Globex gave you |

## Next

- **A status page for clients** is a UI edition feature: `PUBLIC_PAGE=true`, and
  per provider whether it is shown, under which alias ("Our payments provider")
  and in how much detail ([3.18](../configuration.md#318-the-public-status-page)).
  The Light edition has no pages; import this file in the UI edition's
  **Settings → Data** and the same groups and rules carry over.
- More than a handful of clients: split the file with `include`, one fragment
  per client ([splitting `config.yml`](../configuration.md#splitting-configyml--include)).
