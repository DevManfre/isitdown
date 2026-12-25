[← README](../README.it.md)

## 10. Client da terminale

Un terzo entrypoint accanto a Light e UI, per chi tiene un pannello del
terminale aperto accanto ai propri log invece di una scheda del browser
(roadmap 17.7). Il suo comando `watch` è un **client di sola lettura** dell'API HTTP dell'edizione
UI — non una seconda dashboard e non un secondo motore — quindi tutto ciò che
mostra compare anche su `http://localhost:3000`, e niente di quello che fa può
modificare l'istanza a cui si collega. I pochi comandi che scrivono — `mute`,
`unmute`, `poll`, `annotate` ([10.11](#1011-isitdown-mute-unmute-poll-annotate)) —
sono separati, richiedono un token con lo scope giusto e chiedono conferma
prima di agire.

```bash
node dist/cli/index.js watch --url http://localhost:3000
```

oppure, dai sorgenti, compilato una volta con `npm run build:cli` (vedi
[9.1](development.it.md#91-struttura-del-repository) per dove si trova
`src/cli/` e perché non importa mai `src/ui`).

### 10.1 `isitdown watch`

```
usage: isitdown watch [--url <url>] [--token <token>] [--interval <seconds>]
```

| Opzione | Predefinito | Significato |
|---|---|---|
| `--url` | `http://localhost:3000` | L'istanza dell'edizione UI da leggere. |
| `--token` | `$API_TOKEN` | Un token API di sola lettura ([6](api.it.md#6-api-http)). Mai stampato, mai finito in un log: passalo con `--token` solo dove l'ambiente non è condiviso con qualcosa che potrebbe farlo trapelare. |
| `--interval` | `30` | Secondi tra una lettura e l'altra del polling di riserva, mentre lo stream live non è disponibile. |

La vista è un solo schermo, ridisegnato sul posto: la flotta — provider,
stato, da quando ha quello stato, e l'orario dell'ultimo campione — e, sotto,
una coda con gli ultimi cambi di stato man mano che arrivano. Non c'è
navigazione, non c'è un grafico, e non c'è un secondo schermo; è una scelta
deliberata, non uno stato provvisorio (vedi la nota di perimetro nella issue
di partenza) — la vista da tastiera è un comando a sé,
[`isitdown tui`](#1014-isitdown-tui). `Ctrl+C` per uscire.

### 10.2 `isitdown discover`

```
utilizzo: isitdown discover [percorso...] [--yaml | --json]
```

Il secondo comando (roadmap 2.3), e quello che non ha bisogno di un'istanza:
legge i file di un progetto e propone i provider del catalogo da cui il progetto
dipende. Offline — legge il catalogo incluso e nient'altro, non scarica nulla e
non scrive nulla.

| File | Cosa legge |
|---|---|
| `package.json` | nomi delle dipendenze — `@aws-sdk/*` è AWS, `openai` è OpenAI |
| `docker-compose.yml`, `compose.yaml`, `Dockerfile` | registry delle immagini — un `postgres:16` nudo è Docker Hub, `ghcr.io/…` è GitHub |
| `.env`, `.env.*` | URL e nomi host nei valori |
| `*.tf` | sorgenti e blocchi dei provider — `hashicorp/aws`, `provider "azurerm"` |
| `requirements*.txt`, `pyproject.toml`, `Pipfile` | nomi dei pacchetti — `boto3`, `anthropic` |
| `go.mod` | percorsi dei moduli |
| `hosts` | nomi host |
| altri `.yml`, `.json`, `.toml`, … | qualunque URL |

Un host corrisponde a un provider quando il suo dominio registrabile è quello
della status page — `api.sendgrid.com` e `status.sendgrid.com` sono entrambi
`sendgrid.com` — quindi quella metà cresce con il catalogo. Una piccola tabella
di indizi in `src/adapters/discover.ts` copre i provider le cui dipendenze non
condividono un dominio con la loro status page. Una cartella viene percorsa fino
a otto livelli, escludendo `node_modules`, `.git`, `vendor`, gli output di build
e i virtualenv; `localhost`, `.internal`, `.local` e gli indirizzi IP nudi non
vengono mai proposti.

Ogni provider viene stampato con ogni riga che l'ha indicato, poi gli host che
nessuna voce del catalogo riconosce — candidati da aggiungere per URL se hanno
una status page. `--yaml` stampa un blocco `services:` che il `config.yml`
dell'edizione Light accetta così com'è; `--json` il risultato completo.

### 10.3 `isitdown import`

```text
usage: isitdown import <file> [--from <tool>] [--yaml | --json]
```

Il terzo comando (roadmap 2.4), e come `discover` non ha bisogno di
un'istanza: legge l'export di un altro strumento di monitoraggio e dice che cosa
diventa qui ogni monitor, prima che venga aggiunto qualcosa. Offline — l'unica
altra cosa che legge è il catalogo incluso.

| Strumento | Il file |
|---|---|
| `uptimekuma` | il backup — Settings → Backup → Export, il JSON con una `monitorList` |
| `gatus` | il suo `config.yaml` — l'inverso dell'export Gatus ([6](api.it.md#6-api-http), `/export/gatus.yaml`) |
| `statping` | l'output di `statping export` |
| `statusgator` | l'elenco dei monitor di una board, come lo restituisce la sua API: `curl -H "Authorization: Bearer $TOKEN" https://statusgator.com/api/v3/boards/<board>/monitors` |

`--from` indica lo strumento; senza, lo dice la forma del file. Ogni monitor
finisce in uno di quattro gruppi:

- **Sonde** — i controlli HTTP, keyword, TCP e DNS diventano provider `http`,
  `tcp` e `dns`, con status atteso, testo nel corpo, cadenza e gruppo.
- **Status page riconosciute dal catalogo** — un URL il cui host è la status
  page di una voce del catalogo diventa quel provider, letto dal suo adapter
  invece che sondato come pagina web. Un service monitor di StatusGator che il
  catalogo non conosce viene elencato, da aggiungere per URL così che il
  rilevamento ne indichi l'adapter.
- **Heartbeat** — i push monitor di Uptime Kuma, gli external endpoint di Gatus
  con un intervallo di heartbeat e i check-in di Statping sono job che chiamano,
  e diventano provider `heartbeat` ([3.19](configuration.it.md#319-heartbeat--il-dead-mans-switch)).
- **Non importati** — ping, gRPC, database, un metodo diverso da `GET` o `HEAD`,
  un tipo di record DNS che la sonda non sa chiedere — ognuno con il motivo.

Ciò che non viene riportato è detto monitor per monitor invece che indovinato:
una condizione Gatus senza equivalente, un'espressione regolare sul corpo, e
header, autenticazione o corpo della richiesta — le credenziali non finiscono
mai in una configurazione. `--yaml` stampa un blocco `services:` che il
`config.yml` dell'edizione Light accetta così com'è, heartbeat esclusi con un
commento, perché l'edizione Light non ha un URL che un job possa chiamare;
`--json` il risultato completo. L'edizione UI risponde alla stessa domanda su
`POST /config/import/neighbour`.

### 10.4 Come `watch` resta live

Il client apre `GET /events` — lo stesso stream a eventi lato server che
`src/ui/routes/events.routes.ts` serve alla dashboard — e rilegge
`GET /status` a ogni frame `cycle`, non solo a quelli che nominano un
provider cambiato: un ciclo senza nulla da segnalare fa comunque avanzare la
colonna "ultimo campione", e una vista che si aggiornasse solo sui cambi
sembrerebbe ferma a ogni ciclo silenzioso, che è la maggior parte di essi. Lo
stream in sé non porta mai i dati di un provider, solo il fatto che un ciclo
è terminato; `/status` è la lettura che non può mai andarne fuori sincrono.

Se lo stream non può essere aperto, o cade dopo esserlo stato, il client
ricade sul polling di `/status` a `--interval` mentre continua a riprovare lo
stream in background — una connessione caduta diventa aggiornamenti più
lenti, mai uno schermo bloccato, e la riconnessione è silenziosa: non c'è
nulla da riavviare a mano.

### 10.5 Errori di `watch`

Un server irraggiungibile, un token rifiutato dall'istanza (`401`/`403`), o
una risposta che non è il JSON atteso da questo client compaiono tutti sulla
riga di stato della connessione del pannello — mai come uno stack trace che
rompe il layout. Un token rifiutato è l'unico caso in cui il client si ferma
invece di riprovare: nessuna attesa risolve una credenziale sbagliata.

### 10.6 Cosa `watch` deliberatamente non fa

Ogni richiesta di questo client è una `GET`. Non ha nessun percorso di codice
che scrive — nessun trigger di polling, nessun silenziamento, nessuna
modifica di configurazione — quindi un token affidato a lui ha bisogno solo
di accesso in lettura, e puntarlo su un'istanza non può mai essere scambiato
per amministrarla. Aggiungere accesso in scrittura o un'altra vista è fuori dal
perimetro di questa pagina; ognuno sarebbe una riga di roadmap a sé.
`discover` (10.2) e `import` (10.3) sono comandi separati che leggono file
locali, non l'istanza.

### 10.7 `isitdown mcp`

```
utilizzo: isitdown mcp [--url <url>] [--token <token>]
```

Il quarto comando (roadmap 7.1): la stessa istanza che legge `watch`, servita a
un assistente AI come server [Model Context Protocol](https://modelcontextprotocol.io)
su stdio — così può rispondere a "Cloudflare era degradato quando ieri alle 15
è salito il nostro tasso di errore?" con i dati che la dashboard ha già.
`--url` e `--token` significano ciò che significano per `watch` (10.1),
`$API_TOKEN` compreso. Sul server non cambia niente: ogni tool è una `GET` su
route che la dashboard usa ([6](api.it.md#6-api-http)), ogni risposta è validata
con zod come quelle di `watch`, e nessuno di essi può scrivere.

| Tool | Argomenti | Cosa risponde | Legge |
|---|---|---|---|
| `fleet_status` | `providers?` | Stato attuale, incidenti aperti, manutenzioni in corso, uptime a 90 giorni | `/status` |
| `provider_history` | `provider`, `days?` oppure `from`+`to` | Per ogni giorno lo stato peggiore e l'uptime, gli incidenti e il downtime della finestra | `/history` |
| `incidents_search` | `provider?`, `q?`, `state?`, `from?`, `to?`, `limit?` | Incidenti dal più recente, per provider, testo nel nome e giorni in cui sono iniziati | `/incidents` |
| `status_at` | `at`, `providers?` | Gli incidenti aperti in un istante, lo stato che ne deriva, e stato peggiore e uptime di quel giorno | `/incidents/timeline`, `/history` |
| `annotations_list` | `provider?`, `days?` oppure `from`+`to` | I marcatori dell'operatore — deploy e simili | `/annotations` |

`days` è `7`, `30` o `90`, e `from`/`to` sono `YYYY-MM-DD`, come li prende l'API.
`status_at` non ha un endpoint suo: l'impatto di un incidente aperto ne dà lo
stato (`minor` degradato, `major` interruzione parziale, `critical`
interruzione grave), e un giorno in cui non si è misurato niente è `unknown`, non
operativo. Arriva fino a 90 giorni indietro, la finestra più ampia della
timeline. Una chiamata fallita — argomenti sbagliati, istanza irraggiungibile,
token rifiutato — torna come errore del tool stesso, con il motivo dato
dall'API, così l'assistente può correggersi.

Il protocollo è scritto a mano (`src/cli/mcp/server.ts`, quattro metodi su
JSON-RPC delimitato da a capo) invece di usare l'SDK MCP: a un server di sola
lettura con soli tool non serve altro, e la build della CLI non guadagna
dipendenze.

**Claude Code** — dalla cartella in cui IsItDown è compilato:

```bash
claude mcp add isitdown --env API_TOKEN=$API_TOKEN -- node "$PWD/dist/cli/index.js" mcp --url http://localhost:3000
```

oppure, condiviso con un progetto nel suo `.mcp.json`, con il token espanso
dall'ambiente di ciascuno invece che scritto nel file:

```json
{
  "mcpServers": {
    "isitdown": {
      "command": "node",
      "args": ["/path/to/isitdown/dist/cli/index.js", "mcp", "--url", "http://localhost:3000"],
      "env": { "API_TOKEN": "${API_TOKEN}" }
    }
  }
}
```

**Claude Desktop** — lo stesso blocco in `claude_desktop_config.json`
(Impostazioni → Sviluppatore → Modifica configurazione), con il token stesso in
`env`, perché l'app desktop non espande le variabili: il file resta sulla tua
macchina, e il token può solo leggere. Togli `env` se l'istanza non ha `API_TOKEN`.

```json
{
  "mcpServers": {
    "isitdown": {
      "command": "node",
      "args": ["/path/to/isitdown/dist/cli/index.js", "mcp", "--url", "http://localhost:3000"],
      "env": { "API_TOKEN": "<token di sola lettura>" }
    }
  }
}
```

### 10.8 `isitdown status`

```
utilizzo: isitdown status [--url <url>] [--token <token>] [--provider <id,id>] [--json] [--exit-code]
```

Il quinto comando (roadmap 12.2): la flotta letta una volta, per uno script
invece che per una persona — "non deployare finché GitHub è giù", un hook git,
un job cron. Come `watch` e `mcp`, manda solo una `GET /status`.

- **L'output predefinito** è una riga per ogni provider non operativo
  (`GitHub (github): Major outage`), oppure un'unica riga
  `all 12 providers operational` — in inglese, come il resto della CLI.
- **`--provider github,cloudflare`** tiene solo quegli id — per l'output e per
  l'exit code. Ripetibile. Un id che l'istanza non monitora (o ha disattivato)
  è un errore, così un refuso non può passare per "tutto a posto".
- **`--json`** stampa invece questa forma, e nient'altro su stdout:

  ```json
  {
    "overall": "down",
    "serverNow": "2026-11-27T10:00:05.000Z",
    "providers": [
      { "id": "github", "name": "GitHub", "status": "major_outage", "fetchedAt": "2026-11-27T10:00:00.000Z" }
    ]
  }
  ```

  `overall` vale `operational`, `degraded` o `down`; `status` è la lettura del
  provider stesso, uno tra `operational`, `degraded`, `partial_outage`,
  `major_outage`, `unknown`. I provider disattivati sono esclusi.
- **`--exit-code`** fa dello stato della flotta l'exit code:

  | Codice | Significa |
  |---|---|
  | `0` | Tutto ciò che è stato tenuto è operativo |
  | `1` | Qualcosa è degradato, in interruzione parziale o `unknown` — niente è giù |
  | `2` | Qualcosa è in interruzione grave |
  | `3` | L'istanza non si è potuta leggere: irraggiungibile, token rifiutato, risposta inattesa |
  | `64` | Uso sbagliato: un'opzione sconosciuta, un `--url` non valido, un `--provider` che l'istanza non monitora |

  Senza `--exit-code` il comando esce con `0` qualunque sia lo stato della
  flotta, e comunque con `3` o `64` quando non ha potuto rispondere. `64` sta
  fuori da 0–3 di proposito: uno script rotto non deve sembrare "qualcosa è giù".

`--url` ripiega su `$ISITDOWN_URL`, poi `http://localhost:3000`; `--token` su
`$ISITDOWN_TOKEN`, poi `$API_TOKEN` — la variabile che leggono `watch` e `mcp`
— così uno script resta di una riga.

**GitHub Actions — saltare il deploy mentre una dipendenza è giù.** Il runner
deve raggiungere l'istanza (un runner self-hosted sulla stessa rete, o
un'istanza pubblicata dietro un reverse proxy). L'exit code `2` vuol dire giù;
con `1`, degradato, il deploy parte comunque:

```yaml
jobs:
  deploy:
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - name: Build the IsItDown CLI
        run: |
          git clone --depth 1 https://github.com/DevManfre/isitdown /tmp/isitdown
          cd /tmp/isitdown && npm ci && npm run build:cli
      - name: Are our providers up?
        id: providers
        env:
          ISITDOWN_URL: ${{ vars.ISITDOWN_URL }}
          ISITDOWN_TOKEN: ${{ secrets.ISITDOWN_TOKEN }}
        run: |
          set +e
          node /tmp/isitdown/dist/cli/index.js status --provider github,cloudflare --exit-code
          code=$?
          echo "code=$code" >> "$GITHUB_OUTPUT"
          [ "$code" -le 2 ]   # 3 o 64: è il controllo stesso a fallire, fallisce il job
      - name: Deploy
        if: steps.providers.outputs.code != '2'
        run: ./deploy.sh
```

**Un hook pre-push** che rifiuta il push finché GitHub è giù, e dice perché —
`.git/hooks/pre-push`, eseguibile:

```bash
#!/bin/sh
node /path/to/isitdown/dist/cli/index.js status --provider github --exit-code
case $? in
  2) echo "GitHub è giù: riprova più tardi, o salta il controllo con --no-verify" >&2; exit 1 ;;
  *) exit 0 ;;   # su, degradato, o istanza spenta: il push non si blocca
esac
```

### 10.9 `isitdown doctor`

```
utilizzo: isitdown doctor [--url <url>] [--token <token>]
```

La manutenzione dell'installazione, da terminale (roadmap 12.5): una riga per
controllo, `✓` superato, `✗` da sistemare — con cosa fare nella riga sotto —
e `·` per qualcosa che non si può dimostrare né in un senso né nell'altro e non
fa fallire.

```
✓ l'istanza su http://localhost:3000 risponde, versione 2.59.0
✗ è disponibile la versione 2.60.0
    → scarica la nuova immagine e ricrea il container: docker compose --profile ui pull && docker compose --profile ui up -d
✓ ultimo ciclo di polling concluso 2 min fa
✓ telegram: ultimo messaggio consegnato 3 giorni fa
· ntfy: non ha mai consegnato un messaggio
    → manda una prova da Impostazioni → Notifiche per verificare che funzioni
✓ nessun messaggio perso nelle ultime 24 ore
✓ 20.0 GiB liberi sul volume dati, database 12.0 MiB
✓ integrità del database: ok (quick_check)
✗ nessun heartbeat in uscita: nessuno si accorge se questa istanza muore
    → imposta HEARTBEAT_URL su un URL push di Healthchecks.io o Uptime Kuma
✓ ultimo backup 10 h fa
✓ checklist dell'installazione: 6/6 ok
```

| Riga | ✗ quando |
|---|---|
| Istanza | Non si riesce a leggerla: irraggiungibile, token rifiutato, una risposta dalla forma sbagliata. In quel caso non si controlla altro. |
| Versione | È uscita una release più recente. `·` quando il controllo aggiornamenti è spento o non ha ancora risposto. |
| Ciclo di polling | Nessuno si è concluso, oppure l'ultimo è più vecchio di tre intervalli — la stessa regola di `/ready`. |
| Canali | Nessuno è attivo. Ogni canale attivo ha la sua riga; uno che non ha mai consegnato un messaggio è `·`. |
| Messaggi persi | Un messaggio ha esaurito tutti i tentativi ed è andato perso nelle ultime 24 ore. |
| Disco | Meno di 256 MiB liberi sul volume dati — la stessa soglia del self-monitor. |
| Integrità | `PRAGMA quick_check` ha trovato un problema: vedi [4.8](docker.it.md#48-un-database-che-non-si-apre). |
| Heartbeat | Nessun `HEARTBEAT_URL` ([3.39](configuration.it.md#339-ping-in-uscita--il-dead-mans-switch-di-isitdown)): nessuno, da fuori, si accorge di un'istanza morta. |
| Backup | Ancora nessun backup — programmato, o scaricato dalle Impostazioni — quello programmato è fallito l'ultima volta, o il più recente ha più di 30 giorni. |
| Checklist | La checklist dell'installazione nelle Impostazioni (roadmap 5.16) ha una voce da guardare, o un provider sembra abbandonato. |

Exit code `0` se nessuna riga è `✗`, `1` se almeno una lo è, `64` per un errore
d'uso — così va bene in un job cron come in un terminale. Sola lettura, come
ogni comando qui: manda `GET /config/doctor` e `GET /config/health` e
nient'altro, quindi basta un token di sola lettura. `--url` e `--token` ricadono
sulle stesse variabili di [`status`](#108-isitdown-status).

### 10.10 `isitdown init`

```
utilizzo: isitdown init [--dir <percorso>]
```

Il [percorso base](configuration.it.md#30-il-percorso-base) della Light edition
come tre domande invece di un file YAML (roadmap 12.6). Non serve un'istanza, e
si lancia da un clone dopo `npm ci && npm run build:cli`:

1. **Provider** — scrivi parte di un nome per cercare nel catalogo incluso, poi
   scegli per numero; oppure incolla l'URL di una qualunque pagina di stato.
   Uno che il catalogo conosce viene preso da lì; ogni altro viene letto una
   volta per trovare l'adapter che lo capisce. Una riga vuota va avanti.
2. **Canale** — Telegram, ntfy, Discord, Slack, un webhook o l'email: quelli la
   cui configurazione sta nel tetto di dieci chiavi del percorso base. L'email
   chiede host, nome utente, password, mittente e destinatari, e usa la porta
   587 con STARTTLS; un'altra porta, e tutti gli altri canali, sono in
   [3.6](configuration.it.md#36-canali-di-notifica), dopo.
3. **Credenziali** — chieste una per una, con la variabile in cui finisce
   ciascuna.

Poi scrive `config.yml` — prima la riga `$schema`, così un editor lo controlla
mentre lo si scrive, e ogni credenziale come riferimento `${VAR}` — e `.env`,
con permessi `0600`, l'unico posto in cui va un segreto. Lancia su entrambi il
[`check`](configuration.it.md#39-validare-un-configyml--il-comando-check) della
Light edition e propone di mandare un messaggio di prova sul canale appena
configurato.

Non si scrive nulla finché ogni domanda non ha una risposta: Ctrl-D, o un input
che finisce, annulla e lascia la cartella com'era. Un `config.yml` o un `.env`
esistente viene sostituito solo dopo un sì. Exit code `0` quando i file sono
stati scritti e il check e la prova sono passati, `1` altrimenti.

### 10.11 `isitdown mute`, `unmute`, `poll`, `annotate`

```
usage: isitdown mute <provider> [<duration>]
       isitdown unmute <provider>
       isitdown poll [<provider>]
       isitdown annotate <label> [--provider <id>] [--at <time>]
```

Gli unici comandi che modificano l'istanza a cui puntano (roadmap 12.1) —
tenuti separati da `watch`, `status`, `doctor` e `mcp`, che per costruzione
non possono scrivere e restano così.

| Comando | Invia | Scope del token |
|---|---|---|
| `mute github 2h` | `POST /providers/github/mute` con `{ minutes: 120 }`; senza durata valgono le due ore del server. Durate: `90m`, `2h`, `1d`, `1h30m`, o minuti senza unità. | `mute` |
| `unmute github` | `DELETE /providers/github/mute` | `mute` |
| `poll` / `poll github` | `POST /poll` — tutta la flotta, o `{ provider }` per quel solo provider | `push` |
| `annotate "deploy v3" --provider github --at 2026-12-11T09:30+01:00` | `POST /annotations` — senza `--provider` vale per tutta la flotta, senza `--at` vale adesso | `annotations:write` |

Lanciato da un terminale, ognuno chiede prima conferma — `Mute github for 120
minutes on http://localhost:3000? [y/N]` — e qualsiasi risposta diversa da `y`
non cambia nulla. `--yes` (`-y`) salta la domanda; a uno script il cui stdin
non è un terminale non viene mai chiesta. `--url` e `--token` ripiegano sulle
stesse variabili di [`status`](#108-isitdown-status); il token deve avere lo
scope della tabella (i token API di [3.12](configuration.it.md#312-raggiungere-lapi-da-un-altro-host)), e uno
mancante o senza quello scope viene rifiutato con la frase che lo nomina.
Sulla macchina dell'istanza, senza `API_TOKEN` impostato, il token non serve,
come per la dashboard.

Exit code `0` a lavoro fatto, `1` se rifiutato, irraggiungibile o annullato,
`64` per un errore d'uso. Il marcatore di una pipeline di deploy, senza
nessuno davanti:

```bash
node dist/cli/index.js annotate "deploy $CI_COMMIT_SHORT_SHA" --yes
```

Un runner senza un checkout di questo repository usa invece la GitHub Action o
la ricetta GitLab CI ([API §6.8](api.it.md#68-marker-dei-deploy-dalla-ci)): la
stessa richiesta, senza niente da compilare.

### 10.12 `isitdown prompt`

```
usage: isitdown prompt [--url <url>] [--token <token>] [--format <template>]
```

Lo stato peggiore della flotta come un breve simbolo, per il prompt della
shell o la barra di stato di tmux (roadmap 12.3): **niente** quando ogni
provider è operativo, `◐ 2` quando due sono degradati, `● GitHub` quando
GitHub è giù (`● GitHub +1` quando lo è anche un altro). `--format` accetta un
modello con `{symbol}`, `{count}` e `{name}`, ad esempio `--format '[{symbol}
{name}]'`.

Non aspetta mai la rete. Risponde da una cache,
`$XDG_CACHE_HOME/isitdown/prompt.json` (`~/.cache/isitdown/` di default), e
quando ha più di un minuto lancia in background un `isitdown prompt --refresh`
staccato e risponde con quello che la cache dice adesso — il prompt è indietro
di un aggiornamento, mai in ritardo. Un'istanza irraggiungibile non stampa
nulla ed esce con `0`: un prompt non è il posto per un errore. Il lavoro del
comando in sé dura circa 20 ms; l'avvio di Node ne aggiunge una sessantina
prima, quindi su una macchina lenta conviene lo `status-interval` di tmux o il
`command_timeout` di Starship piuttosto che un prompt a ogni tasto.

**Starship** — `~/.config/starship.toml`:

```toml
[custom.isitdown]
command = "isitdown prompt"
when = true
format = "[$output]($style) "
style = "bold yellow"
```

**oh-my-zsh** — `~/.zshrc`:

```zsh
setopt PROMPT_SUBST
RPROMPT='$(isitdown prompt)'
```

**tmux** — `~/.tmux.conf`:

```tmux
set -g status-right '#(isitdown prompt) %H:%M'
set -g status-interval 15
```

`isitdown` sta per il modo in cui qui si lancia la CLI — `node
/path/to/isitdown/dist/cli/index.js`, o un alias. `ISITDOWN_URL` e
`ISITDOWN_TOKEN` nell'ambiente della shell la puntano all'istanza.

### 10.13 `isitdown history` e `isitdown report`

Il [registro delle transizioni](configuration.it.md#cosa-è-cambiato-e-quando--il-registro-delle-transizioni)
della Light edition, letto dove si trova (roadmap 11.3). A differenza di tutti i
comandi qui sopra, questi due non parlano con nessuna istanza: leggono
`transitions.jsonl` e i file mensili accanto, quindi funzionano su una copia del
volume dati, su un container fermo o dentro uno in esecuzione.

```bash
isitdown history --since 30d --provider github
# 2026-10-03 14:00 UTC  github  Operativo → Interruzione grave — Git operations degraded
# 2026-10-03 20:00 UTC  github  Interruzione grave → Operativo

isitdown report --month 2026-10 > ottobre.md
```

`history` stampa ogni cambio registrato, dal più vecchio, una riga ciascuno — o
i record stessi con `--json`. `--since` accetta una durata (`30d`, `12h`,
`90m`) o una data (`2026-10-01`), e `--provider` un elenco di id separati da
virgola.

`report` scrive in Markdown il report di uptime di un mese: uptime della
flotta, una riga per provider con il suo uptime, il tempo non operativo e il
numero di cambi, e gli incidenti visti aperti nel mese. L'uptime è calcolato
solo dalle transizioni — uno stato vale fino al cambio registrato successivo, e
il tempo prima della prima lettura di un provider non conta come osservato — e,
come nella UI edition, è la quota di quel tempo passata `operational`. Senza
`--month` riporta il mese in corso fin qui, e lo dice. Il report è in inglese,
come quello mensile della UI edition: è un documento da incollare altrove.

Entrambi leggono `--file`, che per impostazione predefinita è
`transitions.jsonl` accanto a `$DATA_PATH` (la variabile che legge la Light
edition stessa, quindi con `docker exec` non serve nessun flag) e altrimenti
`data/transitions.jsonl` sotto la cartella corrente. Una riga troncata da un
arresto brusco viene saltata e contata su stderr, mai nell'output.

### 10.14 `isitdown tui`

`watch` con una tastiera (roadmap 12.4): la stessa istanza, sfogliata invece
che guardata.

```
utilizzo: isitdown tui [--url <url>] [--token <token>] [--refresh <secondi>]
```

| Opzione | Predefinito | Significato |
|---|---|---|
| `--url` | `$ISITDOWN_URL`, poi `http://localhost:3000` | L'istanza dell'edizione UI da leggere. |
| `--token` | `$ISITDOWN_TOKEN`, poi `$API_TOKEN` | Un token API ([6](api.it.md#6-api-http)). Senza token la TUI legge soltanto, e i tasti di scrittura non vengono offerti. |
| `--refresh` | `30` | Secondi tra una lettura e l'altra dell'elenco dei provider. |

Due schermi. L'**elenco** mostra ogni provider con il suo stato a parole,
l'uptime a 90 giorni e se è silenziato; `/` lo filtra per nome o id mentre
scrivi, e scorre sotto il cursore per quanto lunga sia la flotta. **Invio**
apre un provider: i componenti, gli incidenti aperti, gli ultimi 90 giorni come
un glifo Unicode al giorno — `█` operativo, `▆` degradato, `▄` interruzione
parziale, `▂` interruzione grave, `·` nessun dato, così il grafico si legge
anche senza colore — con il numero di incidenti e il disservizio della
finestra, e gli incidenti più recenti.

| Tasto | Fa |
|---|---|
| `↑` `↓` o `j` `k`, `PagSu` `PagGiù` | sposta |
| `Invio` o `→` | apre il provider |
| `Esc`, `←` o `Backspace` | torna all'elenco; nel filtro, lo azzera |
| `/` | filtra l'elenco |
| `r` | rilegge subito |
| `m` / `u` / `p` | silenzia (per la durata predefinita dell'istanza), riattiva, poll — solo con un token, e dopo un y/N |
| `q` o `Ctrl+C` | esce |

I tasti di scrittura sono i comandi di scrittura di
[10.11](#1011-isitdown-mute-unmute-poll-annotate) dietro un tasto: stesse
route, stessi scope, stesso y/N, e un rifiuto dice quale scope manca al token.
Lo schermo sta in qualunque terminale da 80×24 in giù e si ridisegna quando lo
si ridimensiona. E un terminale serve: in una pipe o da uno script si ferma e
indica `isitdown status --json`. Non aggiunge nessuna dipendenza — sequenze di
escape scritte a mano, come `watch`.
