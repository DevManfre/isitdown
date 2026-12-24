# Ricette

Pagine brevi, pensate per un caso, per l'edizione Light. Ognuna parte dal
[percorso base](../configuration.it.md#30-il-percorso-base) — pochi provider e un
canale — aggiunge solo ciò che serve al suo caso, e porta con sé un `config.yml`
pronto in [`examples/recipes/`](../../examples/recipes/) che un test valida contro
lo schema.

| Ricetta | Cosa aggiunge al percorso base | Config |
|---|---|---|
| [Un'app Next.js su Vercel](nextjs-vercel.it.md) | lo stack del deploy, una sonda sulla tua app, un gruppo | [`nextjs-vercel.yml`](../../examples/recipes/nextjs-vercel.yml) |
| [Un homelab con Home Assistant](homelab.it.md) | sonde ping e HTTP in LAN, MQTT e un webhook verso Home Assistant | [`homelab.yml`](../../examples/recipes/homelab.yml) |
| [Un team piccolo con Slack e PagerDuty](small-team.it.md) | due canali, routing per gravità, quiet hours | [`small-team.yml`](../../examples/recipes/small-team.yml) |
| [Un'agenzia che sorveglia i vendor dei clienti](agency.it.md) | un gruppo per cliente, routing per cliente, tag | [`agency.yml`](../../examples/recipes/agency.yml) |
| [Sviluppare su API di AI](ai-developer.it.md) | i provider dei modelli, due letture concordi prima di un avviso | [`ai-developer.yml`](../../examples/recipes/ai-developer.yml) |

Un'altra non ha un `config.yml` suo e vale per entrambe le edizioni:
[ticket in ServiceNow, Jira Service Management e GitLab](ticketing.it.md).

## Come usarne una

```bash
cp examples/recipes/small-team.yml config.yml   # scegli la tua
node dist/light/check.js config.yml             # tutti i problemi insieme, offline
```

Metti in `.env` ogni `${VAR}` che il file nomina: i segreti non vanno mai nel file.
[`check`](../configuration.it.md#39-validare-un-configyml--il-comando-check)
legge il file con lo stesso loader con cui parte l'edizione ed elenca ogni
problema. La prima riga indica all'editor il JSON Schema pubblicato, così
completamento e validazione funzionano mentre lo adatti. Tutto ciò che una
ricetta tralascia resta al suo default; il riferimento completo è
[Configurazione](../configuration.it.md).
