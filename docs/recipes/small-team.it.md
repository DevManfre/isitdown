# Un team piccolo con Slack e PagerDuty

**Config pronto:** [`examples/recipes/small-team.yml`](../../examples/recipes/small-team.yml)

Tutto va nel canale del team; chiama qualcuno solo ciò per cui vale la pena
svegliarlo; e le notti restano tranquille.

## Cosa aggiunge al percorso base

- **Due canali** — Slack al posto di Telegram, PagerDuty accanto.
- **Routing per gravità** — due regole, vince la prima che corrisponde
  ([3.7](../configuration.it.md#37-instradamento-delle-notifiche)): un major outage va a
  entrambi, tutto il resto solo a Slack. Il rientro da un outage porta la
  gravità dell'outage, quindi anche PagerDuty riceve il cessato allarme e
  risolve l'incidente.
- **Quiet hours** — dalle 22:00 alle 08:00 passa solo un major outage, e quello
  chiama anche PagerDuty ([3.8](../configuration.it.md#38-politica-di-consegna--ore-di-silenzio-riepiloghi-limiti)).
  Imposta `timeZone` sul tuo fuso.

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

## Variabili

| Variabile | Cosa |
|---|---|
| `SLACK_WEBHOOK_URL` | l'incoming webhook del canale |
| `PAGERDUTY_ROUTING_KEY` | la chiave d'integrazione Events API v2 del servizio da chiamare |

## Poi

- Le chiamate per un provider che oscilla sono la prima lamentela:
  `confirmSamples: 2` aspetta due letture concordi prima di mandare qualcosa.
- Se un provider conta più degli altri, metti una regola che lo nomina sopra le
  due catch-all.
