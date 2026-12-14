# Un'agenzia che sorveglia i vendor dei clienti

**Config pronto:** [`examples/recipes/agency.yml`](../../examples/recipes/agency.yml)

Un solo IsItDown per tutti i clienti: sapere quale cliente tocca l'outage di un
vendor prima che telefoni, e avvisare i clienti che hanno chiesto di saperlo.

## Cosa aggiunge al percorso base

- **Un gruppo per cliente** — `client-acme`, `client-globex`. Lo stack di ogni
  cliente ha un solo stato combinato, e una sola regola di routing lo copre per
  quanti vendor aggiunga ([3.10](../configuration.it.md#310-gruppi-di-provider--il-mio-stack)).
- **Tag per ciò che è condiviso** — un provider ha un solo gruppo, quindi un
  vendor che usano tutti i clienti porta invece `tags: [shared]`
  ([3.26](../configuration.it.md#326-tag)).
- **Routing per cliente** — lo Slack dell'agenzia sente tutto; Globex ha chiesto
  i major outage sul suo Teams, quindi una regola `group:client-globex` sopra la
  catch-all li manda a entrambi.

```yaml
routing:
  - provider: group:client-globex
    minSeverity: major_outage
    channels: [slack, teams]
  - provider: "*"
    channels: [slack]
```

## Variabili

| Variabile | Cosa |
|---|---|
| `SLACK_WEBHOOK_URL` | il canale dell'agenzia |
| `GLOBEX_TEAMS_WEBHOOK_URL` | l'URL del trigger Power Automate che ti ha dato Globex |

## Poi

- **Una pagina di stato per i clienti** è una funzione dell'edizione UI:
  `PUBLIC_PAGE=true`, e per ogni provider se si vede, con quale alias ("Il nostro
  provider di pagamenti") e con quanto dettaglio
  ([3.18](../configuration.it.md#318-la-pagina-di-stato-pubblica)). L'edizione Light non
  ha pagine; importa questo file in **Settings → Data** dell'edizione UI e gli
  stessi gruppi e regole passano di là.
- Più di qualche cliente: dividi il file con `include`, un frammento per cliente
  ([dividere `config.yml`](../configuration.it.md#dividere-configyml--include)).
