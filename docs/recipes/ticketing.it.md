# Ticket in ServiceNow, Jira Service Management e GitLab

**File pronti:** [`examples/ticketing/`](../../examples/ticketing/)

Un ticket per ogni incidente di un provider: aperto quando il provider lo
dichiara, aggiornato man mano che il provider scrive, chiuso quando si risolve.
Tutti e tre usano il webhook generico
([3.6](../configuration.it.md#36-canali-di-notifica)), in entrambe le edizioni,
senza codice dentro IsItDown.

## L'evento

Questo è ciò che arriva quando GitHub dichiara un incidente:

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

| Campo | Nel ticket |
|---|---|
| `change.kind` | cosa fare: `incident_opened` crea, `incident_updated` commenta, `incident_resolved` chiude |
| `change.providerId` + `change.incident.id` | la chiave che ritrova il ticket; resta la stessa per tutto l'incidente |
| `service.name` + `change.incident.name` | il titolo; `name` può essere vuoto |
| `message` | la descrizione, e ogni commento |
| `change.currentStatus` | la priorità, se ne imposti una |
| `change.drill` | presente in un'esercitazione: ignora l'evento |

Solo gli incidenti diventano ticket. Un provider che non ne pubblica, come una
sonda HTTP, manda invece `status_change`, e queste ricette lo ignorano.

Il canale webhook è uno solo, quindi alimenta un solo strumento. Per alimentarne
due, metti davanti n8n o Node-RED ([`examples/`](../../examples/)). Per aprire
ticket solo per alcuni provider, usa una regola di routing
([3.7](../configuration.it.md#37-instradamento-delle-notifiche)).

Gli script sono testati contro delle controfigure, e la regola di Jira segue la
documentazione di Atlassian. Nessuna delle tre ricette è stata eseguita su
un'istanza reale, quindi prova prima la tua con un progetto di test.

## ServiceNow

Una risorsa Scripted REST controlla la firma e scrive nella tabella `incident`,
con la chiave in `correlation_id`.

1. In **System Web Services → Scripted REST APIs**, nello scope *Global*, crea
   un'API e poi una risorsa con metodo `POST`.
2. Incolla
   [`servicenow-resource.js`](../../examples/ticketing/servicenow-resource.js)
   come script.
3. Nella scheda **Security** della risorsa, togli **Requires authentication**: al
   suo posto c'è la firma, e una richiesta senza una firma valida riceve `401`.
4. Crea la proprietà di sistema `isitdown.webhook.secret`, di tipo *password2*,
   con un valore lungo e casuale.
5. Cambia `close_code` nello script con uno di quelli offerti dalla tua istanza.
6. Punta IsItDown lì, con lo stesso segreto:

```bash
WEBHOOK_URL=https://<istanza>.service-now.com/api/<namespace>/<api>
WEBHOOK_SECRET=<il valore della proprietà>
```

Se ogni richiesta riceve `401`, confronta prima i due orologi: una richiesta più
vecchia di cinque minuti viene rifiutata.

## Jira Service Management

Una regola di automazione legge direttamente i campi, senza script. Automation
non può né leggere i nostri header né calcolare una firma, quindi qui l'unica
protezione è il segreto nell'URL: lascia `WEBHOOK_SECRET` non impostata.

1. Nel progetto, **Automation → Create rule**, trigger **Incoming webhook**, con
   **No issues from the webhook**.
2. Copia l'URL e il segreto, e uniscili con una barra. IsItDown tratta l'intero
   URL come una credenziale e non lo scrive mai nei log.

```bash
WEBHOOK_URL=<URL del webhook>/<segreto>
```

3. Aggiungi una condizione: `{{webhookData.change.drill}}` diverso da `true`.
4. Aggiungi un blocco **If**, `{{webhookData.change.kind}}` uguale a
   `incident_opened`, con **Create issue**:

| Campo | Valore |
|---|---|
| Summary | `{{webhookData.service.name}}: {{webhookData.change.incident.name}}` |
| Description | `{{webhookData.message}}` |
| Labels | `isitdown-{{webhookData.change.incident.id}}` |

5. Dopo, aggiungi un ramo **For JQL**, così i passi successivi agiscono su quel
   ticket:

```
labels = "isitdown-{{webhookData.change.incident.id}}" AND statusCategory != Done
```

6. Nel ramo, se il tipo è `incident_updated` o `incident_resolved`, commenta con
   `{{webhookData.message}}`; se è `incident_resolved`, porta anche l'issue nel
   tuo stato di chiusura.

Fidati dell'audit log della regola più che del registro delle consegne: Atlassian
può rispondere `200` anche quando il segreto è sbagliato.

## GitLab Issues

Il webhook avvia una pipeline, e GitLab consegna il body al job come file. Un
breve script apre, commenta e chiude l'issue. La chiave va nella descrizione
dell'issue.

1. Usa un progetto dedicato alle issue: il trigger avvia ogni job le cui regole
   lo permettono.
2. Aggiungi al repository
   [`gitlab-ci.yml`](../../examples/ticketing/gitlab-ci.yml) come
   `.gitlab-ci.yml`, e accanto
   [`gitlab-issue.mjs`](../../examples/ticketing/gitlab-issue.mjs).
3. Crea un project access token con ruolo *Reporter* e scope `api`. Salvalo come
   variabile CI/CD mascherata `ISITDOWN_GITLAB_TOKEN`.
4. In **Settings → CI/CD → Pipeline trigger tokens**, aggiungi un token e
   componi l'URL:

```bash
WEBHOOK_URL=https://gitlab.example.com/api/v4/projects/<id progetto>/ref/main/trigger/pipeline?token=<token del trigger>
```

Il job non vede mai gli header della richiesta, quindi non può controllare la
firma: la credenziale è il token del trigger. Ogni evento avvia una pipeline,
compresi quelli che lo script poi ignora.
