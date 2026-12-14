# A Next.js app on Vercel

**Ready config:** [`examples/recipes/nextjs-vercel.yml`](../../examples/recipes/nextjs-vercel.yml)

"Is it us or is it them?" — for an app built on GitHub, installed from npm,
deployed to Vercel, behind Cloudflare and talking to a hosted database.

## What it adds to the base path

- **The stack** — Vercel, GitHub, npm, Cloudflare and Supabase, all from the
  catalog. Swap the database for yours: PlanetScale, Turso, Upstash and MongoDB
  are in `src/adapters/catalog.json` the same way.
- **A probe on your own app** — the one thing no vendor page answers for. The
  `http` adapter reads `/api/health` and calls anything over 1.5 s degraded
  ([`http` adapter](../configuration.md#the-http-adapter--probing-your-own-endpoint)).
- **One group** — every entry carries `group: my-app`, so the stack has one
  combined status, worst member wins
  ([3.10](../configuration.md#310-provider-groups--my-stack)).

```yaml
  - id: my-app-health
    name: My app
    adapter: http
    baseUrl: https://my-app.example.com
    group: my-app
    options:
      path: "/api/health"
      expectStatus: "200-299"
      slowMs: "1500"
```

## Variables

| Variable | What |
|---|---|
| `TELEGRAM_BOT_TOKEN` | the bot's token, from @BotFather |
| `TELEGRAM_CHAT_ID` | the chat it posts to |

## Next

- A route like `/api/health` should touch the database, or the probe only says
  the edge is up: have it run one cheap query.
- Using Slack or Discord instead of Telegram changes one block — see
  [3.6](../configuration.md#36-notification-channels).
