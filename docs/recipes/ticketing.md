# Tickets in ServiceNow, Jira Service Management and GitLab

**Ready files:** [`examples/ticketing/`](../../examples/ticketing/)

One ticket per provider incident: opened when the provider declares it, updated
as the provider writes, closed when it resolves. All three use the generic
webhook ([3.6](../configuration.md#36-notification-channels)), in either
edition, with no code in IsItDown.

## The event

This is what arrives when GitHub declares an incident:

```json
{
  "schemaVersion": 1,
  "change": {
    "kind": "incident_opened",
    "providerId": "github",
    "currentStatus": "major_outage",
    "incident": {
      "id": "7l9q2k4wzv1c",
      "name": "Errors on API requests",
      "impact": "major",
      "status": "investigating",
      "updatedAt": "2026-12-01T10:00:00.000Z"
    },
    "at": "2026-12-01T10:01:12.000Z"
  },
  "service": { "id": "github", "name": "GitHub", "statusUrl": "https://www.githubstatus.com" },
  "message": "🔴 GitHub — MAJOR OUTAGE\n…"
}
```

| Field | In the ticket |
|---|---|
| `change.kind` | what to do: `incident_opened` creates, `incident_updated` comments, `incident_resolved` closes |
| `change.providerId` + `change.incident.id` | the key that finds the ticket again; it stays the same for the whole incident |
| `service.name` + `change.incident.name` | the title; `name` can be empty |
| `message` | the description, and each comment |
| `change.currentStatus` | the priority, if you set one |
| `change.drill` | present on a fire drill: ignore the event |

Only incidents become tickets. A provider that publishes none, such as an HTTP
probe, sends `status_change` instead, and these recipes ignore it.

There is one webhook channel, so it feeds one tool. To feed two, put n8n or
Node-RED in front ([`examples/`](../../examples/)). To open tickets for some
providers only, use a routing rule
([3.7](../configuration.md#37-notification-routing)).

The scripts are tested against stand-ins, and the Jira rule follows Atlassian's
documentation. None of the three has been run on a live instance, so check yours
with a test project first.

## ServiceNow

A Scripted REST resource checks the signature and writes to the `incident`
table, with the key in `correlation_id`.

1. In **System Web Services → Scripted REST APIs**, in the *Global* scope,
   create an API, then a resource with method `POST`.
2. Paste
   [`servicenow-resource.js`](../../examples/ticketing/servicenow-resource.js)
   as its script.
3. In the resource's **Security** tab, clear **Requires authentication**: the
   signature takes its place, and a request without a valid one gets a `401`.
4. Create the system property `isitdown.webhook.secret`, of type *password2*,
   with a long random value.
5. Change `close_code` in the script to one your instance offers.
6. Point IsItDown at it, with the same secret:

```bash
WEBHOOK_URL=https://<instance>.service-now.com/api/<namespace>/<api>
WEBHOOK_SECRET=<the property's value>
```

If every request gets a `401`, compare the two clocks first: a request more than
five minutes old is refused.

## Jira Service Management

An automation rule reads the fields directly, with no script. Automation can
neither read our headers nor compute a signature, so here the secret in the URL
is the only protection: leave `WEBHOOK_SECRET` unset.

1. In the project, **Automation → Create rule**, trigger **Incoming webhook**,
   with **No issues from the webhook**.
2. Copy its URL and secret, and join them with a slash. IsItDown treats the
   whole URL as a credential and never logs it.

```bash
WEBHOOK_URL=<webhook URL>/<secret>
```

3. Add a condition that `{{webhookData.change.drill}}` is not `true`.
4. Add an **If** block, `{{webhookData.change.kind}}` equals `incident_opened`,
   with **Create issue**:

| Field | Value |
|---|---|
| Summary | `{{webhookData.service.name}}: {{webhookData.change.incident.name}}` |
| Description | `{{webhookData.message}}` |
| Labels | `isitdown-{{webhookData.change.incident.id}}` |

5. After it, add a branch **For JQL**, so that the next steps act on that ticket:

```
labels = "isitdown-{{webhookData.change.incident.id}}" AND statusCategory != Done
```

6. In the branch, if the kind is `incident_updated` or `incident_resolved`,
   comment with `{{webhookData.message}}`; if it is `incident_resolved`, also
   transition the issue to your done status.

Trust the rule's audit log rather than the delivery log: Atlassian can answer
`200` even when the secret is wrong.

## GitLab Issues

The webhook triggers a pipeline, and GitLab hands its job the body as a file. A
short script opens, comments on and closes the issue. The key goes in the
issue's description.

1. Use a project of its own for the issues: the trigger starts every job whose
   rules allow it.
2. Commit [`gitlab-ci.yml`](../../examples/ticketing/gitlab-ci.yml) as
   `.gitlab-ci.yml`, and
   [`gitlab-issue.mjs`](../../examples/ticketing/gitlab-issue.mjs) beside it.
3. Create a project access token with the *Reporter* role and the `api` scope.
   Save it as the masked CI/CD variable `ISITDOWN_GITLAB_TOKEN`.
4. In **Settings → CI/CD → Pipeline trigger tokens**, add a token and build the
   URL:

```bash
WEBHOOK_URL=https://gitlab.example.com/api/v4/projects/<project id>/ref/main/trigger/pipeline?token=<trigger token>
```

The job never sees the request's headers, so it cannot check the signature: the
trigger token is the credential. Every event starts a pipeline, including those
the script then ignores.
