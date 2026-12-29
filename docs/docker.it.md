[← README](../README.it.md)

## 4. Docker

### 4.1 Immagini e target di build

Un solo `Dockerfile`, quattro stage principali (più alcuni piccoli stage di appoggio che preparano solo file). `builder` compila tutto una volta sola;
`light` e `ui` sono le due immagini di runtime distribuite; `dev` esiste solo per
lo [sviluppo live](development.it.md#93-sviluppo-live) e non viene mai costruito da
`docker compose --profile ui up`.

```
builder  node:26-alpine   npm ci (con le devDependencies), tsc, vite build, copia in dist gli asset non-TS
light    distroless        dipendenze prod + dist/{core,adapters,notifiers,light,outpost} + ping
                      nodejs26-debian13 (niente shell, niente npm) · gira come uid 1000
                          VOLUME /app/config /app/data · nessun EXPOSE · nessun server
dev      FROM builder     mantiene le devDependencies · vite build --watch + node --watch · taggato solo isitdown:dev
ui       FROM light       + dist/ui (dashboard e cataloghi) · EXPOSE 3000
```

`builder` adesso copia anche `tsconfig.web.json`, `vite.config.ts` e
`components.json` insieme ai tsconfig del server, e `npm run build` esegue `tsc`,
poi Vite, poi la copia degli asset — un unico layer `RUN` condiviso da entrambi gli
stage di runtime sotto di esso. `light` e `ui` sono per il resto invariati: lo
stage `ui` continua a partire `FROM light`, quindi l'immagine UI è l'immagine
Light più un unico layer sottile — immagine base, dipendenze di produzione e tutto
il core sono condivisi su disco e in un registry.

`dev`, il terzo stage, è `FROM builder` invece che `FROM light`: lo sviluppo live
ha bisogno delle devDependencies (Vite, React, gli strumenti di test) che
`npm ci --omit=dev` di `light` scarta deliberatamente, quindi non può girare da
nessuna delle due immagini distribuite. È taggato `isitdown:dev`, mai
`isitdown:ui`, e solo `docker-compose.dev.yml` lo costruisce; un `docker build .`
senza target o `docker compose --profile ui up` non lo toccano mai.

```bash
docker build --target light -t isitdown:light .
docker build --target ui    -t isitdown:ui    .
```

Misurato: 12 dei 14 layer dell'immagine UI sono identici byte per byte a quelli
dell'immagine Light.

**Perché distroless (roadmap 9.5).** Le due immagini di runtime partono da
`gcr.io/distroless/nodejs26-debian13`, fissata per digest: Node e ciò a cui è
collegato, e nient'altro — niente shell, niente package manager, niente `npm`.
Un processo compromesso non trova nulla da eseguire, e l'immagine è più piccola
(misurato sullo stesso albero, non compresso: Light 360 MB → 299 MB, UI 379 MB →
308 MB). Tutto ciò che richiede una shell avviene in stage usa-e-getta
(`prod-deps`, `tools`, `claude-code`) e arriva come semplici file. Tre
conseguenze:

- **L'healthcheck è `node`**, in forma exec, come già era: gli script di sonda
  (`dist/light/healthcheck.js`, `dist/ui/healthcheck.js`) non servono né `curl`
  né `sh`. L'entrypoint della base è azzerato e `node` messo nel `PATH`, quindi
  un `command: ["node", "dist/outpost/index.js"]` o una sonda Kubernetes scritti
  per l'immagine precedente continuano a funzionare.
- **`ping` è copiato dentro** (iputils-ping e le sue tre librerie), quindi
  l'adapter `icmp` funziona ancora. Un `docker exec` nel container non dà una
  shell; per il debug usa `gcr.io/distroless/nodejs26-debian13:debug` (ha
  busybox).
- **Il provider Local CLI** (`WITH_CLAUDE_CODE=true`) si costruisce ancora:
  Claude Code è un eseguibile nativo, installato in uno stage a parte e copiato
  in `/opt/claude-code`, senza `npm` nell'immagine finale.

L'utente resta uid 1000 (`USER 1000:1000`), non il `nonroot` della base (65532),
così un volume dati creato da un'immagine precedente continua a funzionare senza
`chown`.

Tagga le release per edizione invece di usare un `latest` nudo, che non direbbe di
quale edizione si tratta. `.github/workflows/release.yml` pubblica quattro tag
per release su GHCR, ognuno un manifest multi-arch che copre `linux/amd64` e
`linux/arm64`:

```
ghcr.io/devmanfre/isitdown:light-v1.0.0   ghcr.io/devmanfre/isitdown:light-latest
ghcr.io/devmanfre/isitdown:ui-v1.0.0      ghcr.io/devmanfre/isitdown:ui-latest
```

Ogni immagine pubblicata porta un SBOM e la provenance SLSA, ed è firmata in
modalità keyless con `cosign`, così chi l'ha costruita è verificabile e non solo
dichiarato:

```bash
cosign verify ghcr.io/devmanfre/isitdown:ui-latest \
  --certificate-identity-regexp '^https://github.com/DevManfre/isitdown/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Vedi [9.6](development.it.md#96-rilasci) per come si taglia una release.

#### Cosa è ufficiale e cosa è community

Deciso nella roadmap 16.4, perché una release prometta solo ciò che può mantenere:

| | Cosa | Cosa promette una release |
|---|---|---|
| **Ufficiale** | Le immagini `light` e `ui`, `docker-compose.yml`, il chart Helm (`deploy/helm/`) | Funziona con quella release; se si rompe è un bug che blocca la successiva. |
| **Community** | I manifest Kubernetes semplici (`deploy/k8s/`), Unraid e Home Assistant ([4.6](#46-unraid-e-home-assistant)), i template per homelab ([4.15](#415-piattaforme-homelab-casaos-umbrel-truenas-synology-portainer-coolify-dokploy-caprover)), la unit systemd ([4.14](#414-senza-container-un-servizio-systemd-blindato)), i pacchetti `.deb` e `.rpm` ([4.16](#416-pacchetti-nativi-deb-e-rpm)), i client Raycast, Alfred, tray di Windows e Glance (`integrations/`) | Nulla. Resta nel repository e le correzioni sono benvenute, ma può restare indietro rispetto a una release. |
| **In uscita** | Il binario Light in un solo file ([4.5](#45-nessuno-dei-due-ledizione-light-in-un-solo-file)) | Deprecato, sparisce nella 3.0 ([Deprecazioni](deprecations.it.md)). |

### 4.2 Profili compose

```bash
docker compose --profile light up -d           # monta ./config.yml (ro) + un volume dati
docker compose --profile ui    up -d           # solo volume dati, pubblica la :3000
docker compose --profile light --profile ui up -d      # entrambe
docker compose --profile light --profile ui down       # ferma; i volumi sopravvivono
```

Entrambi i servizi dichiarano un `image:` pubblicato e `pull_policy: missing`,
così un `up` semplice fa il pull da GHCR e il file funziona senza nessun
sorgente attorno. Aggiungere `--build` costruisce lo stesso target da questo
`Dockerfile`.

Un terzo file, `docker-compose.dev.yml`, si sovrappone al profilo `ui` ed esegue
l'edizione direttamente dal sorgente, ricostruendo in background il bundle della
dashboard a ogni modifica invece di richiedere un'immagine nuova — vedi
[9.3](development.it.md#93-sviluppo-live).

### 4.3 Volumi, healthcheck, utenti

| | Light | UI |
|---|---|---|
| Mount | `./config.yml:/app/config/config.yml:ro`, volume su `/app/data` | volume su `/app/data` |
| Porte | nessuna (`LIGHT_HTTP_PORT` opzionale, vedi sotto) | `127.0.0.1:3000:3000` |
| Healthcheck | età di `state.json` — ogni ciclo lo riscrive, tre intervalli senza scritture è unhealthy; `GET /ready` quando `LIGHT_HTTP_PORT` è impostata | `GET /ready` |
| Start period | 40s | 60s |
| Utente | uid 1000, non privilegiato | uid 1000, non privilegiato |
| Filesystem root | in sola lettura; scrivibili: il volume dati, `/tmp` (tmpfs) | uguale |

Il servizio `ui` pubblica `:3000` solo sul loopback dell'host: la dashboard non ha
login se non sono impostati `DASHBOARD_PASSPHRASE` o `API_TOKEN`, quindi per impostazione predefinita solo questa
macchina può raggiungerla. Per aprirla alla LAN, cambia il lato sinistro della
mappatura in `docker-compose.yml` in `0.0.0.0:3000` **e** imposta `DASHBOARD_PASSPHRASE` per le persone o `API_TOKEN` per gli script (vedi
[`BIND_HOST` e `API_TOKEN`](configuration.it.md#312-raggiungere-lapi-da-un-altro-host)).
Dentro il container il server ascolta su `0.0.0.0` (`BIND_HOST`), perché la porta
pubblicata arriva sull'interfaccia del container stesso.

L'edizione Light, per impostazione predefinita, non ha un server da interrogare:
per questo il suo segnale di liveness è la freschezza del file di stato e non una
risposta HTTP. Imposta `LIGHT_HTTP_PORT` (roadmap 11.1, vedi
[3.1](configuration.it.md#salute-metriche-e-un-badge--light_http_port)) e serve
`/health`, `/ready`, `/metrics` e il badge; lo stesso script di healthcheck
interroga allora `/ready`, quindi nel file compose non cambia niente. Le righe
commentate sotto `isitdown-light` in `docker-compose.yml` la attivano.

La sonda dell'edizione UI è la **readiness**, non la liveness. `GET /health`
risponde finché il processo è in piedi, che è tutto ciò che una sonda di liveness
può significare — un restart non è la risposta all'outage di qualcun altro — e
lasciava senza alcun segnale l'unico guasto che un operatore vuole davvero
vedere: un'istanza il cui ciclo di polling falliva da un giorno intero risultava
comunque healthy. `GET /ready` è quella lettura, con la stessa tolleranza di tre
intervalli del file di stato dell'edizione Light, ed è ciò che interroga il
container. Restano entrambe, così un orchestratore che vuole le due sonde
separate può averle (`livenessProbe` su `/health`, `readinessProbe` su
`/ready`). La readiness passa appena il server risponde: il backfill della
storia e il primo ciclo vengono dopo, e `lastCycleAt` su entrambe le route dice
se il primo ciclo è già avvenuto (roadmap 8.10). Lo start period copre
l'apertura, la migrazione e il controllo del database, che su uno grande dopo
un aggiornamento è ciò che richiede tempo.

**Root in sola lettura, nessuna capability (roadmap 9.5).** I servizi di
`docker-compose.yml` girano con:

```yaml
read_only: true
tmpfs:
  - /tmp
cap_drop:
  - ALL
security_opt:
  - no-new-privileges:true
```

L'app scrive in due soli posti: il volume dati (`/app/data`: il database SQLite,
`secrets.env`, il file di stato, il file di log se `LOG_FILE` punta lì) e `/tmp`
(un backup o un ripristino vi prepara i suoi file, e `claude -p` vi gira). Un
`LOG_FILE` o un `PLUGINS_DIR` fuori da questi vuole un volume proprio. Non serve
nessuna capability: la sonda `icmp` fa ping con un socket ICMP non privilegiato,
che un container consente di default (`net.ipv4.ping_group_range`). Se il kernel
dell'host non lo consente (un runtime rootless, un nodo blindato), la sonda
riporta "no ping" invece di fallire in silenzio: allarga l'intervallo su quel
servizio con `sysctls: { net.ipv4.ping_group_range: "0 2147483647" }`, che resta
senza alcuna capability. Il chart Helm imposta `readOnlyRootFilesystem: true`
con un `emptyDir` su `/tmp`; `deploy/k8s/` fa lo stesso. La CI avvia l'immagine
UI così e aspetta `healthy` (job `image-smoke`).

Entrambi i container si fermano in modo pulito su `SIGTERM`: lo scheduler si arresta,
il ciclo in corso viene atteso, lo store viene chiuso, exit 0.

---

### 4.4 Kubernetes

Entrambe le edizioni arrivano come manifest e come chart Helm, sotto `deploy/`. Il
chart è ufficiale, i manifest semplici sono [community](#cosa-è-ufficiale-e-cosa-è-community):

```bash
# Manifest semplici, senza Helm
kubectl apply -f deploy/k8s/ui.yaml
kubectl port-forward svc/isitdown-ui 3000:3000

# Oppure il chart, per una delle due edizioni
helm install isitdown deploy/helm/isitdown --set edition=ui
helm install isitdown-light deploy/helm/isitdown --set edition=light
```

Un chart solo e non due, perché le due edizioni sono un unico codebase e
differiscono esattamente in tre punti che a un chart interessano: l'edizione UI
serve HTTP e quindi ha un Service e delle probe HTTP, l'edizione Light legge un
`config.yml` e quindi ha una ConfigMap, e ognuna ha il suo tag immagine.
`edition` sceglie quale, e un valore che non esiste fa fallire il render invece
di produrre mezza release.

Tre proprietà sono volute e non default:

- **Una sola replica, e `Recreate` invece di `RollingUpdate`.** Entrambe le
  edizioni possiedono un file nel volume dati — il database SQLite dell'edizione
  UI, il file di stato di quella Light — quindi una seconda replica è un secondo
  poller che scrive lo stesso file, e un rolling update resterebbe fermo ad
  aspettare un volume `ReadWriteOnce` che il pod uscente tiene ancora.
- **`livenessProbe` su `/health`, `readinessProbe` su `/ready`** (§4.3). Un
  provider irraggiungibile non deve mai far riavviare il pod, e un pod i cui
  cicli stanno fallendo non deve ricevere traffico. L'edizione Light, per
  impostazione predefinita, non espone HTTP, quindi la sua liveness probe esegue
  lo stesso script dell'`HEALTHCHECK` dell'immagine — a meno che non sia
  impostato `lightHttpPort` (roadmap 11.1): allora riceve le stesse due sonde
  HTTP e un Service, ciò che serve a uno scrape di Prometheus.
- **Il claim sopravvive alla release.** Il PVC porta
  `helm.sh/resource-policy: keep`: la cronologia, gli incidenti e le credenziali
  salvate dalla dashboard non sono roba che un `helm uninstall` debba portarsi
  via.

Le credenziali stanno in un Secret e arrivano al container come variabili
d'ambiente, esattamente come sotto Docker — `secrets:` in `values.yaml` per
partire in fretta, `existingSecret:` per un cluster dove i values finiscono in un
repository. Il `config.yml` dell'edizione Light è `config:` in `values.yaml`,
reso in una ConfigMap e montato in sola lettura; i riferimenti `${VAR}` al suo
interno si risolvono contro quello stesso Secret. Una modifica fa ruotare il pod,
perché una ConfigMap montata che cambia su disco non riavvia nulla da sola.

Per tenere le credenziali del tutto fuori dall'ambiente del pod, `secretFiles:`
monta un Secret esistente in sola lettura su `/run/secrets/isitdown` e consegna
ogni chiave come `NAME_FILE` ([configurazione §3.4](configuration.it.md#34-come-vengono-gestiti-i-segreti),
roadmap 9.4):

```yaml
secretFiles:
  secretName: isitdown-credentials
  keys:
    TELEGRAM_BOT_TOKEN: telegram-bot-token   # → TELEGRAM_BOT_TOKEN_FILE
```

Un'edizione UI senza nessuno che passi dal wizard di primo avvio può partire con
provider e canali già pronti (roadmap 10.16): `seed: true` monta il corpo
`config:` del chart su `/app/config/seed.yml` e imposta `SEED_CONFIG`. Viene letto
in un database vuoto solo al primo avvio; dopo, comanda la dashboard
([configurazione §3.2](configuration.it.md#pre-seminare-un-database-nuovo--seed_config-e-seed_providers)).

```yaml
edition: ui
seed: true
config: |
  services:
    - { id: github, name: GitHub, adapter: statuspage, baseUrl: https://www.githubstatus.com }
  notifications:
    telegram: { enabled: true, botToken: "${TELEGRAM_BOT_TOKEN}", chatId: "${TELEGRAM_CHAT_ID}" }
```

Per i soli provider del catalogo non serve un file: `env: { SEED_PROVIDERS: "github,cloudflare" }`.

### 4.5 Nessuno dei due: l'edizione Light in un solo file

> **Deprecata dalla 2.46, non più pubblicata dalla 3.0** ([Deprecazioni](deprecations.it.md)):
> usa l'immagine container della Light — o, senza container, il servizio
> systemd del [4.14](#414-senza-container-un-servizio-systemd-blindato). Fino ad
> allora il binario scrive un avviso nel log a ogni avvio.

Chi non vuole né Docker né un'installazione di Node può eseguire l'edizione
Light come un unico eseguibile — roadmap 6.7. Ogni release lo allega accanto
alle immagini, con un checksum:

```bash
gh release download vX.Y.Z --pattern 'isitdown-light-*-linux-x64*'
sha256sum -c isitdown-light-vX.Y.Z-linux-x64.sha256
chmod +x isitdown-light-vX.Y.Z-linux-x64
CONFIG_PATH=./config.yml DATA_PATH=./state.json ./isitdown-light-vX.Y.Z-linux-x64
```

È la stessa edizione, con lo stesso `config.yml` e le stesse variabili
d'ambiente — qui i due percorsi non hanno un default `/app` su cui ricadere,
quindi conviene impostarli entrambi. Per costruirne uno in locale basta
`npm run build:sea`, che scrive `dist/sea/isitdown-light`.

Solo Light, deliberatamente: l'edizione UI serve una dashboard compilata da
`dist/ui/public`, cioè migliaia di file che un binario dovrebbe portarsi dietro
e di cui un operatore dovrebbe essere informato. Il file pesa circa 120MB, quasi
tutti Node stesso — è la forma di un single executable di Node, non un segnale
che qualcosa sia andato storto — ed è costruito con la versione di Node in
`.nvmrc`. Per ora Linux x64; macOS e Windows richiedono un runner ciascuno, da
aggiungere quando qualcuno lo chiede e non prima.

I cataloghi delle notifiche viaggiano dentro il binario come asset SEA, quindi
non serve nient'altro accanto: il file di configurazione e un posto dove tenere
lo stato.

### 4.6 Unraid e Home Assistant

> Packaging community: vedi [cosa è ufficiale](#cosa-è-ufficiale-e-cosa-è-community).

Distribuzione più che funzionalità (roadmap 6.6): entrambe raggiungono un
pubblico che fa girare esattamente questo tipo di container, e nessuna delle due
cambia una riga dell'applicazione.

**Unraid.** `deploy/unraid/isitdown-ui.xml` e `deploy/unraid/isitdown-light.xml`
sono template Community Applications per le due immagini pubblicate. Aggiungi il
template sotto **Docker → Add Container → Template repositories**, oppure punta
l'URL al file raw. Ciascuno porta con sé la porta, i percorsi e una variabile
mascherata per ogni credenziale di canale, così il form pone le stesse domande a
cui risponde il compose — una porta e un volume dati per l'edizione UI, un
`config.yml` in sola lettura e un volume dati per quella Light.

**Home Assistant.** `deploy/homeassistant/isitdown/` è un add-on per l'edizione
UI. Il Supervisor scopre un repository di add-on dalla radice di un repository
Git e questo è una cartella dentro un progetto, quindi si installa come add-on
locale: copia la cartella nella share `addons`, poi **Impostazioni → Add-on →
Add-on store → ⋮ → Controlla aggiornamenti**. Sovrappone un solo file a
`ghcr.io/devmanfre/isitdown:ui-latest` invece di ricostruire qualcosa, quindi
installarlo costa un `docker pull`.

Due decisioni da conoscere prima di installarlo:

- **Pubblica una porta invece di usare l'ingress.** L'ingress serve un add-on
  sotto un prefisso di percorso generato, e la dashboard è costruita contro uno
  assoluto — il suo bundle e le sue chiamate API partono entrambi da `/`. Un
  pannello si aprirebbe su una pagina bianca, che è peggio di un link.
- **Solo le credenziali sono opzioni dell'add-on.** Tutto il resto si imposta
  nella dashboard, perché l'edizione UI tiene l'intera configurazione in SQLite.
  I nomi delle opzioni sono i nomi delle variabili che i canali chiedono, così la
  riga "env mancante" della dashboard e la pagina di configurazione dell'add-on
  dicono la stessa parola. Il database vive in `/data`, il volume persistente
  dell'add-on, che è ciò che un backup di Home Assistant si porta dietro.

L'edizione Light non ha un add-on. Non ci sarebbe una pagina da aprire in Home
Assistant, il che rende un container semplice il modo migliore di eseguirla.

### 4.7 Outpost — un secondo punto di vista per le sonde

Una sonda che fallisce dice "non raggiungibile *dalla rete di questo
container*", che non è lo stesso di "down": un router di casa che perde una
rotta sembra identico al servizio che sparisce. Un **outpost** (roadmap 1.7) è
un secondo punto di osservazione: un container senza stato su un'altra rete —
una piccola VPS, una seconda sede — che esegue una sonda quando glielo si chiede
e risponde con ciò che ha visto. Il poller interroga ogni outpost insieme alla
propria lettura e tiene ciò su cui concorda la maggioranza
([come funziona §7.10](how-it-works.it.md#710-outpost-e-consenso)).

È l'immagine Light con un comando suo, quindi non c'è una terza immagine da
scaricare:

```bash
# On the VPS: the outpost listens on :8080 and refuses to start without a token
echo "OUTPOST_TOKEN=$(openssl rand -hex 32)" > .env
docker compose --profile outpost up -d

# On the main instance (either edition), the same token and every outpost's URL
OUTPOSTS=https://vps-1.example.com:8080,https://vps-2.example.com:8080
OUTPOST_TOKEN=<the token above>
```

- **È l'istanza principale a chiedere; l'outpost non chiama mai casa.**
  L'istanza principale di solito sta dietro NAT e l'edizione Light non ha alcun
  server, quindi è l'outpost a restare in ascolto. Non tiene nemmeno
  configurazione: ogni richiesta porta con sé l'intera sonda, così un outpost
  può servire più installazioni e un restart non perde nulla.
- **Solo sonde.** Vengono inviati gli adapter di sonda (`http`, `tcp`, `dns`, …); una pagina di stato si
  legge uguale da qualunque posto, quindi non lo è mai. L'outpost rifiuta ogni
  altro adapter, e questo gli impedisce anche di diventare un fetcher generico
  per chiunque abbia il token.
- **Mettici davanti il TLS.** Il token viaggia in un header `Authorization` e le
  opzioni della sonda nel body, quindi un outpost raggiungibile da internet va
  dietro un reverse proxy che termina HTTPS, o su una rete privata (WireGuard,
  Tailscale).
- **Opt-in, e mai d'intralcio.** Con `OUTPOSTS` non impostata non cambia nulla.
  Un outpost spento, lento o configurato male si astiene — registrato come
  `outpost did not answer` e nominato nella nota diagnostica del provider — e
  non conta mai come voto "down".

### 4.8 Un database che non si apre

Lo stato dell'edizione UI è un unico file SQLite, `/app/data/isitdown.db`, e
un'interruzione di corrente a metà scrittura è il guasto più normale di un
homelab. Il database è aperto in modalità WAL con `synchronous = FULL`, quindi un
ciclo che ha fatto commit sopravvive all'interruzione; può ancora succedere che
il disco strappi una pagina. Ogni avvio esegue `PRAGMA quick_check` prima di
scrivere qualsiasi cosa, e un file che non lo supera ferma l'avvio: il container
esce con codice 1 e stampa su stderr cosa ha trovato SQLite, il percorso e i tre
passi qui sotto — mai uno stack trace, e il file danneggiato resta esattamente
com'era.

Per ripartire con Docker Compose, usando il backup più recente scaricato dalla
dashboard (Impostazioni → Dati → Backup del database → Scarica il database, un
file chiamato `isitdown-<data>.db`, qui nella directory corrente):

```bash
docker compose --profile ui stop ui
# Metti da parte il file danneggiato e i suoi -wal/-shm, poi il backup al suo posto.
# Il -wal deve andarsene con lui: lasciato lì, verrebbe riapplicato al backup.
docker compose --profile ui run --rm --no-deps -v "$PWD:/restore:ro" --entrypoint sh ui -c '
  cd /app/data && mkdir -p damaged && mv isitdown.db* damaged/ &&
  cp /restore/isitdown-2026-11-14.db isitdown.db'
docker compose --profile ui start ui
```

Un backup più vecchio viene portato allo schema attuale all'avvio, come fa un
ripristino dalla dashboard. Due cose che un backup non copre:

- **Le righe scritte dopo.** `sqlite3 damaged/isitdown.db .recover > recovered.sql`,
  eseguito su una copia del file danneggiato, recupera ciò che SQLite riesce
  ancora a leggere; vale un'occhiata prima di buttare il file.
- **`secrets.env`.** Le credenziali dei canali stanno accanto al database, non
  dentro ([3.4](configuration.it.md#34-come-vengono-gestiti-i-segreti)), quindi nulla di quanto sopra le tocca.

Senza alcun backup, ripartire col file danneggiato messo da parte inizia un
database vuoto: i provider si aggiungono di nuovo dalla dashboard o importando un
`config.yml`.

### 4.9 Inviluppo di risorse — quanto costa un parco provider

"Gira sul mio Raspberry Pi?" — misurato, non stimato. `npm run
measure:envelope` ([9.4](development.it.md#94-test-e-controlli)) avvia entrambe le
edizioni, compilate, contro un finto Statuspage locale con tre dimensioni di
parco provider, e stampa questa tabella:

Measured on 2026-12-06, IsItDown v2.57.2, Node 26.13.1, 13th Gen Intel(R) Core(TM) i7-1355U (6 threads), 10 GB RAM.
Providers served by a local fake Statuspage (all operational), 2,000+ samples per size;
growth extrapolated at the default 3-minute interval.

| Edition | Providers | Startup to ready | Startup to settled | Memory (RSS) | CPU per cycle | Cycle duration | Database after startup | Database per provider per month |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| Light | 10 | 230 ms | 230 ms | 206 MB | 6 ms | 2 ms | — | — (state file) |
| UI | 10 | 457 ms | 17.3 s | 296 MB | 20 ms | 34 ms | 38.5 MB | 2.2 MB |
| Light | 100 | 305 ms | 305 ms | 276 MB | 27 ms | 10 ms | — | — (state file) |
| UI | 100 | 614 ms | 18.3 s | 264 MB | 116 ms | 396 ms | 392.1 MB | 1.6 MB |
| Light | 500 | 615 ms | 615 ms | 366 MB | 118 ms | 43 ms | — | — (state file) |
| UI | 500 | 668 ms | 74.7 s | 284 MB | 453 ms | 1.7 s | 2007.7 MB | 1.6 MB |

Il blocco è l'output dello script, lasciato in inglese perché si rigenera così
com'è. Come leggerlo:

- **Memoria**: è la memoria residente dopo almeno cento cicli, quando ha
  smesso di salire. Gran parte è ciò che V8 e l'allocatore tengono in riserva:
  l'heap JavaScript vero e proprio resta intorno ai 20 MB a 10 provider.
  Conviene prevedere circa 300 MB per edizione. Entrambe le edizioni stanno su
  una scheda da 1 GB.
- **CPU per ciclo**: è il lavoro di IsItDown contro un provider su loopback. Un
  parco reale aggiunge i round trip di rete alla *durata* del ciclo, non alla
  sua CPU. Anche il valore peggiore, 453 ms ogni 3 minuti, sta sotto l'1% di
  un core. Entrambe le edizioni crescono di pari passo con il parco:
  l'edizione Light scrive il file di stato JSON una volta per ciclo, non a ogni
  modifica.
- **Avvio**: sono due valori. *Ready* è quando passa l'healthcheck del
  container: per l'edizione UI appena il server risponde, sotto il secondo a
  qualunque dimensione del parco. *Settled* è quando il primo ciclo è finito e,
  per l'edizione UI, il backfill della storia è concluso: per un provider mai
  visto ricostruisce 90 giorni di campioni dal suo elenco di incidenti, insieme
  al primo ciclo invece che prima. Il primo ciclo aspetta lo sfasamento per
  provider (fino a 18 secondi con l'intervallo di 3 minuti), che è quasi tutto
  il tempo dei 17 secondi a 10 provider; a 500 il resto è il backfill. Un
  riavvio con la storia già presente si assesta dopo un ciclo. L'edizione Light
  non tiene storia, quindi è l'una e l'altra cosa dopo un ciclo.
- **Database**: la ricostruzione è il motivo per cui un nuovo parco parte da
  circa 4 MB per provider. Da lì cresce di 1,5 MB per provider al mese e si
  stabilizza alla retention (120 giorni di default): circa 6 MB per provider,
  quindi ~60 MB per 10 provider, ~600 MB per 100 e ~3 GB per 500. Abbassare la
  retention nelle Impostazioni riduce il totale in proporzione. Le letture
  complete del replay sono un costo fisso in più, al massimo 100 per provider.
  L'edizione Light scrive un piccolo file di stato JSON.

### 4.10 Proxy e reti senza Internet

**Dietro un proxy.** Imposta le solite variabili sul container. Da quel
momento ogni richiesta HTTP di IsItDown passa dal proxy: pagine di stato,
canali di notifica, controllo aggiornamenti, catalogo, heartbeat
([3.39](configuration.it.md#339-ping-in-uscita--il-dead-mans-switch-di-isitdown)).
Gli host in `NO_PROXY` vengono raggiunti direttamente. Funzionano sia le
maiuscole sia le minuscole, e le credenziali possono stare nell'URL
(`http://utente:password@proxy:3128`). All'avvio il log dice una volta quale
proxy è in uso, senza la credenziale.

```yaml
services:
  isitdown:
    environment:
      HTTPS_PROXY: http://proxy.corp:3128
      HTTP_PROXY: http://proxy.corp:3128
      NO_PROXY: localhost,127.0.0.1,.lan,10.0.0.0/8
```

Da sapere:

- **Metti la tua LAN in `NO_PROXY`.** Senza, anche una richiesta a `nas.lan`
  o a un outpost sulla LAN va al proxy, come farebbe `curl`.
- **I controlli TCP, ping, DNS e IMAP non usano il proxy**: un proxy porta
  solo HTTP. Si collegano direttamente dal container.
- **La policy di uscita ([3.38](configuration.it.md#338-la-policy-di-uscita--cosa-può-raggiungere-una-sonda))
  giudica sempre la destinazione, non il proxy.** Una differenza: un nome
  host che questo container non sa risolvere viene passato al proxy invece di
  essere rifiutato, perché in una rete chiusa spesso solo il proxy risolve i
  nomi pubblici.
- **L'healthcheck del container** parla con `localhost` e non passa mai dal
  proxy.

**Senza nessuna uscita.** IsItDown continua a funzionare per tutto ciò che
riesce a raggiungere: servizi sulla LAN, controlli TCP e ping, canali di
notifica interni alla rete (un webhook, Mattermost, un ntfy o Gotify locale).
Ciò che ha bisogno di Internet degrada in silenzio, senza un errore nel log a
ogni ciclo:

| Funzione | Senza Internet |
|---|---|
| Pagine di stato pubbliche (GitHub, Cloudflare…) | Lette come fallite, come in qualunque disservizio. Non aggiungerle. |
| Icone dei provider nella dashboard | Il browser non riesce a caricarle; ogni riquadro tiene l'etichetta di tre lettere. |
| Font della dashboard (Google Fonts) | Il browser ripiega sul font di sistema. |
| Catalogo remoto dei provider | Si usa il catalogo incluso nell'immagine. Gli errori vanno solo nel log `debug`. |
| Controllo aggiornamenti | Nessun avviso di nuova versione, e le note della versione più recente nel badge mostrano solo il link. Gli errori vanno solo nel log `debug`. Le "Novità" della versione in uso sono nell'immagine e funzionano comunque. |
| Web push | Serve il servizio push del produttore del browser, quindi l'invio fallisce e compare nel registro delle consegne, come per ogni canale che non riesce a inviare. |
| Riassunti degli incidenti con l'IA | Serve l'API del fornitore del modello; i riassunti non vengono scritti. |


### 4.11 Backup programmati

Il download in Impostazioni → Dati è il backup che qualcuno si ricorda di fare.
La UI edition ne fa anche uno da sola, secondo una pianificazione cron, in una
cartella sul server — spento finché non si imposta una pianificazione.

| Variabile | Default | Cosa fa |
|---|---|---|
| `BACKUP_CRON` | — (spento) | Espressione cron a cinque campi, letta nel fuso orario dell'istanza: `0 3 * * *` è ogni notte alle tre. Si imposta anche da Impostazioni → Dati → Backup programmati; la variabile vince e blocca il campo. |
| `BACKUP_KEEP` | `7` | Quante copie programmate tenere (1–365). Le più vecchie vengono cancellate dopo che ne è stata scritta una nuova. Impostabile anche dalla dashboard, stessa regola. |
| `BACKUP_DIR` | `/app/data/backups` | La cartella. Solo da ambiente: un percorso sul server lo decide un mount. |
| `BACKUP_WEBDAV_URL` | — | Fa anche una PUT di ogni copia in questa cartella WebDAV (Nextcloud, un NAS). Utente e password, codificati per URL, dentro l'URL: `https://me:pa%40ss@cloud.example/remote.php/dav/files/me/isitdown/`. |
| `BACKUP_S3_URL` | — | Fa anche una PUT di ogni copia su S3 o su ciò che ne parla il protocollo (MinIO, R2, B2), path style, chiavi nell'URL, regione come parametro: `https://KEY:SECRET@s3.eu-south-1.amazonaws.com/my-bucket/isitdown?region=eu-south-1`. Una PUT firmata, nessun SDK. |

Ogni copia è un `VACUUM INTO` in un file chiamato `isitdown-auto-<ora UTC>-v<versione>.db`,
controllato con `PRAGMA integrity_check` prima di ricevere il suo nome — un
disco che si riempie a metà lascia un errore, mai un file che sembra un backup
e non lo è. La rotazione tocca solo i file con quel prefisso: i download della
dashboard e le copie pre-aggiornamento di [4.12](#412-aggiornare-e-tornare-indietro)
nella stessa cartella restano dove sono. Come il download, una copia
programmata non contiene `secrets.env` né la coppia di chiavi web-push.

Una cartella dentro il volume dei dati sopravvive a un riavvio ma non al disco
su cui sta, quindi montala da un'altra parte:

```yaml
services:
  ui:
    environment:
      BACKUP_CRON: "0 3 * * *"
      BACKUP_KEEP: "14"
    volumes:
      - isitdown-data:/app/data
      - /mnt/nas/isitdown-backups:/app/data/backups
```

Impostazioni → Dati → Backup programmati mostra l'ultima copia riuscita e
quando parte la prossima, e ha un pulsante **Esegui backup ora** che ne fa una
sullo stesso percorso — cartella, rotazione, upload. Una copia fallita è detta
lì, con il motivo, e rende degradata la riga dell'istanza stessa
([3.40](configuration.it.md#340-listanza-come-provider--isitdown-che-osserva-se-stesso)) sul suo componente Database: l'avviso arriva
dagli stessi canali, routing e ore di silenzio di qualunque provider. La
prossima copia riuscita lo cancella.

### 4.12 Aggiornare e tornare indietro

Il badge di aggiornamento dell'edizione UI mostra il comando da copiare
(roadmap 10.14, [configurazione §3.2](configuration.it.md)). Sono questi,
secondo come gira:

| Come gira | Comandi | Poi |
|---|---|---|
| Docker Compose | `docker compose --profile ui pull`, `docker compose --profile ui up -d` | Il volume dei dati resta. |
| `docker run` | `docker pull ghcr.io/devmanfre/isitdown:ui-latest`, `docker stop isitdown-ui`, `docker rm isitdown-ui` | Ripeti il `docker run` con cui l'hai avviata. Prima controlla che `/app/data` sia su un volume con nome o su una tua cartella: senza, il nuovo container parte vuoto. |
| Helm | `helm upgrade isitdown deploy/helm/isitdown --reuse-values --set image.tag=ui-v<version>` | Da un clone aggiornato, con il nome della tua release. |
| `kubectl` | `kubectl set image deployment/isitdown-ui isitdown=ghcr.io/devmanfre/isitdown:ui-v<version>` | Per `deploy/k8s/ui.yaml`; aggiungi `-n` se c'è un namespace. |
| Dal sorgente | `git pull`, `npm ci`, `npm run build:ui` | Riavvia il processo. |

I due comandi per il cluster nominano la versione, perché `ui-latest` con
`IfNotPresent` tiene l'immagine che il nodo ha già.

Ogni aggiornamento che cambia lo schema del database prima copia il file in
`/app/data/backups/pre-v<schema>.db`, poi lo aggiorna in una sola transazione.
Se la copia non si può fare — un disco pieno — l'aggiornamento non parte.

Un'immagine più vecchia avviata su un database che una più nuova ha aggiornato
si rifiuta di partire, prima di scrivere qualsiasi cosa: tornare indietro è
un'operazione normale, e una build vecchia che legge uno schema che non conosce
potrebbe scrivere righe di cui la nuova non può fidarsi. Esce con codice 1 e
dice, su stderr, a che schema è il file, quale IsItDown l'ha scritto e le
strade possibili. Sono due.

**Riportare indietro lo schema, tenendo i dati.** Con l'immagine *più nuova* —
l'unica che sa cosa hanno fatto i suoi passi — esegui `--migrate-down` con lo
schema che conosce quella più vecchia (il rifiuto lo nomina), poi avvia
l'immagine più vecchia:

```bash
docker compose --profile ui stop ui
docker compose --profile ui run --rm --no-deps ui node dist/ui/server.js --migrate-down 41
# ora fissa il tag più vecchio in compose.yml e avvialo
docker compose --profile ui up -d
```

Copia prima il file in `backups/pre-down-v<schema>.db`, poi toglie quello che
lo schema più nuovo ha aggiunto — colonne e tabelle, con le righe dentro — in
una sola transazione. Tutto ciò per cui lo schema più vecchio ha un posto
resta. Alcuni passi vecchi non si possono annullare (uno ha svuotato le
iscrizioni web-push): `--migrate-down` si ferma al più recente di questi e dice
fin dove può arrivare.

**Oppure rimettere la copia pre-aggiornamento.** `backups/pre-v<schema>.db` è
il database esattamente come l'ha lasciato la versione più vecchia.
Ripristinalo come [4.8](#48-un-database-che-non-si-apre) ripristina un backup;
quello che è stato registrato dopo l'aggiornamento non c'è.

### 4.13 Dietro un reverse proxy che autentica

Roadmap 9.3. Molti homelab mettono già davanti ai propri servizi un proxy che fa
il login (Authelia, Authentik, Tailscale Serve). IsItDown può prendere il nome che
quel proxy manda: diventa l'attore nella cronologia della configurazione e
l'autore di un marcatore creato dalla dashboard. Non gestisce nessuna identità
sua — niente utenti, niente ruoli, sempre un solo operatore.

Due impostazioni: `TRUSTED_PROXY`, l'indirizzo (o il range) da cui si connette il
proxy, e `IDENTITY_HEADER`, l'header che porta il nome (`Remote-User` di
predefinito). All'header si crede solo quando la connessione arriva da
`TRUSTED_PROXY`; da qualunque altro indirizzo viene ignorato e tolto dalla
richiesta. La stessa lista permette a IsItDown di leggere `X-Forwarded-For`, così
un client remoto inoltrato da un proxy su questa macchina non viene più scambiato
per uno locale dal bypass di `API_TOKEN`
([configurazione §3.12](configuration.it.md#312-raggiungere-lapi-da-un-altro-host)).

`TRUSTED_PROXY` è l'indirizzo che vede *IsItDown*, non quello pubblico del proxy.
In Compose, dai alla rete condivisa una subnet fissa e fidati solo dell'indirizzo
del proxy al suo interno, così nessun altro container su quella rete può
dichiarare un nome. Aggiungi il nome con cui apri la dashboard in
`ALLOWED_HOSTS`, altrimenti le scritture dalla dashboard vengono rifiutate.

**Authelia con Traefik.** Il forward-auth di Authelia risponde con `Remote-User`,
l'header predefinito:

```yaml
services:
  isitdown:
    environment:
      TRUSTED_PROXY: 172.30.0.10        # l'indirizzo fisso di Traefik sulla rete condivisa
      ALLOWED_HOSTS: isitdown.example.com
    labels:
      traefik.http.routers.isitdown.rule: Host(`isitdown.example.com`)
      traefik.http.routers.isitdown.middlewares: authelia@docker
      traefik.http.services.isitdown.loadbalancer.server.port: "3000"
  authelia:
    labels:
      traefik.http.middlewares.authelia.forwardauth.address: http://authelia:9091/api/authz/forward-auth
      traefik.http.middlewares.authelia.forwardauth.trustForwardHeader: "true"
      traefik.http.middlewares.authelia.forwardauth.authResponseHeaders: Remote-User,Remote-Groups,Remote-Email,Remote-Name
```

**Authentik con Traefik.** Un proxy provider in modalità forward-auth, servito
dall'outpost integrato; Authentik indica l'utente in `X-authentik-username`:

```yaml
services:
  isitdown:
    environment:
      TRUSTED_PROXY: 172.30.0.10
      IDENTITY_HEADER: X-authentik-username
      ALLOWED_HOSTS: isitdown.example.com
    labels:
      traefik.http.routers.isitdown.middlewares: authentik@docker
  authentik-server:
    labels:
      traefik.http.middlewares.authentik.forwardauth.address: http://authentik-server:9000/outpost.goauthentik.io/auth/traefik
      traefik.http.middlewares.authentik.forwardauth.trustForwardHeader: "true"
      traefik.http.middlewares.authentik.forwardauth.authResponseHeaders: X-authentik-username,X-authentik-email
```

**Tailscale Serve.** `tailscale serve` sulla stessa macchina inoltra la tailnet
alla dashboard e aggiunge `Tailscale-User-Login` per un utente della tailnet che
ha fatto l'accesso (mai per il traffico di Funnel, che non ha un utente):

```bash
tailscale serve --bg 3000
```

```yaml
environment:
  TRUSTED_PROXY: 127.0.0.1             # node avviato direttamente, o network_mode: host
  IDENTITY_HEADER: Tailscale-User-Login
  ALLOWED_HOSTS: myhost.tailnet-name.ts.net
```

Con una porta del container pubblicata la connessione arriva a IsItDown dal
gateway della rete Docker invece che da `127.0.0.1` (lo mostra
`docker network inspect`); fidati di quell'indirizzo.

Per verificarlo, fai una modifica alle impostazioni passando dal proxy:
**Impostazioni → Dati → Cronologia delle modifiche** mostra il tuo nome invece di
`local`. Una voce di `TRUSTED_PROXY` che non è né un indirizzo né un range viene
segnalata nel log all'avvio e ignorata. Anche il deprecato `AUDIT_ACTOR_HEADER`
scrive un avviso nel log: indica ancora l'header, ma si crede solo a una
richiesta da `TRUSTED_PROXY`.

### 4.14 Senza container: un servizio systemd blindato

> Packaging community: vedi [cosa è ufficiale](#cosa-è-ufficiale-e-cosa-è-community).

Per un host senza Docker né Kubernetes, `deploy/systemd/isitdown.service`
esegue l'edizione Light da un'installazione di Node come servizio systemd
chiuso a chiave (ALE-148). È la stessa edizione — stesso `config.yml`, stesse
variabili d'ambiente — con percorsi Linux al posto di `/app`. Su Debian, Ubuntu o
Fedora i pacchetti del [4.16](#416-pacchetti-nativi-deb-e-rpm) fanno tutto questo
da soli:

| Percorso | Cosa |
|---|---|
| `/opt/isitdown` | il sorgente, compilato una volta, in sola lettura per il servizio |
| `/etc/isitdown/config.yml` | la configurazione (`ConfigurationDirectory=`) |
| `/etc/isitdown/env` | righe `CHIAVE=valore` facoltative |
| `/var/lib/isitdown/state.json` | lo stato (`StateDirectory=`) |

Serve **Node 26 in `/usr/bin/node`** — il pacchetto NodeSource o della
distribuzione, non nvm, il cui binario sta in una home che il servizio non può
vedere — e, su un'immagine minimale, `libatomic` (`libatomic1` su Debian), a cui
il binario di Node 26 è collegato.

```bash
sudo git clone --depth 1 --branch vX.Y.Z https://github.com/DevManfre/isitdown /opt/isitdown
cd /opt/isitdown
sudo npm ci && sudo npm run build:light && sudo npm prune --omit=dev

sudo install -d /etc/isitdown
sudo install -m 644 config.example.yml /etc/isitdown/config.yml    # poi modificalo
sudo install -m 644 deploy/systemd/isitdown.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now isitdown
journalctl -u isitdown -f
```

`systemctl reload isitdown` invia `SIGHUP`, che rilegge subito `config.yml`
([Configurazione 3.1](configuration.it.md#31-edizione-light--configyml), roadmap 11.2): il journal scrive
`configuration reloaded` con cosa è cambiato. Aggiornare è un `git fetch`, il
checkout del nuovo tag, gli stessi tre comandi npm e un riavvio.

**Segreti.** Invece di mettere un token in `/etc/isitdown/env`, passalo come
credenziale systemd: ogni variabile `NAME_FILE` diventa `NAME` all'avvio
(roadmap 9.4), così il token non esiste mai come variabile d'ambiente — né in
`systemctl show`, né in `/proc/<pid>/environ`. Un drop-in, una coppia per
segreto:

```bash
sudo install -d -m 700 /etc/isitdown/credentials
printf '%s' "$TOKEN" | sudo install -m 600 /dev/stdin /etc/isitdown/credentials/telegram-bot-token
sudo systemctl edit isitdown
#   [Service]
#   LoadCredential=telegram-bot-token:/etc/isitdown/credentials/telegram-bot-token
#   Environment=TELEGRAM_BOT_TOKEN_FILE=%d/telegram-bot-token
```

**Cosa toglie la unit.** `systemd-analyze security isitdown` le dà **1.2 OK**.
Gira come un utente che systemd inventa all'avvio (`DynamicUser=`), vede il
filesystem in sola lettura tranne la sua directory di stato, non ha nessuna
capability, nessuna home, un `/tmp` privato e nessun dispositivo, può aprire
solo socket TCP/UDP e Unix, e può fare solo le system call di un servizio
ordinario. L'unica cosa lasciata di proposito è la memoria scrivibile ed
eseguibile: serve al JIT di V8, quindi `MemoryDenyWriteExecute=` fermerebbe Node
all'avvio. L'adapter `icmp` funziona ancora — `ping` usa un socket ICMP non
privilegiato, che `net.ipv4.ping_group_range` permette di default su Debian e
Fedora (lo imposta systemd); la unit gli concede le due chiamate con cui insiste
a rinunciare ai privilegi, che qui non hanno nulla da togliere.

Provata su Debian 13 (systemd 257) e Fedora 45 (systemd 262): il servizio parte,
interroga via HTTPS e loopback, fa ping, scrive il suo stato, consegna un webhook
e si ricarica con `systemctl reload`.

Solo l'edizione Light, per ora: l'edizione UI vuole lo stesso trattamento più la
sua porta e il percorso del database, e merita una seconda unit quando qualcuno
la esegue così. Anche il binario in un solo file ([4.5](#45-nessuno-dei-due-ledizione-light-in-un-solo-file))
gira sotto questa unit finché è pubblicato: cambia `ExecStart=` con il suo
percorso.

### 4.15 Piattaforme homelab: CasaOS, Umbrel, TrueNAS, Synology, Portainer, Coolify, Dokploy, CapRover

> Packaging community: vedi [cosa è ufficiale](#cosa-è-ufficiale-e-cosa-è-community).

Un manifest per piattaforma (roadmap 10.11), tutti per l'edizione UI: la stessa
immagine, un volume dati su `/app/data`, la porta 3000. Nessuno è nello store
della piattaforma: si installano da questo repository.

| Piattaforma | File in `deploy/` | Come si installa |
|---|---|---|
| **CasaOS / ZimaOS** | `casaos/docker-compose.yml` | App Store → Custom Install → Import, e incolla il file. |
| **Umbrel** | `umbrel/isitdown/` | Copia la cartella in un tuo [community app store](https://github.com/getumbrel/umbrel-community-app-store), con l'id dello store davanti a quello dell'app (`id`, nome della cartella e `APP_HOST`). |
| **TrueNAS SCALE** (24.10+) | `truenas/isitdown/` | Il formato del catalogo, pronto per `ix-dev/community/`. Finché non è nel catalogo: Apps → Discover → Custom App → Install via YAML, con il file di Synology. |
| **Synology** | `synology/docker-compose.yml` | Container Manager: i passi sono qui sotto. |
| **Portainer** | `portainer/templates.json` | Settings → App Templates, con l'URL raw del file; poi Templates → Application. L'URL sostituisce l'elenco di Portainer. |
| **Coolify** | `coolify/isitdown.yaml` | New resource → Docker Compose Empty, e incolla il file. |
| **Dokploy** | `dokploy/isitdown/` | Create service → Compose, incolla `docker-compose.yml`, imposta `ALLOWED_HOSTS` e `DASHBOARD_PASSPHRASE` sotto Environment, poi aggiungi un dominio sulla porta 3000. |
| **CapRover** | `caprover/isitdown.yml` | Apps → One-Click Apps → `>> TEMPLATE <<` in fondo all'elenco, e incolla il file. |

Due impostazioni decidono se la dashboard funziona, ed è al sicuro, dove la metti:

- **`DASHBOARD_PASSPHRASE`, il login.** Coolify, Dokploy e CapRover pubblicano
  un'app su un dominio, quindi i loro template generano una passphrase: la leggi
  nelle variabili d'ambiente del servizio (CapRover la mostra anche a fine
  installazione). Umbrel chiede prima il proprio login. Sulle altre è vuota, e
  chiunque raggiunga la porta è l'operatore: impostala, a meno che ti fidi di
  tutta la rete.
- **`ALLOWED_HOSTS`, i nomi con cui la apri.** Con l'indirizzo IP non serve nulla.
  Con un nome non elencato le pagine si caricano ma ogni modifica è rifiutata con
  "Host not allowed". Coolify, Dokploy, CapRover e Umbrel inseriscono il nome che
  assegnano; aggiungi il tuo se colleghi un altro dominio.

**Synology, passo per passo** (DSM 7.2 o successivo, con Container Manager
installato):

1. In File Station crea una cartella per il progetto, per esempio
   `docker/isitdown`.
2. Container Manager → **Progetto** → **Crea**. Chiamalo `isitdown`, scegli quella
   cartella e come origine **Crea docker-compose.yml**.
3. Incolla `deploy/synology/docker-compose.yml`. Imposta `DASHBOARD_PASSPHRASE`, e
   `ALLOWED_HOSTS` se apri il NAS per nome. Se la 3000 è occupata, cambia il
   numero a sinistra in `"3000:3000"`.
4. Salta il passo di Web Station, poi **Fatto**. Il progetto diventa verde quando
   il container è healthy.
5. Apri `http://<indirizzo del NAS>:3000`.

Per aggiornare, ferma il progetto, scarica la nuova immagine da **Registro**, poi
**Azione** → **Crea**. I dati restano nel volume `isitdown-data`.

I formati degli store vogliono una versione esatta, quindi CasaOS, Umbrel,
TrueNAS, Dokploy e CapRover ne fissano una. `npm run templates:bump` li porta a
ogni release quando le sue immagini sono pubblicate, quindi su `main` sono
indietro di una release; Synology, Portainer e Coolify seguono `ui-latest`.

Non c'è un pacchetto YunoHost: vuole script propri di installazione, aggiornamento
e backup, e finora nessuno l'ha chiesto.

### 4.16 Pacchetti nativi: .deb e .rpm

> Packaging community: vedi [cosa è ufficiale](#cosa-è-ufficiale-e-cosa-è-community).

Ogni release allega l'edizione Light come `.deb` e come `.rpm`, per x64 e arm64
(ALE-150), ciascuno con accanto un `.sha256`. Il pacchetto installa il servizio
systemd del [4.14](#414-senza-container-un-servizio-systemd-blindato) senza nulla
da compilare e porta con sé il proprio Node: non ha bisogno di quello che l'host
ha già, e non lo tocca.

```bash
gh release download vX.Y.Z --repo DevManfre/isitdown --pattern 'isitdown*amd64.deb*'
sha256sum -c isitdown_X.Y.Z_amd64.deb.sha256
sudo apt install ./isitdown_X.Y.Z_amd64.deb      # Debian, Ubuntu; arm64: _arm64.deb
sudo dnf install ./isitdown-X.Y.Z-1.x86_64.rpm   # Fedora; arm64: .aarch64.rpm

sudo cp /etc/isitdown/config.example.yml /etc/isitdown/config.yml    # poi modificalo
sudo systemctl enable --now isitdown
journalctl -u isitdown -f
```

| Percorso | Cosa |
|---|---|
| `/usr/lib/isitdown` | la build e il suo Node, circa 200MB |
| `/usr/bin/isitdown` | il client da terminale ([Client da terminale](cli.it.md)), non il servizio |
| `/etc/isitdown/config.example.yml` | l'esempio; `config.yml` è tuo, e nessun aggiornamento lo tocca |

**Niente parte da solo.** L'installazione lascia il servizio disabilitato, perché
non ha nulla da interrogare finché `config.yml` non esiste. Le variabili nominate
da quel file, come `TELEGRAM_BOT_TOKEN`, vanno in `/etc/isitdown/env` (con
`sudo chmod 600`) o, meglio, in una credenziale systemd come nel 4.14.

**Aggiornare** significa installare il file più recente: un servizio attivo viene
riavviato, uno fermo resta fermo. Non c'è un repository apt o dnf, quindi niente
si aggiorna da solo. Rimuovere il pacchetto conserva lo stato in
`/var/lib/isitdown`; `apt purge` cancella anche quello. Ciò che hai scritto in
`/etc/isitdown` resta sempre.

Provati su Debian 12, Ubuntu 24.04 e Fedora 45, su x64: installazione, avvio,
polling, reload, reinstallazione e rimozione. I pacchetti arm64 contengono gli
stessi file con il Node arm64, e non sono ancora stati eseguiti su una macchina
reale. Si costruiscono in locale con `npm run build:packages`, che vuole
[nfpm](https://nfpm.goreleaser.com) nel `PATH` e scrive `dist/packages/`.
