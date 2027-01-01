[← README](../README.it.md)

## 7. Come funziona

### 7.1 Flusso dei dati

```
                 ┌──────────────┐
                 │  Scheduler   │  setTimeout riarmato dopo ogni ciclo, jitter ±10%
                 └──────┬───────┘
                        │ a ogni ciclo, riletta da zero
                        ▼
                 ┌──────────────┐         config.yml (Light)
                 │ ConfigSource │◀────────  oppure SQLite (UI)
                 └──────┬───────┘
                        ▼
   ┌────────────────────────────────────┐      ┌──────────────┐
   │              Poller                │─────▶│   Adapter    │──▶ status page dei provider
   │  sfasa · ritenta · isola i guasti  │      └──────────────┘
   └──────┬──────────────────────┬──────┘
          │ stato precedente     │ stato nuovo
          ▼                      ▼
   ┌──────────────┐       ┌──────────────┐
   │  StateStore  │       │ Diff Engine  │  l'unica cosa che decide
   │ JSON │ SQLite│       └──────┬───────┘  se qualcosa notifica
   └──────────────┘              │ StatusChange[]  (di solito vuoto)
                                 ▼
                        ┌────────────────┐
                        │   Dispatcher   │  l'unico chiamante di Notifier.send
                        └───────┬────────┘
                                ▼
                   Telegram · webhook · Discord · Slack · …

   Solo edizione UI: un server Express nello stesso processo serve dashboard e API
   dallo stesso StateStore, e può chiedere allo scheduler un ciclo immediato.
```

Il core è indipendente dall'edizione. `src/core`, `src/adapters` e `src/notifiers`
non importano mai da `src/light` o `src/ui` — un test lo impone. Le edizioni
differiscono solo per il `ConfigSource` e lo `StateStore` che iniettano.

### 7.2 Componenti

1. **Scheduler** — esegue subito un ciclo, poi riarma un `setTimeout` all'intervallo
   ±10% di jitter, così un ciclo lento ritarda il successivo invece di sovrapporsi e
   più istanze non colpiscono mai un provider all'unisono. Rilegge la
   configurazione a ogni ciclo: è questo che fa avere effetto alle modifiche dalla UI
   senza restart. Un ciclo che solleva un errore viene loggato e il loop continua.
   Il tick segue la cadenza più corta che qualcuno abbia chiesto: prende
   l'intervallo più breve della configurazione e poi interroga il poller, che può
   solo chiedere di essere eseguito *prima* — è così che un incidente aperto
   stringe il loop senza cambiare un intervallo.

2. **Poller** — sfasa i provider — ogni richiesta è spostata da un hash del suo id, entro un decimo della sua cadenza e 20s — poi li esegue sotto
   `Promise.allSettled` così il guasto di un provider non può toccare il risultato di
   un altro. Fino a `maxRetries` tentativi ciascuno, backoff esponenziale più jitter,
   ogni richiesta col proprio timeout. Esauriti i tentativi registra il fallimento e
   lascia intatto lo stato salvato. Decide anche chi è *dovuto*: un provider viene
   interrogato quando la sua cadenza è trascorsa — il suo `intervalMinutes`, quella
   globale se non ne nomina una, `adaptiveIntervalMinutes` mentre ha un
   incidente aperto, oppure fino a `calmCeilingMinutes` quando continua a dire la
   stessa cosa (roadmap 8.5) — così un tick portato a un minuto da un provider in difficoltà
   non si trascina dietro tutto il parco provider.

3. **Adapter** — trasformano la risposta grezza di un provider nella forma
   normalizzata:

   ```ts
   interface NormalizedStatus {
     provider: string;                 // "github"
     overallStatus: "operational" | "degraded" | "partial_outage" | "major_outage" | "unknown";
     activeIncidents: { id: string; name: string; impact: string; status: string; updatedAt: string }[];
     fetchedAt: string;                // ISO 8601, UTC
   }
   ```

   `statuspage.adapter.ts` è generico e si configura col solo base URL, il che copre
   ogni pagina ospitata da Atlassian. Solleva un errore su guasto di rete, non-2xx o
   body non parsabile così il retry del poller può agire, ma degrada senza rumore su
   un singolo campo mancante: un incidente senza titolo diventa una stringa vuota, non
   un crash. Il payload è validato con `zod`; una pagina di login o un blob d'errore
   vengono rifiutati.

4. **State Store** — l'ultimo `NormalizedStatus` noto per provider, il conteggio dei
   fallimenti consecutivi e se l'avviso "monitoring degraded" è già stato inviato.
   Light scrive un file JSON tramite file temporaneo e rename, così un crash a metà
   scrittura non può troncarlo; UI usa il `node:sqlite` integrato e registra anche la
   cronologia che leggono i grafici. Entrambi passano la stessa suite di contratto,
   quindi sono dimostrabilmente interscambiabili.

   Una fetch fallita non sovrascrive mai lo stato salvato. Conservare l'ultimo stato
   noto è ciò che impedisce al poll riuscito successivo di essere riportato come un
   ripristino mai avvenuto.

   Un ciclo prima legge tutti i provider e poi scrive, tutto in una sola transazione:
   un commit — un fsync — per ciclo, non due o tre per provider. Le scritture di ogni
   provider sono un'unità al suo interno, quindi una che fallisce costa solo quel
   provider. Se fallisce il commit stesso (disco pieno), del ciclo non resta nulla e
   nulla viene annunciato; il ciclo successivo trova la stessa novità e la dice allora.

5. **Diff Engine** — puro, sincrono, e unica autorità su se qualcosa notifichi. Vedi
   [7.3](#73-quando-scatta-una-notifica).

6. **Dispatcher** — l'unico chiamante di `Notifier.send` in entrambe le edizioni. Un
   payload per cambiamento per canale attivo, tutti sotto `Promise.allSettled`: il
   guasto di un canale viene registrato e loggato ma non blocca mai un altro canale né
   un altro cambiamento. I notifier vengono ricostruiti dalla configurazione a ogni
   ciclo, ed è per questo che attivare un canale non richiede restart.

7. **Notifier** — un file per canale sotto `src/notifiers/`: Telegram, webhook
   generico, Discord, Slack, email, ntfy, PagerDuty e gli altri canali di
   [configuration §3](configuration.md#3-configurazione). La composizione del
   messaggio è condivisa (`src/notifiers/formatting.ts`), così i canali non possono
   divergere su ciò che riportano; cambia solo il trasporto. Un canale con un
   formato nativo strutturato chiede lo stesso messaggio a pezzi (`renderParts`)
   invece di comporne uno proprio. Emoji, colore e impaginazione stanno nel
   notifier, le parole arrivano dai cataloghi condivisi.

### 7.3 Quando scatta una notifica

Questa tabella **è** il comportamento: è la suite di test del diff engine, e i nuovi
casi limite si aggiungono come righe invece che come test isolati.

| Precedente | Nuovo | Notifica |
|---|---|---|
| ancora nulla (primo poll) | qualunque cosa | **no** — una baseline non è una novità, così un container appena avviato non fa raffiche |
| operational | operational | no |
| operational | degraded | sì — `status_change` |
| degraded | major_outage | sì — escalation |
| major_outage | operational | sì — `status_change` più `incident_resolved` |
| qualunque | compare un nuovo id di incidente | sì — `incident_opened` per incidente |
| qualunque | stesso incidente, cambia `status` o `impact` | sì — `incident_updated` |
| qualunque | stesso incidente, cambia solo `updatedAt` o il titolo | **no** — un provider che aggiorna un timestamp non è un evento |
| qualunque | stessi incidenti, ordine diverso | **no** — il confronto è per id, l'ordine non può generare falsi positivi |
| `unknown` | qualunque cosa | **nessun** `status_change` — non c'è una baseline reale da confrontare |
| qualunque | `unknown` | **nessun** `status_change` — una transizione *verso* "non lo sappiamo" non è una novità |
| N cicli falliti consecutivi | | sì, **una volta** — `monitoring_degraded`, e non di nuovo finché un successo non lo azzera |
| nessuna finestra in corso | inizia una finestra dichiarata | sì — `maintenance_started` |
| una finestra dichiarata dista meno di `maintenanceNotice.leadMinutes` dall'inizio | la prima lettura che la vede (disattivato per default) | sì, **una volta** per finestra — `maintenance_upcoming`, prima che la finestra si apra e non quando lo fa |
| una finestra in corso | la stessa finestra termina | sì — `maintenance_ended`, con lo stato in cui il provider è uscito |
| una finestra in corso | qualunque altra cosa cambia a monte (stato, componenti, incidenti) | **no** — soppressa finché la finestra non termina |
| un silenziamento in corso (`mutedUntil` nel futuro) | qualunque cosa | **no** — l'operatore ha detto che già lo sa; polling e registrazione continuano |
| `confirmSamples: N` | un cambio visto in meno di N poll consecutivi | **non ancora** — la baseline resta ferma, quindi lo stesso cambio viene annunciato quando N poll concordano |
| `confirmSamples: N` | un cambio che rientra prima che N poll concordino | **mai** — una pagina che si contraddice non era una notizia |
| `correlationThreshold: N` | N provider peggiorano entro `correlationWindowMinutes` | sì, **una volta** — `correlated_outage` sostituisce gli avvisi individuali di questo ciclo |
| `correlationThreshold: N` | gli stessi provider sono ancora giù al ciclo dopo | **no** — il guasto condiviso è già stato annunciato |
| una sonda con `crossChecks` fallisce | la status page del provider dice ancora operativo, nessun incidente aperto | sì, **una volta** — `silent_outage`, e non di nuovo finché i due non concordano |
| una sonda con `crossChecks` fallisce | la status page dice già degradato, o ha un incidente aperto | **no** — la pagina non sta nascondendo nulla |
| una status page risponde nei suoi tempi soliti | risponde molto più lentamente, due volte di fila | sì, **una volta** — `slow_status_page`, un evento *monitoring*, e non di nuovo finché una lettura non torna dentro la banda |
| una status page risponde nei suoi tempi soliti | tutte le pagine del ciclo rispondono molto più lentamente | **no** — è la nostra rete, non la loro |

Il **silenziamento** è la stessa regola con l'operatore al posto del provider: è
un input del diff engine, non un filtro in uscita, ed è per questo che un
provider silenziato mostra un badge sulla dashboard invece di limitarsi a tacere.
Un silenziamento mantiene anche aggiornata la baseline delle notifiche, così
riattivarlo non ripropone quello che è successo mentre era attivo.

Lo **smorzamento dei rimbalzi** (`confirmSamples`) muove la *baseline delle
notifiche* indipendentemente dai campioni: le letture continuano a essere
registrate a ogni poll, così la dashboard dice sempre cosa dice la pagina in
questo momento, mentre la baseline resta ferma finché un cambio non è stato visto
per il numero di poll configurato. Un disservizio reale costa quindi al massimo
`confirmSamples - 1` poll di ritardo, e una discordanza di un ciclo non costa
nulla.

Il **controllo incrociato dei guasti silenziosi** (`crossChecks`, roadmap 1.10)
è l'unica cosa qui che non sta in nessuna status page: sorveglia l'*onestà*
della pagina. Un provider che è giù e lo dice è già un `status_change`; un
provider che è giù e non dice nulla è il disservizio di cui un operatore viene
a sapere prima dai propri utenti, e una sonda puntata sullo stesso servizio
(`adapter: http`, `tcp` o `dns`) è la prova che lo trasforma in un avviso.

È volutamente stretto, perché il modo in cui può sbagliare è un'accusa falsa.
La sonda deve avere una lettura — `unknown` non lo è — e deve essere peggiore
di operativo; la pagina deve dire operativo *e* non avere incidenti aperti,
così un provider a metà strada dall'ammettere un disservizio non viene mai
chiamato bugiardo. Il controllo viene saltato del tutto in un ciclo che sembra
già un guasto della nostra rete, perché un container che non raggiunge nulla
non deve passare quel disservizio ad accusare le status page. L'avviso della
sonda resta accanto: questo cambio aggiunge la frase che la sonda non può dire,
cioè che la pagina non si è ancora aggiornata.

Le **status page lente** (roadmap 1.10) sono l'altro segnale precoce che un
provider dà prima di ammettere qualcosa: una pagina che in un giorno normale
risponde in 200 ms e adesso in 4 s spesso sta soffrendo dello stesso problema
del suo servizio. Ogni lettura completa di una pagina ne misura già il tempo di
risposta, quindi il poller tiene le ultime 60 di ogni pagina e ne ricava una
banda — la mediana, e sei deviazioni assolute mediane scalate sopra di essa.
Entrambe sono robuste ai picchi che devono individuare, cosa che media e
deviazione standard non sono. Sopra ci sono due soglie minime, così una pagina
che non varia quasi mai non viene segnalata per 90 ms contro i suoi soliti 60:
una lettura deve essere almeno tre volte la mediana *e* più lenta di un secondo
intero. Nulla viene giudicato prima di 20 letture, un 304 servito dalla cache
resta fuori (è più veloce per costruzione), e le sonde restano fuori del tutto
— il tempo di risposta di una sonda è il servizio stesso, che la sua lettura
già dice.

Una lettura oltre la soglia da sola non è una notizia; due di fila lo sono, e a
quel punto il cambiamento lo dice una volta — `slow_status_page`, con il tempo
impiegato, il tempo solito e la soglia superata — finché una lettura non torna
dentro la banda. È di classe **monitoring**, non status, così una regola di
routing può tenerlo lontano dal telefono, e non conta mai come peggioramento per
il rilevamento dei guasti correlati. Un silenziamento o una finestra di
manutenzione dichiarata lo trattengono come qualunque altra cosa sul provider,
e un ciclo in cui tutte le pagine sono arrivate lente viene preso per la nostra
rete: nessuno viene accusato, e nessuna di quelle letture entra in una banda.
La banda vive in memoria, quindi un riavvio costa le prime 20 letture di
silenzio.

Il **rilevamento dei guasti correlati** (`correlationThreshold`, roadmap 2.7) è
l'unica regola che *sostituisce* avvisi invece di ritardarli, ed è per questo
che resta spenta finché un operatore non la chiede. Tre provider che peggiorano
entro dieci minuti è l'aspetto che un guasto condiviso a monte ha da qui, e tre
messaggi separati sono il modo meno utile di venirlo a sapere — quindi il ciclo
manda un unico cambio che li nomina tutti, attribuito al provider messo peggio
così che routing, log delle consegne e dashboard abbiano comunque un soggetto
reale.

La finestra attraversa i cicli invece di stare dentro a uno solo: i provider
sono sfalsati e hanno cadenze proprie, quindi tre pagine raramente peggiorano
nello stesso ciclo. Contano solo i peggioramenti — una transizione verso
qualcosa di peggio di prima — quindi un provider già giù che resta giù non è
prova di nulla di nuovo, e una pagina che non siamo riusciti a leggere non è
una pagina che ha segnalato problemi. La soppressione è volutamente piccola:
gli avvisi dei membri *del ciclo che ha superato la soglia* vengono ripiegati
nell'unico cambio, gli avvisi già usciti restano, e un quarto provider che si
aggiunge dopo riceve il suo avviso, perché è una notizia che il messaggio di
guasto condiviso non portava. La finestra vive in memoria, quindi un riavvio
costa al massimo un avviso ripiegato — nella direzione di dire troppo piuttosto
che troppo poco.

Le **dipendenze dichiarate** (`dependsOn`, roadmap 2.9) permettono a quel
messaggio di dire *perché*. Un provider elenca su cosa gira — `dependsOn:
[cloudflare]` su Vercel e su Linear — e quando i provider di un guasto condiviso
nominano lo stesso upstream, almeno due, il messaggio aggiunge "Causa probabile:
cloudflare". La dichiara l'operatore e IsItDown non la deduce mai: un grafo delle
dipendenze indovinato dai guasti chiamerebbe causa una coincidenza. Cambia le
parole e nient'altro — non fa partire una correlazione che la finestra non ha
trovato e non richiede che l'upstream sia monitorato qui. A parità di voti vince
l'id che viene prima in ordine alfabetico, così la stessa finestra nomina sempre
la stessa causa.

Tutto ciò che sta nella tabella sopra è il diff engine che decide cosa è
*notizia*. Cosa succede a un cambiamento dopo di quello è affare della politica
di consegna — ore di silenzio, finestra di riepilogo, limite orario, un
messaggio per incidente — ed è
[3.8](configuration.it.md#38-politica-di-consegna--ore-di-silenzio-riepiloghi-limiti). L'ordine è
voluto e mai il contrario: il diff engine risponde a "è cambiato qualcosa", le regole
a "chi se ne occupa", la politica a "gli arriva adesso".

**Regola di soppressione**: finché una finestra di manutenzione dichiarata da
un provider è in corso, nient'altro riguardo quel provider è una novità — un
cambio di stato, un incidente nuovo o aggiornato, un flip di componente,
tutto resta silenzioso finché la finestra non si chiude. L'unica eccezione è
l'inizio e la fine della finestra stessa. Questo significa che un incidente
aperto *durante* una finestra e ancora aperto quando questa termina non
genera mai un proprio `incident_opened` — l'unico annuncio per esso è il
conteggio degli incidenti aperti riportato in `maintenance_ended`. Se resta
aperto molto dopo che la finestra è finita, nulla lo rincorre oltre: si
controlla dalla dashboard.

Due cose che questo *non* cambia: le righe di manutenzione vengono unite alla
timeline degli incidenti della dashboard, ma solo nella prima pagina della
timeline — lo storico di manutenzione più vecchio è disponibile da
`/maintenances`, non dalla timeline. Anche le percentuali di uptime restano
invariate — un campione rilevato mentre una finestra è in corso conta
esattamente come oggi, manutenzione o no.

Un restart non notifica nulla: lo stato viene ricaricato dallo store, e lo stato
ricaricato risulta uguale a quello che lo ha prodotto. Entrambe le implementazioni
dello store sono testate su questo.

### 7.4 Formato delle notifiche

```
🔴 GitHub — MAJOR OUTAGE

Incident: API requests failing intermittently
Status: Investigating
Updated: 2026-08-19 14:32 UTC

https://www.githubstatus.com
```

```
🟢 GitHub — RESOLVED

Incident "API requests failing intermittently" has been resolved.
Updated: 2026-08-19 15:10 UTC

https://www.githubstatus.com
```

```
⚪ AWS — monitoring degraded

5 consecutive fetches failed. Last known status: Operational.
Updated: 2026-08-19 22:04 UTC
```

Emoji per severità: 🟢 operational · 🟡 degraded · 🟠 partial outage · 🔴 major
outage · ⚪ unknown. Un avviso di monitoraggio è sempre ⚪: riguarda il recupero dati
di IsItDown, non lo stato del provider, quindi non ne prende mai il colore. I
timestamp restano UTC con suffisso esplicito in ogni lingua.

### 7.5 Resilienza

- **Provider irraggiungibile** — logga, conserva l'ultimo stato noto, ritenta al ciclo
  successivo. Dopo `failureThreshold` cicli falliti consecutivi, un avviso "monitoring
  degraded"; mai un silenzio per sempre.
- **Risposta malformata** — validata al confine. Un campo opzionale mancante degrada;
  un body fondamentalmente rotto solleva un errore così retry e conteggio dei
  fallimenti possono agire. Un provider guasto non fa mai crashare un ciclo.
- **Notifiche duplicate** — impedite strutturalmente: il diff engine è l'unica cosa
  che decide, e il dispatcher l'unica che invia.
- **Restart** — lo stato viene ricaricato dallo store, quindi nessuna falsa raffica di
  "è cambiato tutto". Testato in entrambe le edizioni, anche nel container.
- **Rate limiting** — la richiesta di ogni provider è sfasata di un valore derivato
  dall'hash del suo id, limitato a un decimo della sua cadenza, e l'intervallo stesso
  porta jitter, così né una singola istanza né un insieme di istanze martellano un provider nello
  stesso secondo; poiché lo sfasamento è ancorato all'id, aggiungere un provider non
  sposta la richiesta di tutti gli altri. Il validatore memorizzato per provider
  trasforma la maggior parte dei cicli in un `304` senza corpo, e a un provider che
  pubblica due volte l'anno si può dare la sua cadenza più lenta con
  `intervalMinutes`. Anche la connessione resta aperta tra un ciclo e l'altro
  (230 secondi di inattività, più di quanto un ciclo di default impieghi a
  tornare), così la lettura successiva salta l'handshake TCP e TLS: misurato su
  19 pagine di stato pubbliche, un ciclo tre minuti dopo non ha aperto nessuna
  connessione nuova invece di 19, e la lettura mediana è scesa da 245 ms a 62 ms.
- **Un provider che chiede spazio** — un `429`, o qualsiasi risposta che porti
  `Retry-After`, viene rispettato: quel provider salta i cicli finché la finestra che
  ha dichiarato non è passata, invece di essere ritentato dentro di essa. Un `503`
  nudo resta un fallimento ordinario, un `429` senza header ottiene un default di un
  minuto, e una finestra dichiarata è limitata a sei ore così un provider non può
  togliersi dalla dashboard per una settimana. Un poll manuale dalla dashboard chiede
  comunque: è una richiesta che l'operatore ha scelto.
- **Timestamp non affidabili** — un `updatedAt` del provider avanti rispetto al nostro
  orologio non può far iniziare un incidente nel futuro; l'orario di inizio è ancorato
  al poll che lo ha visto per primo, mentre la data dichiarata dal provider resta
  registrata.
- **Scritture concorrenti** — un ciclo modifica lo stato di tutti i provider insieme,
  quindi lo store su file serializza le scritture e dà a ognuna il proprio file
  temporaneo.

### 7.6 Cosa significa uptime

Ogni percentuale sulla dashboard — il numero in testa, la cifra per provider,
le barre mensili, il budget SLA, il badge — è una sola frazione, calcolata in
un solo punto (`src/ui/history.ts`) e mai ri-derivata nel browser. È questa,
scritta perché si possa non essere d'accordo:

> **L'uptime è la quota di letture nella finestra il cui stato era
> `operational`.**

Tutto ciò che segue discende da quella frase, e ogni riga è asserita da un test
table-driven in `test/ui/uptimeDefinition.test.ts`:

| Domanda | Risposta |
| --- | --- |
| `degraded` conta come su? | **No.** `degraded`, `partial_outage` e `major_outage` contano tutti come giù. Non c'è mezzo credito: una lettura è `operational` oppure no. |
| Una finestra di manutenzione conta come giù? | **Sì, se durante quella il provider si dichiara degradato.** La manutenzione silenzia le *notifiche* (7.3), non riscrive le letture. Un provider che resta `operational` per tutta la propria finestra è su per tutta la finestra. |
| Un fetch fallito conta come giù? | **No — non viene contato affatto.** Un ciclo che non è riuscito a leggere la pagina non scrive alcun campione: il guasto è del nostro monitoraggio, e registrarlo come disservizio del provider significherebbe incolpare il provider della nostra rete. Emerge invece come avviso "monitoring degraded". |
| Una lettura `unknown` conta come giù? | **Sì**, quando ne è stata registrata una: `unknown` non è `operational`. Un giorno che contiene solo unknown è disegnato come unknown e non come disservizio, ma i suoi campioni restano al denominatore. |
| E un giorno senza alcun campione? | **Resta fuori da entrambi i lati.** Un giorno che nessuno ha misurato non è un giorno al 100% né uno allo 0%: è disegnato come buco ed escluso dalla frazione. |
| I giorni pesano uguale? | **No — pesano le letture.** Un giorno con 12 campioni contribuisce 12 letture, non un giorno. Un provider su cadenza più lenta pesa quindi meno al giorno, che è la lettura onesta di "quanto di ciò che abbiamo visto era buono". |
| La cifra di flotta è media di provider o di letture? | **Di provider.** Un provider, un voto, sui provider con campioni nella finestra. Un provider interrogato più spesso non deve trascinare il numero della flotta. |
| Cosa legge una finestra senza campioni? | **0% accanto a un conteggio campioni pari a zero**, che è il modo in cui la vista dice "mai misurato". La variazione rispetto alla finestra precedente legge `—` invece di un crollo di 92 punti. |
| Un buco nel nostro polling lo abbassa? | **No, ed è per questo che accanto viene pubblicata la copertura** (continua sotto). |

**Copertura.** Poiché un tratto in cui non girava nulla non lascia campioni,
lascia la frazione intatta: 100% di uptime su un'ora di osservazione e 100% su
un mese dicono la stessa cosa e significano cose molto diverse. Quindi il
poller registra ogni ciclo concluso, un silenzio più lungo del doppio della
cadenza a cui stava girando è un'assenza, e la quota di finestra realmente
osservata viene riportata accanto alla percentuale — come frase sotto il numero
in testa e come tratteggio sui giorni interessati. I giorni precedenti al primo
ciclo mai registrato dal database riportano *nessuna risposta* invece di zero:
non esistono prove in nessuna direzione, e disegnare il passato di
un'installazione come un nostro disservizio sarebbe un'affermazione ricavata da
dati mancanti.

### 7.7 Quale fonte fa fede

IsItDown legge status page *e* prende misure proprie (sonde HTTP, TCP e DNS).
Sono due prodotti diversi nello stesso binario, e non concordano su cosa **sia**
lo stato di un provider: un aggregatore riporta ciò che il provider ammette, un
monitor riporta ciò che ha misurato. Non detta, quell'ambiguità finisce su ogni
cifra — lo stesso 93% su una riga significa "lo dice la loro pagina" e su quella
sotto significa "l'abbiamo misurato noi".

Quindi ogni provider porta un `authority`, e la dashboard lo stampa accanto
all'adapter:

| Valore | Fa fede | Una contraddizione è |
| --- | --- | --- |
| `declared` | La status page del provider. | Una notizia a sé — l'avviso di disservizio silenzioso (§7.3) dice che la pagina non si è aggiornata. La parola della pagina resta ciò che lo stato del provider *è*. |
| `observed` | La nostra misura. | La pagina è un'opinione. Lo stesso avviso scatta, formulato per dire che qui conta la nostra misura. |

Il default non viene memorizzato: viene dall'adapter. Una sonda è `observed`
perché *è* la misura; tutto ciò che legge la pagina di qualcun altro è
`declared`. Così la regola resta una regola invece di congelare la risposta su
ogni riga il giorno in cui è stata aggiunta — un provider che passa da sonda a
status page vera segue la regola senza che nessuno debba ricordarsi di cambiare
un campo. Impostare `authority` esplicitamente, in `config.yml` o dal dialog del
provider, serve solo al caso in cui l'operatore non è d'accordo con il default:
una status page di cui ha imparato a diffidare, o una sonda che non vuole sia
trattata come il riferimento.

Ciò che questo cambia oggi è quello che dashboard e avvisi **dicono** — il
badge, e quale frase usa il messaggio di disservizio silenzioso. Non cambia quali
campioni sostengono una percentuale: l'uptime di un provider `observed` è
calcolato dai campioni di quel provider, come descrive la §7.6, perché una sonda
e la pagina che verifica sono due provider distinti con due storie distinte.
Fondere l'una nell'altra è un cambiamento più grande e qui deliberatamente non
viene fatto.

### 7.8 Quanto velocemente viene rilevato un incidente

"In quanto tempo l'avremmo saputo?" è un numero, non un'opinione: la pagina del
provider e il poller dicono ciascuno *quando*, e la differenza è il ritardo di
rilevamento. La pagina del provider mostra mediana e caso peggiore sulla
finestra, accanto all'uptime, e la pagina di un incidente mostra il suo ritardo
come **Rilevato dopo**.

Su ogni incidente sono salvati due istanti:

- **Dichiarato** — quando il provider ha *pubblicato* l'incidente, secondo il
  suo orologio. Conta solo un timestamp di pubblicazione: `created_at` di
  Statuspage, `created` di Google Cloud, `created_at` di Cachet,
  `date_created` di Slack, `createdDate` di Uptime Kuma. Una pagina che pubblica
  solo quando un incidente è *iniziato* (Instatus, Uptime.com, Better Stack,
  AWS, Azure, RSS) non ha un istante dichiarato, perché un incidente viene
  spesso retrodatato — "degradato dalle 09:00", pubblicato alle 09:40 — e
  misurare dalle 09:00 addebiterebbe a IsItDown i quaranta minuti che il
  provider ha impiegato per dire qualcosa.
- **Visto per la prima volta** — il poll che lo ha riportato per primo. Resta
  vuoto quando quel poll era la primissima lettura del provider: un incidente
  già aperto il giorno in cui la pagina viene aggiunta precede l'osservazione,
  non è stato rilevato in ritardo.

Un incidente a cui manca uno dei due resta fuori dai numeri, non viene mai
contato come zero — così una pagina che non pubblica un istante di creazione
non mostra alcun dato di rilevamento. Un orologio del provider avanti rispetto
al nostro si legge come rilevamento istantaneo, non come ritardo negativo. Il
tempo in cui IsItDown stesso non era in esecuzione conta contro di lui: un
incidente dichiarato mentre il container era fermo è stato rilevato in
ritardo, e il numero lo dice.

Il ritardo è fino alla prima *lettura*, non alla prima *notifica*. Quiet hours,
routing e digest decidono quando — o se — l'operatore viene avvisato, e
includerli nel numero gli farebbe misurare la policy invece del rilevamento.
È il numero da guardare prima di accorciare `POLL_INTERVAL_MINUTES`: se la
mediana è già di un minuto, una cadenza più rapida guadagna poco. Quanto ottiene
ogni adapter sul catalogo pubblico è misurato in
[15. Ritardo di rilevamento](detection.it.md).

### 7.9 Stato sospetto

Una status page dice ciò che il provider ammette. Quando una sonda che la
verifica (`crossChecks`, §7.3) misura un problema mentre la pagina dice ancora
operativo e non ammette nulla, IsItDown tiene una seconda lettura, più debole:
un **sospetto**. È ciò che fa scattare l'avviso di disservizio silenzioso, e
dalla roadmap 1.3 viene anche conservato e mostrato, invece di vivere solo in
quel messaggio.

Chi accusa non dev'essere per forza una sonda. Dalla roadmap 1.4 una lettura di
posta (`imap`, [configurazione §3.5](configuration.it.md#ladapter-imap--le-email-del-vendor))
con `crossChecks` fa lo stesso lavoro dall'altra direzione: il supporto del
vendor ha scritto ai clienti di un problema che la sua pagina non ha ammesso. Il
sospetto, l'avviso e il tratteggio sono gli stessi; la nota è l'oggetto
dell'email.

| | Dichiarato | Sospetto |
| --- | --- | --- |
| Fonte | La pagina del provider | Una lettura della sonda che la pagina contraddice |
| Salvato come | `overallStatus`, campioni, incidenti | Un elenco di sospetti accanto allo stato del provider, uno per sonda che lo accusa |
| Conta per uptime, storico, titolo | Sì | No |
| Disegnato come | Colore di stato pieno | Il colore dello stato misurato, tratteggiato a 45°, bordo tratteggiato |

Un sospetto si apre al ciclo in cui la sonda per prima non concorda, mantiene
l'ora di inizio finché il disaccordo dura, e si chiude appena i due concordano —
la sonda si riprende o la pagina ammette qualcosa. È persistito (in SQLite, o
nel file di stato dell'edizione Light), quindi un riavvio non dimentica un
disaccordo aperto né lo annuncia una seconda volta. Quando la pagina stessa
ammette un problema, la sua parola è la notizia e il sospetto non viene più
mostrato, anche prima che la sonda venga riletta.

Sulla dashboard un provider sospetto è disegnato nel colore di ciò che la sonda
ha misurato, tratteggiato, con un tooltip che indica la sonda, la sua nota e da
quanto dura il disaccordo. La Panoramica tiene il titolo sulla parola del
provider ed elenca i provider sospetti su una riga a sé; la pagina del provider
ha un badge **Sospetto** e dice, affiancati, cosa riporta la pagina e cosa ha
misurato la sonda. Il tratteggio a 45° è volutamente diverso da quello a 135°
della copertura (§7.6): uno dice "l'abbiamo visto, loro non l'hanno detto",
l'altro "non stavamo osservando".

Quando l'operatore ha dichiarato la sonda come riferimento per quel provider
(`authority: observed`, §7.7), non c'è nulla di non confermato da segnalare: la
lettura della sonda è disegnata a colore pieno e conta come fuori linea come
qualunque interruzione dichiarata. I gruppi di provider
([3.10](configuration.it.md#310-gruppi-di-provider--il-mio-stack)) restano
composti solo dallo stato dichiarato.

### 7.10 Outpost e consenso

Con degli outpost configurati ([Docker §4.7](docker.it.md#47-outpost--un-secondo-punto-di-vista-per-le-sonde)),
la lettura di una sonda è un voto anziché un verdetto. A ogni ciclo il poller
invia la sonda a ogni outpost nello stesso momento in cui prende la propria
lettura, così un outpost non costa al provider tempo in più, poi tiene la
**severità peggiore che una maggioranza stretta vede come almeno così grave**:

| Voti | Cosa serve per essere "down" |
| --- | --- |
| Solo questo container | La sua lettura, come senza outpost |
| Questo container + 1 outpost | Entrambi: un outpost può porre il veto su un "down" locale, mai inventarne uno |
| Questo container + 2 outpost | Due qualsiasi dei tre |

Vota solo un punto che ha visto qualcosa. Un outpost che non ha risposto si
astiene, e così una lettura `unknown`; un `unknown` locale non viene mai
ribaltato dai soli outpost. La lettura locale mantiene i suoi retry; quella di
un outpost è un solo tentativo, così un outpost lento non può trattenere un
provider oltre la sua cadenza.

Ciò che viene salvato è la lettura decisa, quindi notifiche, flap damping,
cross-check e uptime vedono uno stato per poll esattamente come prima. Quando il
voto ribalta la lettura locale, o un outpost dissente o tace, la nota
diagnostica del provider lo dice — `connection refused … — overruled by the
outposts: here major_outage, vps-1 operational, vps-2 operational`. Una sonda
ribaltata a operational perde anche il segno "non ha mai risposto", così un
target che ha risposto agli outpost non conta nel controllo "sembra la nostra
rete" (§7.3).

### 7.11 Letture sospette

Un adapter che smette di leggere una pagina raramente fallisce in modo
rumoroso. Uno scraper il cui selettore non combacia più legge "operational" per
sempre; un parser che si è perso in una pagina cambiata di forma legge meno
componenti di quelli che leggeva. Entrambi sembrano in tutto un provider
tranquillo. Dalla roadmap 1.8 IsItDown tiene, per ogni provider letto da un
adapter di pagina (mai una sonda — un servizio che resta su non è un parser
diventato cieco), un piccolo registro di come si comporta la sua lettura, e la
segnala come **sospetta** quando smette di sembrare viva:

| Verdetto | Quando |
| --- | --- |
| `unchanged` | La pagina è cambiata almeno tre volte prima, e ora è ferma da almeno una settimana e da tre volte il periodo più lungo in cui sia mai rimasta ferma |
| `shrunk` | La lettura porta meno della metà dei componenti selezionati che portava un tempo |

Il metro è lo storico del provider stesso, non un numero fisso di giorni: un
mese senza cambiamenti è allarmante su una pagina che si muove ogni pochi
giorni e normale su una che ha avuto due incidenti in un anno. Un intervallo di
più di un giorno fra due letture — il container fermo, o la pagina che non si
lasciava leggere — fa ripartire l'orologio, perché i giorni in cui nessuno
guardava non sono giorni in cui la pagina è rimasta ferma. Un insieme di
componenti più piccolo che dura un mese viene preso come il provider che li ha
ritirati, e il verdetto si azzera.

Il segnale non cambia nient'altro. La lettura resta quella che l'adapter ha
letto, uptime e notifiche proseguono come prima, e nessun messaggio viene
inviato: è un dubbio sulla vista di IsItDown, non una notizia sul provider. Il
log lo dice una volta, quando comincia (`a provider's reading has stopped
looking alive`); l'edizione UI mostra un badge **Lettura sospetta** sulla card e
sulla pagina del provider, con un tooltip che dice quale verdetto e da quando, e
`/status` lo porta come `stale`. Il registro è salvato accanto allo stato del
provider (SQLite, o il file di stato dell'edizione Light), così un restart
conserva i giorni di indizi che sono serviti a costruirlo.

### 7.12 Incidenti modificati dopo la risoluzione

Le status page riscrivono in silenzio gli incidenti risolti — la durata si
accorcia, l'impatto scende di un gradino — e la storia che un provider mostra il
trimestre dopo è più clemente di quella che mostrava quel giorno. Dalla roadmap
1.11 l'edizione UI rilegge lo storico degli incidenti di ogni provider abilitato
ogni sei ore (e una volta all'avvio), per ogni adapter che ne ha uno, e conserva
la **prima versione** di ogni incidente risolto che legge: impatto, inizio e
fine. Ogni lettura successiva viene confrontata con quella prima versione, mai
con l'ultima, così un provider che modifica due volte mostra entrambe le
modifiche misurate da dove era partito.

Il primo impatto è quello già registrato — l'impatto visto l'ultima volta dal
vivo mentre l'incidente era aperto, o quello letto dal backfill — perché la
riscrittura più comune in assoluto è un declassamento fatto alla risoluzione, e
sarebbe invisibile rispetto a uno storico già modificato. Gli orari non si
possono prendere così: quelli di una riga dal vivo sono i nostri poll, non i
timestamp del provider. Un incidente ancora aperto, nello storico o nella nostra
lettura, viene lasciato stare; lo stesso istante scritto con un altro fuso, un
timestamp illeggibile e un impatto vuoto non sono modifiche. Il titolo non viene
confrontato affatto — un titolo riformulato è un refuso corretto molto più
spesso che qualcosa di nascosto.

Una modifica viene registrata una volta sola, con il momento in cui IsItDown
l'ha notata (nessuna pagina dice quando è stata fatta). Non manda messaggi: una
modifica all'incidente del mese scorso è un indizio sulla pagina, non una
notizia per cui svegliare qualcuno. Compare invece nella pagina dell'incidente,
come riquadro **Modificato dopo la risoluzione** — *Impatto cambiato: Grave →
Minore*, *Fine spostata: …* — e come quarto asse della scheda di accuratezza
della status page (roadmap 8.1): quanti degli incidenti della pagina
risolti nella finestra sono stati modificati in seguito, su quanti ne sono stati
riletti. Una pagina senza storico non rilegge nulla, e lo dice invece di
dichiarare "0 su 0". Entrambe le tabelle seguono la finestra di conservazione
come gli incidenti che descrivono.
