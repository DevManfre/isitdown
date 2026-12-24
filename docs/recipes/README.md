# Recipes

Short, case-shaped pages for the Light edition. Each one starts from the
[base path](../configuration.md#30-the-base-path) — a few providers and one
channel — adds only what its case needs, and ships a ready `config.yml` in
[`examples/recipes/`](../../examples/recipes/) that a test validates against the
schema.

| Recipe | Adds to the base path | Config |
|---|---|---|
| [A Next.js app on Vercel](nextjs-vercel.md) | the deploy stack, a probe on your own app, one group | [`nextjs-vercel.yml`](../../examples/recipes/nextjs-vercel.yml) |
| [A homelab with Home Assistant](homelab.md) | ping and HTTP probes on the LAN, MQTT and a webhook into Home Assistant | [`homelab.yml`](../../examples/recipes/homelab.yml) |
| [A small team on Slack and PagerDuty](small-team.md) | two channels, routing by severity, quiet hours | [`small-team.yml`](../../examples/recipes/small-team.yml) |
| [An agency watching its clients' vendors](agency.md) | one group per client, routing per client, tags | [`agency.yml`](../../examples/recipes/agency.yml) |
| [Building on AI APIs](ai-developer.md) | model providers, two agreeing polls before an alert | [`ai-developer.yml`](../../examples/recipes/ai-developer.yml) |

One more needs no `config.yml` of its own and works with both editions:
[tickets in ServiceNow, Jira Service Management and GitLab](ticketing.md).

## Using one

```bash
cp examples/recipes/small-team.yml config.yml   # pick yours
node dist/light/check.js config.yml             # every problem at once, offline
```

Put each `${VAR}` the file names in `.env` — secrets never go in the file.
[`check`](../configuration.md#39-validating-a-configyml--the-check-command)
reads the file through the same loader the edition starts with and lists every
problem. The first line points your editor at the published JSON Schema, so completion and
validation work while you adapt it. Everything a recipe leaves out keeps its
default; the full reference is [Configuration](../configuration.md).
