# Un'app Next.js su Vercel

**Config pronto:** [`examples/recipes/nextjs-vercel.yml`](../../examples/recipes/nextjs-vercel.yml)

"Siamo noi o sono loro?" — per un'app scritta su GitHub, installata da npm,
pubblicata su Vercel, dietro Cloudflare e collegata a un database gestito.

## Cosa aggiunge al percorso base

- **Lo stack** — Vercel, GitHub, npm, Cloudflare e Supabase, tutti dal catalogo.
  Sostituisci il database con il tuo: PlanetScale, Turso, Upstash e MongoDB sono
  in `src/adapters/catalog.json` allo stesso modo.
- **Una sonda sulla tua app** — l'unica cosa per cui nessuna pagina di un vendor
  risponde. L'adapter `http` legge `/api/health` e considera degradata qualunque
  risposta oltre 1,5 s
  ([adapter `http`](../configuration.it.md#ladapter-http--sondare-un-endpoint-tuo)).
- **Un gruppo** — ogni voce ha `group: my-app`, così lo stack ha un solo stato
  combinato, decide il membro peggiore
  ([3.10](../configuration.it.md#310-gruppi-di-provider--il-mio-stack)).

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

## Variabili

| Variabile | Cosa |
|---|---|
| `TELEGRAM_BOT_TOKEN` | il token del bot, da @BotFather |
| `TELEGRAM_CHAT_ID` | la chat in cui scrive |

## Poi

- Una route come `/api/health` dovrebbe toccare il database, altrimenti la sonda
  dice solo che l'edge è su: falle eseguire una query economica.
- Usare Slack o Discord invece di Telegram cambia un solo blocco — vedi
  [3.6](../configuration.it.md#36-canali-di-notifica).
