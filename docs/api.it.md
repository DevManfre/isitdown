[← README](../README.it.md)

## 6. API HTTP

Solo edizione UI. Ogni risposta è JSON, errori compresi
(`{ "error": { "message": "..." } }`): una fetch dal browser che si ritrova una pagina
HTML di errore segnala un errore di parsing invece del problema vero.

Senza autenticazione per impostazione predefinita: questa è una dashboard per un
solo operatore, legata alla macchina su cui gira. Impostare `API_TOKEN` attiva un
unico token bearer di sola lettura — `GET` e `HEAD` da qualunque host, tutto il
resto rifiutato, `/health` e `/ready` mai protette. I token nominati con scope
(`read`, `annotations:write`, `mute`, `push`, `admin`) si creano su
`/config/tokens` qui sotto, e creare il primo accende lo stesso controllo
(roadmap 9.11); ogni operazione del [documento OpenAPI](#61-il-documento-openapi)
nomina il suo scope come `x-required-scope`. Vedi
[3.12](configuration.it.md#312-raggiungere-lapi-da-un-altro-host).

Una scrittura il cui `Origin` del browser non è l'host della dashboard viene
rifiutata con `403`, così come una il cui `Host` non è `localhost`, un indirizzo IP
o un nome elencato in `ALLOWED_HOSTS` (hostname extra, separati da virgola, con cui
la dashboard può essere servita, ad es. il nome di un reverse proxy). Le richieste
senza `Origin` (curl, script) e le rotte `/push/`, `/heartbeat/` e `/public` non
sono toccate.

Una risposta a una `GET` da un kilobyte in su viene compressa con brotli o gzip,
quello che `Accept-Encoding` preferisce, file della dashboard compresi; lo stream
degli eventi ([§6.5](#65-aggiornamenti-live)) mai (roadmap 8.3). Ogni lettura
JSON porta un `ETag`, e a una richiesta ripetuta con `If-None-Match` risponde `304`
senza body. Su `/status` l'`ETag` copre tutto tranne `serverNow`, quindi resta lo
stesso per un intero ciclo di polling; l'orologio del server viaggia anche in
`X-Server-Now`, perché un `304` restituisce al client il `serverNow` della sua cache.

L'outpost (nell'immagine Light) è un server a parte, molto più piccolo: `POST /probe`, dietro `Authorization: Bearer $OUTPOST_TOKEN`, esegue una sonda che il poller gli manda e risponde `{ status, note? }`; `GET /health` risponde `{ ok: true }`. Rifiuta un adapter di status page (`400`) — vedi [Docker §4.7](docker.it.md#47-outpost--un-secondo-punto-di-vista-per-le-sonde).

| Metodo | Percorso | Scopo |
|---|---|---|
| `GET` | `/health` | Liveness, e nient'altro: il processo risponde. `{ status, providers, lastCycleAt, backfilling }`. `lastCycleAt` è `null` finché il primo ciclo non è andato: è lì che si legge "ha già fatto polling", visto che `/ready` non lo aspetta. `backfilling` è `true` mentre lo storico viene ricostruito ([§6.3](#63-backfill-dello-storico)). Non fallisce mai perché un provider è irraggiungibile. |
| `GET` | `/ready` | Readiness: se il polling sta funzionando. `200` con `{ status: "ready", providers, failed, lastCycleAt, ageSeconds, staleAfterSeconds }`, oppure `503` con la stessa forma più `reason` — l'ultimo ciclo è più vecchio di tre intervalli di polling (o nessuno è andato a termine tre intervalli dopo l'avvio), o in esso ogni provider ha fallito. Un'istanza appena avviata è pronta prima del suo primo ciclo, con `lastCycleAt: null`: il primo ciclo aspetta lo sfasamento per provider, e una sonda che contava quei secondi riavviava il container. È ciò che interroga l'healthcheck del container. |
| `GET` | `/status` | Stato corrente di ogni provider, più ultimo e prossimo poll, più `maintenance: { active, upcoming }` — le finestre in corso adesso e quelle il cui `startsAt` è ancora nel futuro; una finestra già terminata ma ancora presente nel payload salvato non compare in nessuna delle due liste. Pura lettura dal database — si può interrogare ogni 30s, come fa la dashboard. Non raggiunge mai l'upstream. Porta anche `groups` — una voce per gruppo di provider con lo stato derivato, i membri e i membri colpiti (roadmap 2.6, §3.10). Ogni provider porta anche `suspected` — roadmap 1.3: `{ status, probeId, since, note? }` mentre una sonda che lo verifica misura un problema che la pagina non ammette (la pagina dice ancora operativo, senza incidenti aperti), altrimenti `null`. Sta accanto a `overallStatus`, mai al suo posto: uptime, storico e ogni conteggio restano sulla parola della pagina. E `stale` — roadmap 1.8: `{ reason, since, longestStillMs?, components?, expected? }` quando la lettura ha smesso di sembrare viva (`unchanged`: una pagina che si muoveva è ferma da molto più a lungo che mai; `shrunk`: meno della metà dei componenti selezionati che aveva), altrimenti `null` — vedi [Come funziona §7.11](how-it-works.it.md#711-letture-sospette). Ogni provider dice anche se l'operatore lo ha messo tra i preferiti, come `favorite` (roadmap 5.14, [3.30](configuration.it.md#330-provider-preferiti)) — sempre presente, `false` se no. E `backfilling` al livello più alto, `true` mentre lo storico viene ricostruito ([§6.3](#63-backfill-dello-storico)). |
| `GET` | `/sla` | Obiettivi mensili e budget di errore — roadmap 4.13. `{ month, providers: [{ providerId, target, uptime, budgetMinutes, spentMinutes, remainingMinutes, burnRate, projectedUptime, willMiss, elapsedMinutes, monthMinutes, measuredMinutes }] }`. Una voce per ogni provider che porta un obiettivo; quelli senza sono assenti invece di essere riportati al 100%. `uptime`, `burnRate` e `projectedUptime` sono `null` per un mese in cui non è stato misurato nulla — che non è 0%. Vedi [3.13](configuration.it.md#313-obiettivi-sla-e-budget-di-errore). |
| `GET` | `/search` | Una ricerca testuale su titoli degli incidenti, note dell'operatore sugli incidenti e annotazioni — roadmap 4.15. `?q=` (senza distinzione tra maiuscole e minuscole, almeno due caratteri); risponde `{ query, incidents, notes, annotations }`, al massimo otto per gruppo, dal più recente, solo per i provider abilitati. Un testo più corto risponde con tre liste vuote invece di ogni riga. Una nota porta `incidentName` (null quando la riga dell'incidente non c'è più). I nomi dei componenti non si cercano qui: la palette dei comandi li confronta con lo stato che ha già. |
| `GET` | `/history/latency` | Percentili del tempo di risposta di un provider — roadmap 4.14. `?provider=` (obbligatorio) e `?range=24h\|7d\|30d` (predefinito `7d`); risponde `{ provider, range, slowMs, summary: { p50, p95, samples, overSlow } \| null, points: [{ at, p50, p95, samples }] }`. `slowMs` è la soglia del provider stesso ed è `null` se non ne dichiara una (allora anche `overSlow` è `null`). I percentili sono nearest-rank sulle letture grezze; un campione senza lettura è escluso e un intervallo senza letture è assente, non 0. `400` per un altro range, `404` per un provider sconosciuto. |
| `GET` | `/history/components?provider=&days=` | Storico giornaliero per componente di un provider: `{ provider, days, components }`. `provider` è obbligatorio e `days` accetta `7`, `30` o `90`, come `/history`; un `provider` mancante o un altro `days` è un `400`, un provider sconosciuto un `404`. |
| `GET` | `/map` | I punti della mappa geografica: `{ points: [{ providerId, providerName, componentId, name, lat, lon, status, source }], unlocated: [{ providerId, providerName, count }], generatedAt }`, solo per i provider abilitati. `unlocated` conta i componenti che non è stato possibile collocare; `generatedAt` è l'osservazione *più vecchia* dello snapshot, così un provider datato non si nasconde dietro uno fresco. |
| `GET` | `/trust?days=` | Quanto da vicino ogni status page sotto verifica incrociata ha seguito ciò che una sonda ha osservato — roadmap 8.1. Una scheda per ogni sonda che nomina una pagina in `crossChecks`: `{ days, windows, cards: [{ key, pair, counted, delay, coverage, never, afterRecovery, excluded, resolutionMinutes, revisions }] }`. Assi separati, mai un punteggio unico. `revisions` è `{ revised, resolved }` — quanti degli incidenti della pagina risolti nella finestra sono stati modificati in seguito, su quanti ne sono stati riletti (roadmap 1.11); non è costruito dagli episodi, quindi c'è anche sotto la soglia. `days` accetta `30`, `90` o `365` e ricade su 90. Una scheda la cui finestra contiene meno di dieci episodi contati porta `{ counted, floor }` e nient'altro — gli assi sono assenti, non azzerati. Una flotta senza sonde risponde `cards: []`, e il dashboard non mostra alcuna sezione. |
| `GET` | `/trust/:key/episodes?days=` | Ogni disaccordo dietro una scheda, dal più recente, con chiave `<sonda>-><pagina>` oppure `<sonda>-><pagina>#<componente>`. Gli episodi esclusi sono inclusi con il loro motivo (`maintenance`, `fleet_blind`): sono il modo di verificare i conteggi di esclusione della scheda. `404` su una coppia che nessuno verifica in modo incrociato. |
| `GET` | `/history/calendar?provider=` | Un anno di celle giornaliere per un provider — roadmap 5.20. `{ providerId, days, cells: [{ day, status, uptime }], uptime, measuredDays }`, dalla più vecchia, con i buchi riempiti: un giorno non campionato è `unknown` con `uptime: null`, mai `0`. La finestra è fissa a 365 giorni ed è dichiarata nella risposta, quindi non accetta `days`. `404` su un provider sconosciuto. |
| `GET` | `/history/compare?from=&to=&basis=&provider=` | Un periodo accanto allo stesso di un anno prima — roadmap 6.2, [3.32](configuration.it.md#332-riepiloghi-giornalieri--ciò-che-la-retention-conserva). `basis` è obbligatorio: `date` abbina le date di calendario, `weekday` torna indietro di 52 settimane. `{ basis, current, previous, fleetDelta }`, i due periodi come report di intervallo e la differenza in punti percentuali (`null` se uno dei due non ha misurato nulla). `400` per un basis mancante o un `from`/`to` a metà, `404` per un provider sconosciuto. |
| `GET` | `/history?provider=&days=` | Bucket giornalieri pre-aggregati, uptime a 7/30/90 giorni, colonne dei mesi. `days` accetta `7`, `30` o `90`; altro è un 400 che li elenca. Senza `provider`, un riepilogo su tutti. Ogni provider porta anche `detectionDelay` — `{ medianMinutes, worstMinutes, measured }` sugli incidenti della finestra, `null` quando nessuno è misurabile (vedi [7.8](how-it-works.it.md#78-quanto-velocemente-viene-rilevato-un-incidente)). |
| `GET` | `/history?provider=&from=&to=` | Lo stesso payload su un intervallo arbitrario (roadmap 5.5), `YYYY-MM-DD` ed estremi inclusi — è ciò che chiede la pillola **Personalizzato** della vista Storico. I due viaggiano insieme: uno solo è un 400, come una coppia invertita o un intervallo più largo di 366 giorni. Un intervallo finito nel passato legge i campioni che contiene, non gli ultimi N giorni. Gli incidenti dentro un intervallo sono quelli che erano *in corso*, mentre le finestre fisse continuano a contare quelli *iniziati* al loro interno. |
| `GET` | `/notifications/preview?kind=` | Cosa direbbe ogni canale configurato su una transizione finta — roadmap 14.1. `{ kind, provider, channels: [{ channel, enabled, locale, templated, text, parts: { heading, detail, url } }] }`. Non invia e non registra nulla: rende dalle stesse due funzioni pure con cui ogni notifier costruisce il proprio corpo, quindi non può divergere da un invio reale senza che divergano anche i notifier. `text` è il messaggio intero, byte per byte, per un canale che posta testo; è `null` per uno che assembla una struttura propria (un messaggio block kit di Slack, una adaptive card di Teams, un evento PagerDuty), e `parts` è ciò da cui quel canale parte — deliberatamente non un mock-up della struttura, che sarebbe il disegno del messaggio e non il messaggio, e a cui si crederebbe una volta divergente. I canali disattivi sono inclusi: configurare un canale è esattamente il momento in cui non è ancora attivo. `kind` è uno tra `status_change`, `incident_opened`, `incident_resolved`, `maintenance_started`, `maintenance_upcoming`, `monitoring_degraded`, `silent_outage`, `slow_status_page`, `channel_failing`. |
| `GET` | `/reliability?days=` | MTTR, MTBF e disservizio più lungo per provider, più gli incidenti per giorno della settimana e ora — roadmap 12.2 e 12.3, su righe che il poller ha già scritto. `{ days, providers: [{ providerId, incidents, mttrMinutes, resolved, mtbfMinutes, longestOutageMinutes, downtimeMinutes, previousIncidents }], byWeekdayHour }`. `mttrMinutes` media solo gli incidenti davvero risolti — uno aperto resta fuori invece di essere misurato fino ad adesso, cosa che riporterebbe come pessimo un provider in pieno disservizio per poi migliorarne la cifra appena il disservizio finisce — e `resolved` è la numerosità di quella media. `mtbfMinutes` è `null` sotto i due incidenti: uno solo non ha nulla in mezzo a cui stare. Ogni cifra è `null` e non `0` quando la finestra non può rispondere. `byWeekdayHour` è `[giorno][ora]`, lunedì per primo, nel fuso dell'operatore, contato per quando un incidente è *iniziato*. I provider sono dal peggiore, per minuti di disservizio. `forecast` (roadmap 6.7) è `{ basisDays, incidents, perWeek, probability }`: la probabilità, in percentuale intera e mai oltre 99, di almeno un incidente nei prossimi 7 giorni come `1 − e^(−ritmo × 7)`, con il ritmo preso sugli ultimi 90 giorni qualunque `days` si chieda — `null` finché il provider non è osservato da 90 giorni. |
| `GET` | `/reliability/words?days=` | Cosa continua a rompersi (roadmap 6.9): `{ days, incidents, words, phrases, components }`. `words` e `phrases` sono termini dai titoli degli incidenti iniziati nella finestra, ciascuno `{ term, incidents, providers }` e contato una volta per incidente; una frase è una sequenza di due o tre parole vista in almeno due incidenti, e una più corta che compare solo dentro una più lunga viene scartata. `components` è `[{ providerId, componentId, name, badDays }]`, i componenti selezionati per giorni non operativi, il peggiore per primo. Solo titoli — il testo degli aggiornamenti non viene salvato. |
| `GET` | `/coincidence?days=` | Coppie di provider i cui incidenti si sovrappongono molto più del caso — roadmap 2.10, su righe che il poller ha già scritto. `{ days, pairs: [{ providerId, otherId, together, incidents, rate, lift, declared }] }`. Non è un'affermazione causale: è una shortlist di coppie per cui vale la pena dichiarare un `dependsOn` (roadmap 2.9). `providerId` è quello con meno incidenti, e `together` dei suoi `incidents` si sono sovrapposti a uno di `otherId` ("7 su 9"). `lift` è `rate` diviso la quota di finestra in cui `otherId` era a sua volta aperto, perciò un provider sempre giù, che si sovrappone a tutto, vale circa 1 e non compare. Una coppia ha bisogno di almeno 3 sovrapposizioni e un lift di 3. `declared` è `true` quando uno dei due nomina già l'altro. Dal lift più alto. |
| `GET` | `/annotations?days=&from=&to=&provider=` | I marcatori dell'operatore sulla timeline, su una finestra — roadmap 12.1. `{ annotations: [{ id, at, label, colour, providerId, createdAt, createdBy }] }`, dal più vecchio. `createdBy` è il nome che un reverse proxy fidato ha mandato quando il marcatore è stato creato (`TRUSTED_PROXY`, roadmap 9.3), `null` senza. La finestra si chiede esattamente come la chiede `/history`. `provider` **allarga** invece di restringere: restituisce i marcatori di quel provider *e* quelli di flotta, perché un deploy che ha rotto la pagina di un provider è proprio il marcatore che si vuole sul suo grafico. |
| `POST` | `/annotations` | Scrive un marcatore, `{ at, label, colour, providerId? }`. `at` è un timestamp ISO, `label` da 1 a 120 caratteri, `colour` uno tra `accent`, `warn`, `danger`, `neutral` — nomi di token, mai un valore esadecimale, così un marcatore resta leggibile in entrambi i temi. Omettere `providerId` significa l'intera flotta, che è ciò che un deploy di solito è; indicare un provider sconosciuto è un `404`. Risponde con il marcatore salvato, con `createdBy` preso dal proxy fidato quando c'è. Collegare qui la pipeline di deploy è una riga di CI, e trasforma "è colpa della nostra release o della loro?" in un'occhiata. |
| `DELETE` | `/annotations/:id` | Ne rimuove uno. `204` se riuscito, `404` su un id che non c'è — un id vecchio non è mai un no-op silenzioso. |
| `GET` | `/incidents?provider=&state=&q=&days=&page=&pageSize=` | Una pagina della lista incidenti: `{ active, page: { items, page, pageSize, total }, counts: { all, active, resolved } }`. `state` è `all` (default), `active` o `resolved`; `q` cerca nei nomi degli incidenti, senza distinguere maiuscole, e `days` tiene solo gli incidenti iniziati entro quella finestra (entrambi restringono la pagina **e** i conteggi); `pageSize` vale 20 di default, massimo 100. Un `page`, `pageSize`, `state`, `q` o `days` senza senso ricade sulla prima pagina di tutto invece di dare 400. `counts` porta tutti e tre gli stati qualunque sia il filtro, e `active` è la lista degli aperti che la card in evidenza della dashboard mostra su ogni pagina — fuori dalla ricerca, così la card non può sparire mentre l'operatore digita. |
| `GET` | `/incidents/timeline` | Ogni incidente in corso in un qualsiasi momento di una finestra, per il Gantt della dashboard — roadmap 4.12. `?days=7\|30\|90` (predefinito `30`); risponde `{ days, incidents: [{ providerId, incidentId, name, impact, startedAt, resolvedAt }] }`, senza paginazione (tetto 5000), solo provider abilitati. Un incidente iniziato prima della finestra e ancora aperto al suo interno è incluso. |
| `GET` | `/incidents/:providerId/:incidentId` | Dettaglio: l'incidente, la cronologia osservata, il log di ciò che è stato inviato su questo incidente, dal suo inizio fino a qualche minuto dopo la fine, non gli ultimi invii della flotta, gli altri incidenti aperti del provider, fino agli ultimi 500 poll (la pagina disegna la striscia dai 24 più recenti e la forma dell'incidente nel tempo da tutti), le note dell'operatore su di esso (roadmap 5.3), e `revisions` — ogni campo che il provider ha modificato dopo averlo risolto, `[{ field, before, after, observedAt }]` con `field` uno tra `impact`, `started_at`, `resolved_at` (roadmap 1.11). L'incidente porta `declaredAt` e `firstSeenAt` quando sono noti — roadmap 1.1, i due estremi del suo ritardo di rilevamento, e `cost` — l'incidente valutato all'`outageCostPerHour` del provider (roadmap 6.3), `null` se non c'è. |
| `POST` | `/incidents/:providerId/:incidentId/summary` | Un riassunto in parole semplici degli aggiornamenti del provider — roadmap 6.10, [3.36](configuration.it.md#336-riassunti-degli-incidenti--impostazioni--implementazione-ai). Body `{ locale? }`. `{ summary, model, updates, generatedAt }`; non si salva nulla. `409` finché l'AI è spenta o manca la chiave o la CLI, `422` quando il provider non ha pubblicato aggiornamenti, `502` quando la sua pagina o il modello non rispondono; l'errore porta un `code` (`not-configured`, `no-key`, `no-cli`, `refused`, `failed`, `updates`, `no-updates`). |
| `GET` | `/incidents/:providerId/:incidentId/postmortem.md` | L'incidente come postmortem Markdown — roadmap 6.4, [3.34](configuration.it.md#334-lesportazione-postmortem): durata, costo, una timeline UTC di osservazioni, modifiche del provider, notifiche, note e annotazioni, e i provider sovrapposti con un grafico Mermaid. Funziona anche su un incidente aperto. `404` per un incidente sconosciuto. |
| `POST` | `/incidents/:providerId/:incidentId/notes` | Scrive una nota, `{ body }`, da 1 a 2000 caratteri. L'incidente deve esistere, così un refuso in un URL non accumula in silenzio note che non riguardano nulla. Risponde con la nota salvata. |
| `DELETE` | `/incidents/:providerId/:incidentId/notes/:id` | Ne rimuove una. Legata all'incidente su cui è stata scritta: lo stesso id indirizzato tramite un altro incidente è un `404`, non una corrispondenza. |
| `PUT` `DELETE` | `/incidents/:providerId/:incidentId/follow` | Segue un incidente aperto, o smette — roadmap 3.6, [3.22](configuration.it.md#322-seguire-un-singolo-incidente). Finché è seguito, ogni aggiornamento raggiunge ogni canale attivo finché non si risolve, qualunque cosa dicano le regole di instradamento; le ore di silenzio valgono comunque. Risponde `{ followed }`; il dettaglio sopra porta lo stesso `followed`. Un incidente risolto è `409`, uno sconosciuto `404`; `DELETE` è idempotente. |
| `GET` | `/export/incidents.csv?provider=&state=&q=&days=` | Il risultato della ricerca incidenti come download — gli stessi filtri di `/incidents`, senza paginazione: `provider_id,incident_id,name,impact,status,started_at,updated_at,resolved_at`. RFC 4180, così un nome con virgola, virgolette o ritorno a capo resta un solo campo. Limite di 20 000 righe; un export che lo raggiunge risponde con `X-IsItDown-Truncated: true` invece di sembrare completo. |
| `GET` | `/export/incidents.json?provider=&state=&q=&days=` | Le stesse righe come `{ generatedAt, filter, count, truncated, incidents }` — `filter` riporta con quali filtri l'export è stato preso, così un file ritrovato dopo dice ancora cosa contiene. |
| `GET` | `/export/history.csv?provider=&days=` | Storico di uptime, una riga per provider per giorno: `provider_id,day,worst_status,uptime_pct`. `days` accetta `7`, `30` o `90`, come `/history`; `provider` restringe a uno (`404` se l'id è sconosciuto), e senza di esso ogni provider attivo. |
| `GET` | `/export/history.json?provider=&days=` | **Deprecata**, rimossa nella 3.0 ([Deprecazioni](deprecations.it.md)). La stessa finestra come `{ generatedAt, days, providers }`, con per ogni provider i bucket, la serie giornaliera e le percentuali della finestra da cui sono disegnati i grafici. |
| `GET` | `/export/trust.csv?days=` | **Deprecata**, rimossa nella 3.0 ([Deprecazioni](deprecations.it.md)). Una riga per episodio di fiducia, con la coppia ripetuta su ognuna: `probe_id,page_id,component_id,probe_down_at,probe_up_at,page_admitted_at,outcome,excluded,delay_minutes,observed_minutes,admitted_minutes,resolution_minutes`. |
| `GET` | `/export/trust.json?days=` | **Deprecata**, rimossa nella 3.0 ([Deprecazioni](deprecations.it.md)). Le schede con i loro episodi, come `{ generatedAt, days, vantagePoint, pairs }`. Porta con sé cosa ha escluso e perché, la barra d'errore imposta dalla cadenza di poll, e il fatto che tutto è stato visto da un solo container su una sola rete — questo è l'export che finisce citato contro un provider, e una mediana senza barra d'errore si legge come una misura invece che come un'osservazione. |
| `GET` | `/export/monthly.md?month=` | Un mese di calendario scritto in Markdown (roadmap 4.7): uptime, downtime, numero di incidenti e giorno peggiore per provider, la cifra complessiva, e ogni incidente aperto in un qualsiasi momento del mese. `month` è `YYYY-MM` e per default è quello corrente; un mese ancora in corso viene riportato fino a oggi e lo dice nel documento invece di essere rifiutato. Un provider senza campioni in quel mese legge `—`, mai `0%`. |
| `GET` | `/export/monthly.html?month=` | Lo stesso mese come un'unica pagina HTML autonoma (roadmap 6.6): stesse cifre e stesso ordine del Markdown, più una barra di uptime per provider e una striscia giorno per giorno, disegnate in SVG inline. Servita inline e non come download, con stili di stampa e senza nulla scaricato dalla rete — aprila e usa *Stampa → Salva come PDF* del browser per allegarla a una mail. |
| `GET` | `/export/sla-evidence.md?provider=&month=` | Il mese di un provider come prova per una richiesta di credito SLA (roadmap 6.5): uptime promesso e misurato, il downtime che l'impegno consente contro quello misurato, ogni finestra di downtime al singolo poll (UTC, ricostruita dai campioni grezzi) con accanto i riferimenti agli incidenti del provider, e gli incidenti del provider nel mese. Dice chiaramente se il mese è sotto il target. I poll già accorpati dalla retention vengono contati come mancanti, non letti come uptime. `409` se il provider non ha `slaTarget`, `404` per un provider sconosciuto; `month` come sopra. La card del budget di errore nella dashboard la collega quando il mese in corso è sotto il target. |
| `GET` | `/export/sla-evidence.json?provider=&month=` | **Deprecata**, rimossa nella 3.0 ([Deprecazioni](deprecations.it.md)). La stessa prova in JSON, per un sistema di ticketing o uno script. |
| `GET` | `/export/report-card.md?quarter=` | La pagella trimestrale dei fornitori (roadmap 6.8): una riga per provider con un voto A–E per disponibilità, ritardo di ammissione (dalla trust card, servono dieci outage), MTTR e numero di incidenti, mai fusi in un voto unico, poi la scala fissa usata per i voti. `quarter` è `YYYY-Qn` e di default è quello corrente; un trimestre in corso è coperto fino a oggi e segnalato, uno malformato o futuro è un `400`. |
| `GET` | `/export/report-card.json?quarter=` | **Deprecata**, rimossa nella 3.0 ([Deprecazioni](deprecations.it.md)). La stessa pagella in JSON, con la `scale` usata per i voti. |
| `GET` | `/export/gatus.yaml` | La flotta come lista di endpoint Gatus in un `config.yaml` (roadmap 17.4). Solo le sonde `http`, `tcp` e `dns` hanno un equivalente in Gatus — un adapter basato su status page è un documento da leggere, non una cosa che Gatus può verificare da sé, quindi viene saltato e conteggiato nell'header del file invece di diventare un controllo contro la sua status page. Un provider disabilitato è incluso con `enabled: false`; uno rimosso (cancellazione soft) non è incluso affatto. Anche una sonda `dns` lasciata sul resolver di sistema viene saltata: Gatus richiede un indirizzo di server esplicito da interrogare. |
| `GET` | `/feeds/incidents.xml?provider=&state=&q=&days=` | Il risultato della ricerca incidenti come feed RSS 2.0 — roadmap 4.9. Gli stessi filtri di `/incidents`, i 200 più recenti, servito inline così un reader si iscrive invece di salvare un file. Ogni item rimanda alla rotta del dashboard per quell'incidente, e il suo `guid` è la coppia `provider/incidente`, non il link. |
| `GET` | `/feeds/incidents.ics?provider=&state=&q=&days=` | Le stesse righe come file iCalendar, un `VEVENT` per incidente: inizia quando l'incidente è stato visto la prima volta e finisce quando si è risolto, oppure all'ultimo aggiornamento finché resta `TENTATIVE`. |
| `GET` | `/maintenances?provider=&days=` | Le finestre di manutenzione dichiarate — in corso, future e passate — come `{ maintenances }`. `days` limita quanto indietro nel tempo resta visibile una finestra chiusa (default 90, massimo 365); `provider` restringe a uno solo. Senza `provider`, ogni provider abilitato. Ogni riga porta anche `revision` (quante volte la finestra è cambiata da quando è stata vista) e `cancelledAt` (valorizzato quando una finestra non ancora iniziata smette di essere dichiarata). |
| `GET` | `/feeds/maintenances.ics?provider=github,cloudflare` | Le finestre di manutenzione dichiarate come file iCalendar a cui iscriversi — roadmap 7.3. Un `VEVENT` per finestra, dei provider e le tue, future e iniziate negli ultimi 30 giorni, le 200 più recenti. Lo `UID` è l'id della finestra stessa, così un calendario ridisegna una finestra spostata invece di duplicarla; `SEQUENCE` sale a ogni modifica; una finestra che il provider smette di dichiarare prima che inizi resta nel file come `STATUS:CANCELLED`. `provider` accetta un elenco separato da virgole; se manca, ogni provider abilitato. |
| `GET` | `/notifications?limit=` | Ciò che è stato inviato davvero, dal più recente. Massimo 200. |
| `GET` | `/notifications/log?state=&channel=&page=&pageSize=` | Una pagina del log invii: `{ page: { items, page, pageSize, total }, counts: { all, sent, failed } }`. `state` è `all` (default), `sent` o `failed`; `channel` restringe a un canale; `pageSize` vale 25 di default, massimo 200. Un `page`, `pageSize` o `state` senza senso ricade sui valori di default invece di dare 400. `counts` porta ogni esito qualunque sia il filtro. Ogni elemento porta `attempts`: un invio fallito con più di uno è una notifica non recapitata. |
| `GET` | `/notifications/:id/replay` | Perché ho ricevuto questo avviso? (roadmap 5.12, [3.31](configuration.it.md#331-perché-ho-ricevuto-questo-avviso)) L'`id` è quello della riga del log invii, restituito da `/notifications/log`. Le letture salvate del provider vengono rifatte passare dal diff engine, dal flap damping, dall'instradamento e dalle ore di silenzio veri, e la risposta è `{ notification, replayedWith, replayable, available, reproduced, previous, trigger, path }`, dove `path` sono le decisioni in ordine. Rifà con le impostazioni in vigore **adesso** (`replayedWith: "current-settings"`): `reproduced: false` dice che non produrrebbero quell'avviso, `available: false` che le letture sono state eliminate, `replayable: false` che è un report o un canale che fallisce. Non invia e non registra nulla. `400` per un id che non è un intero positivo, `404` per una riga che non esiste. |
| `GET` | `/config` | Servizi, impostazioni di polling (`adaptivePolling`, `adaptiveIntervalMinutes` e `calmCeilingMinutes` compresi), `retention`, `delivery` (ore di silenzio, riepilogo, limite, `updateInPlace`, `maintenanceNotice` — vedi [3.8](configuration.it.md#38-politica-di-consegna--ore-di-silenzio-riepiloghi-limiti)), canali, routing, `publicPage` (`enabled`: se `PUBLIC_PAGE` è accesa, roadmap 9.12), `installMethod` (`kubernetes`, `container` o `source`: come gira l'istanza, per quanto riesce a capire, roadmap 10.14), `removed` — i provider rimossi ma ancora ripristinabili — e `managed` — ciò che appartiene al file indicato da `CONFIG_SOURCE` (roadmap 7.14): `{ source, services, channels, settings, routing, recipients, appliedAt, checkedAt, error }`, `null` quando nessun file è seguito. Ogni scrittura su qualcosa che contiene risponde `409`. Le credenziali dei canali appaiono come **nomi** di variabili con un flag `isSet`, mai come valori. |
| `GET` | `/config/export` | L'intera configurazione come un `config.yml` dell'edizione Light, come download (roadmap 4.3) — polling, consegna, servizi, instradamento e canali. Le credenziali escono come riferimenti `${VAR}`, mai come valori, e `webpush` viene saltato: una subscription del browser non ha senso in un'edizione senza browser. Il file avvia l'immagine Light così com'è. |
| `POST` | `/config/import` | Lo stesso file, riletto. Accetta lo YAML come corpo della richiesta (`text/yaml`) o come `{ yaml }`. Validato con lo schema di file dell'edizione Light prima di scrivere qualsiasi cosa, così un file sbagliato non cambia nulla; una credenziale letterale viene rifiutata. Un servizio che il file non menziona viene rimosso come lo rimuove la dashboard — soft, ripristinabile, storico intatto — e un blocco `routing` assente lascia stare le regole. Risponde `{ added, updated, removed, channels, routingRules, settings }`. |
| `POST` | `/config/import/preview` | Cosa farebbe `POST /config/import` con lo stesso corpo, senza farlo (roadmap 5.9). Rifiuta esattamente ciò che rifiuta l'import. `{ services: { added, removed, changed: [{ id, changes: [{ path, from, to }] }] }, settings: [{ path, from, to }], channels: [{ id, changes }], routing, recipients, empty }` — `routing` e `recipients` sono conteggi `{ from, to }` quando il file li sostituirebbe e `null` quando li lascia stare; `empty` è vero quando l'import non cambierebbe nulla. |
| `POST` | `/config/reconcile` | Rilegge subito il file indicato da `CONFIG_SOURCE` (roadmap 7.14, [3.2](configuration.it.md#seguire-un-configyml--config_source)). Risponde `{ changes, managed }`, con `managed` come in `GET /config`. `409` quando nessun file è seguito; `422` con il motivo quando il file non si può leggere o applicare, e allora non è cambiato niente. |
| `GET` | `/config/history` | La cronologia della configurazione (roadmap 5.7): ogni valore che una scrittura ha mosso, dal più recente, come `{ entries: [{ id, at, actor, method, route, kind, target, field, before, after, revertible }] }`. `kind` è `service`, `setting`, `channel`, `routing`, `recipients` o `credential`; un provider aggiunto o rimosso per intero ha `field: "*"`. Si filtra con `?kind=`, `?target=` e `?limit=` (1–500, predefinito 100). La traccia è derivata leggendo la configurazione prima e dopo ogni scrittura, quindi copre ogni route; si conservano le ultime 5000 voci. `actor` è il nome che il reverse proxy fidato ha mandato in `IDENTITY_HEADER` (roadmap 9.3; letto solo da un indirizzo in `TRUSTED_PROXY`), altrimenti `local`. Le credenziali compaiono solo come eventi — `set` o `cleared` — mai come valori. |
| `POST` | `/config/history/:id/revert` | Riscrive il vecchio valore di una voce. Una scrittura come le altre, quindi anche il ripristino viene registrato. `409` quando il vecchio valore non si può più scrivere (una credenziale, un provider rimosso definitivamente, un valore che lo schema ora rifiuta); `404` su un id sconosciuto. |
| `GET` | `/config/tokens` | Token API — roadmap 9.11: `{ tokens: [{ id, name, scopes, createdAt, lastUsedAt, revokedAt }] }`, dal più vecchio, revocati compresi. Mai il token, mai il suo hash. Scope `admin`. |
| `POST` | `/config/tokens` | `{ name, scopes }` → `201` con gli stessi campi più `token` (`iid_…`) — l'unica volta che viene mostrato. `name` da 1 a 80 caratteri, `scopes` almeno uno tra `read`, `annotations:write`, `mute`, `push`, `admin`. Registrato nell'audit come credenziale, senza il valore. Scope `admin`. |
| `DELETE` | `/config/tokens/:id` | Revoca un token: `204`, e dalla richiesta successiva risponde `401`. Sconosciuto o già revocato `404`. Scope `admin`. |
| `GET` | `/config/snapshots` | Gli snapshot di configurazione nominati (roadmap 5.8), dal più recente: `{ snapshots: [{ id, name, createdAt, services }] }`. |
| `POST` | `/config/snapshots` | Salva la configurazione com'è, come l'export `config.yml` conservato sotto `{ name }` (1–80 caratteri, univoco). `201` con la nuova voce, `409` se il nome è già preso. Le credenziali sono riferimenti `${VAR}`, quindi non si salva nulla di segreto; lo storico non fa mai parte di uno snapshot. |
| `GET` | `/config/snapshots/:id/preview` | Cosa cambierebbe ripristinando lo snapshot — lo stesso diff di `/config/import/preview`. |
| `POST` | `/config/snapshots/:id/restore` | Rimette lo snapshot passando dall'import del file. La configurazione che sostituisce viene prima salvata come `Before restoring <nome> <ora>`, quindi un ripristino si può annullare. `{ report, safety }`. |
| `DELETE` | `/config/snapshots/:id` | Elimina uno snapshot. |
| `GET` | `/config/backup` | L'intero database in un unico file (roadmap 4.4), preso con `VACUUM INTO` così è uno snapshot coerente e non un file letto mentre lo si scrive. Si scarica come `isitdown-<data>.db` e porta `X-IsItDown-Secrets: excluded`: le credenziali dei canali stanno in `secrets.env` accanto al database e lì restano. Anche la coppia di chiavi VAPID del web push (due righe di `settings`) resta fuori, e un ripristino conserva la coppia propria dell'istanza di destinazione. |
| `GET` | `/config/backup/schedule` | Backup programmati (roadmap 10.1): `{ cron, keep, dir, source: { cron, keep }, uploads: [{ kind, label }], nextAt, lastAttemptAt, lastOkAt, lastFile, lastError }`. `cron` è vuoto finché sono spenti; `source` è `env` per un campo che impostano `BACKUP_CRON` / `BACKUP_KEEP`. Le destinazioni di upload sono elencate per etichetta, mai con le chiavi. |
| `PUT` | `/config/backup/schedule` | `{ cron?, keep? }`. Un'espressione cron che non lo è dà 400 con il campo sbagliato; un campo impostato dall'ambiente dà 409. Risponde con la pianificazione aggiornata, il prossimo backup già armato. |
| `POST` | `/config/backup/run` | Un backup programmato subito — stessa cartella, rotazione e upload. Risponde con la pianificazione; 500 con `lastError` quando la copia è fallita. |
| `POST` | `/config/restore` | Quello stesso file, rimesso a posto. Manda i byte come `application/octet-stream`. Controllato prima che venga cancellato alcunché — la firma SQLite, le tabelle e una versione di schema che può essere più vecchia ma mai più nuova di quella che questa build legge — poi portato allo schema corrente come database a sé e copiato dentro tabella per tabella in un'unica transazione, così non serve nessun riavvio e un errore a metà lascia il database com'era. Sostituisce ogni riga che questa edizione conserva; `secrets.env` non viene toccato. Risponde `{ tables, fromSchemaVersion, schemaVersion, secretsKept }`. |
| `GET` | `/config/catalog` | Il catalogo di provider in uso (roadmap 5.11): `{ providers: [{ id, name, adapter, baseUrl, configured }] }`. Risposto dalla memoria — la lista inclusa nell'immagine o, con gli aggiornamenti del catalogo attivi (roadmap 2.2), l'ultima copia firmata scaricata in background quando è più recente; per rispondere nessuna richiesta lascia il server. `configured` segna un id già monitorato: la riga resta nel menu e lo dice, invece di sparire. La detection resta la strada per una pagina che la lista non ha. |
| `GET` | `/config/catalog/proposals` | I provider configurati la cui voce di catalogo si è spostata — roadmap 2.2. `{ proposals: [{ serviceId, name, from: { adapter, baseUrl }, to: { adapter, baseUrl } }] }`, vuoto se non è in uso un catalogo scaricato. Il server non le applica mai: accettarne una è `PATCH /config/services/:id` con `to`. |
| `POST` | `/config/catalog/proposals/:id/dismiss` | Rifiuta una proposta per il valore preciso che offre — `204`, o `404` se non ce n'è. Se il catalogo si sposta ancora, la domanda torna. |
| `POST` | `/config/discover` | I file di un progetto mappati sul catalogo in uso — roadmap 2.3, la stessa funzione di `isitdown discover`. Corpo `{ files: [{ path, content }] }`, da 1 a 50 file entro il limite di 64 kB. `{ providers: [{ entry, evidence: [{ file, found }], configured }], unmatchedHosts, files }`. Non aggiunge nulla e non scarica nulla. |
| `POST` | `/config/import/neighbour?from=` | L'export di un altro strumento di monitoraggio letto in provider proposti — roadmap 2.4, la stessa funzione di `isitdown import` ([10.3](cli.it.md#103-isitdown-import)). Il corpo è un backup di Uptime Kuma, un `config.yaml` di Gatus, un export di Statping o l'elenco dei monitor di StatusGator — come corpo di testo (fino a 256 kB), come `{ content }`, o come il JSON stesso dell'export. `from` è `uptimekuma`, `gatus`, `statping` o `statusgator`; se assente, viene rilevato. `{ tool, services: [{ source, type, kind, service, notes, configured }], skipped: [{ source, type, reason, detail }] }`, dove `kind` è `probe`, `page` o `heartbeat`. Non aggiunge nulla e non scarica nulla. |
| `POST` | `/config/services` | Aggiunge un servizio. `201`, oppure `409` su id duplicato, oppure `400` col nome del campo non valido. |
| `PATCH` | `/config/services` | Modifica più servizi insieme — roadmap 5.5. `{ ids, patch, addTags?, removeTags? }`: `patch` accetta solo i campi validi per tutta la flotta (`enabled`, `intervalMinutes`, `group`, `mutedUntil`, `tags`; `null` cancella), `addTags` / `removeTags` cambiano i tag di ciascun servizio invece di sostituirli. Tutto o niente: `404` con ogni id sconosciuto, `400` per un campo non valido per la flotta o una cadenza che l'adapter di un servizio rifiuta, e non viene scritto nulla. `{ services }` se riesce. |
| `POST` | `/config/services/detect` | Quale adapter legge la pagina all'URL `{ url }`, e la base URL che quell'adapter si aspetta: `{ adapter, baseUrl, probes }`. Prova le forme che IsItDown già legge, in ordine (`/api/v2/summary.json` di Statuspage, `/summary.json` di Instatus, `/index.json` di Better Stack, `/api/v1/components` di Cachet, `/api/status-page/default` di Uptime Kuma, l'`/ajax` di una pagina Uptime.com, poi un feed), e riconosce dall'host i quattro adapter dedicati a un solo provider senza fare alcuna richiesta. Una pagina che nessuno riconosce è un `200` con `adapter: null` e le prove tentate — solo un URL inutilizzabile dà `400`. Non registra e non notifica nulla. |
| `POST` | `/config/services/preview-components` | L'elenco dei componenti di un provider non ancora salvato, dai `{ adapter, baseUrl }` del form — ciò che mostra il selettore dei componenti. `{ supported, components }`; `supported: false` con elenco vuoto quando l'adapter non sa elencare i componenti. `400` su un adapter sconosciuto, `502` con il messaggio dell'adapter quando la pagina non si può leggere. Non registra nulla e non notifica nulla. |
| `PATCH` `DELETE` | `/config/services/:id` | Modifica, o rimozione. La rimozione è una **cancellazione morbida**: il provider esce subito dalla dashboard e dal ciclo di polling, e la risposta dice per quanto resta ripristinabile (`{ removed, removedAt, restoreUntil }`). `404` su un id sconosciuto o già rimosso. |
| `GET` | `/config/services/:id/impact` | Cosa porterebbe via una rimozione definitiva, letto prima che la conferma lo nomini: `{ samples, componentSamples, incidents, maintenances, routingRules, historyDays }`. `404` su un id sconosciuto. |
| `POST` | `/config/services/:id/restore` | Annulla una rimozione entro la finestra. Non era stato portato via nulla, quindi non si ricostruisce nulla; il buco nella cronologia dei giorni da rimosso viene ricostruito. `404` se non è un servizio rimosso. |
| `DELETE` | `/config/services/:id/permanently` | La metà distruttiva, su un percorso a sé perché non ci si arrivi per sbaglio: propaga a campioni, incidenti, manutenzioni, stato e regole di routing di quel provider. Succede comunque da sé alla scadenza della finestra di ripristino. |
| `PATCH` | `/config/settings` | Impostazioni di polling — `adaptivePolling`, `adaptiveIntervalMinutes` (1–1440) e `calmCeilingMinutes` (0–15) compresi — `retentionDays`, per quanto tempo si conserva lo storico, da 7 a 3650 giorni, e `delivery`, la politica di [3.8](configuration.it.md#38-politica-di-consegna--ore-di-silenzio-riepiloghi-limiti). La patch di `delivery` è parziale a ogni livello, così si può cambiare un campo senza riscrivere gli altri. Accanto ci sono due interruttori: `updateCheckEnabled` (roadmap 15.11a) e `catalogFeedEnabled` (roadmap 2.2) — accendere il secondo avvia subito un controllo del catalogo, in background. `GET /config` li riporta entrambi, con l'ultimo esito, come `updateCheck` e `catalogFeed`. |
| `PUT` | `/config/routing` | Sostituisce tutte le regole di instradamento insieme, in ordine — `{ rules }`. Una regola che nomina un canale inesistente è un `400` che dice quale regola, e non viene scritto nulla. Risponde con l'instradamento salvato, come lo porta `GET /config`. |
| `PUT` | `/config/recipients` | Sostituisce tutti i destinatari insieme — roadmap 3.5, [3.21](configuration.it.md#321-destinatari--una-persona-più-canali): `{ recipients: [{ id, name, channels }] }`, canali in ordine di preferenza. Almeno due canali ciascuno, un canale in al massimo un destinatario, ogni canale uno che esiste — altrimenti `400` e nulla viene scritto. Risponde la lista salvata; `GET /config` la porta come `recipients`. |
| `GET` | `/config/ai` | Impostazioni → Implementazione AI (roadmap 6.10): `{ provider, model, baseUrl, defaults, key, cliToken, claudeCli }`, ogni credenziale `{ envVar, set, saved }`. Non contiene mai un valore; `saved` è vero solo se l'ha salvata la dashboard. |
| `GET` | `/config/ai/models` | Le scelte del menu dei modelli per il provider scelto: `{ models: [{ id, label }], error? }`. Anthropic: l'elenco dell'API quando c'è una chiave salvata, prima un elenco fisso dei modelli attuali. Compatibile OpenAI: il `/models` del server. CLI locale: `opus`, `sonnet`, `haiku`. Un elenco che non si riesce a leggere torna con `error` accanto al ripiego, mai come errore. |
| `PATCH` | `/config/ai` | `{ provider?, model?, baseUrl? }` — `provider` è `off`, `anthropic`, `openai` o `claude-cli`; un `baseUrl` vuoto significa l'endpoint di OpenAI. |
| `PUT` | `/config/ai/:credential` | `{ value }`, solo scrittura, registrata nell'audit come impostata senza il valore. `key` si salva come `AI_API_KEY`, `cli-token` (da `claude setup-token`) come `CLAUDE_CODE_OAUTH_TOKEN`, nel file dei segreti accanto al database. Qualsiasi altro nome è un `404`. |
| `DELETE` | `/config/ai/:credential` | Dimentica una credenziale salvata. `409` quando viene invece dall'ambiente del container. |
| `GET` | `/config/series` | Le metriche dell'operatore (roadmap 6.11): `{ series: [{ id, name, unit, source, url, query, points, createdAt }] }`. |
| `POST` | `/config/series` | `{ source: "prometheus", name, unit?, url, query }` oppure `{ source: "csv", name, unit?, csv }`. Una serie Prometheus salva solo dove chiedere; una CSV salva le sue righe `timestamp,value` (ISO 8601 o secondi Unix, intestazione ammessa, fino a 50.000 — una riga illeggibile è un `400` che ne indica il numero). Al massimo 10. `201` con la serie salvata. |
| `DELETE` | `/config/series/:id` | Rimuove una serie e i suoi punti. `204`. |
| `GET` | `/series/:id?from=&to=` | Una serie su una finestra (ISO 8601, al massimo 400 giorni), sfoltita a circa 300 punti tenendo il valore più alto di ogni gruppo. Prometheus viene interrogato con `query_range`; la query deve restituire una sola serie (avvolgila in `sum(...)`), e un token bearer viene da `PROMETHEUS_TOKEN`. `502` quando Prometheus rifiuta o non risponde. |
| `GET` | `/config/release-notes` | Novità — roadmap 10.15: `{ currentVersion, releases }`, le note della versione in uso e di al massimo nove precedenti, dalla più recente, lette dal `CHANGELOG.md` incluso nella build. Ogni rilascio è `{ version, date, sections }`, ogni sezione `{ surface, items: [{ emoji, text }] }`, solo funzioni, correzioni e miglioramenti di velocità. Nessuna rete. |
| `GET` | `/config/update-check/notes` | Le note della versione più recente — roadmap 10.15: `{ version, url, date, sections }`, lette dal suo rilascio su GitHub la prima volta che vengono chieste, poi tenute. `404` se il controllo aggiornamenti non è acceso o non ha trovato una versione più recente; `sections: null` quando GitHub non ha risposto, con `url` che resta la pagina del rilascio. |
| `GET` | `/config/usage-report` | Il report d'uso facoltativo — roadmap 16.3, [Deprecazioni §13.2](deprecations.it.md#132-dirci-cosa-usi): `{ edition, version, providers: { total, enabled, byAdapter }, channels, delivery, routingRules, recipients, features, deprecatedInUse }`. Solo conteggi e identificatori; letto quando l'operatore lo chiede, mai inviato. |
| `GET` | `/config/storage` | Quanto costa la conservazione: dimensione del database su disco, numero di campioni, byte per campione misurati (`measured: false` quando il database è troppo piccolo per misurarli e vale la stima del server) e campioni al giorno con provider e intervallo attuali. |
| `POST` | `/config/storage/maintenance` | `PRAGMA integrity_check`, poi `VACUUM` — roadmap 6.13. Risponde `{ ok, integrity, bytesBefore, bytesAfter, reclaimed, durationMs }`. Una verifica fallita è un `200` con `ok: false` e le parole di sqlite: il file è stato verificato, non riscritto. Non cancella nulla. |
| `GET` | `/config/health` | Salute dell'installazione (roadmap 5.15 e 5.16): `{ abandoned, checks }`. `abandoned` elenca i provider disattivati, o mai letti con successo, da 30 giorni — `{ id, name, reason, since }` con `reason` `disabled` o `failing`. `checks` è la checklist — `channels`, `channel-test`, `backup`, `retention`, `version`, `token` — ognuna `{ id, state, fix, days? }` con `state` `ok`, `warn` o `unknown` (un controllo aggiornamenti spento o che non ha risposto) e `fix` una rotta della dashboard o un link al manuale. Sola lettura. |
| `PATCH` | `/config/channels/:id` | Attiva/disattiva, imposta i nomi delle variabili e imposta la `locale` ([3.11](configuration.it.md#311-lingua-e-modello-per-canale)) e il `template` ([3.11](configuration.it.md#311-lingua-e-modello-per-canale)) del canale. **Rifiuta** un segreto letterale. Una stringa vuota riporta la lingua o il modello al valore predefinito; un modello che nomina un segnaposto sconosciuto è un `400` che dice quale. |
| `PUT` | `/config/channels/:id/secrets` | Salva i **valori** delle credenziali — `{"fields":{"<campo>":"<valore>"}}`. Sola scrittura: il valore va in `secrets.env` accanto al database e nell'ambiente del processo, con effetto immediato, e la risposta è la solita forma nomi-e-`isSet`. `400` per un campo sconosciuto o un valore inutilizzabile. |
| `DELETE` | `/config/channels/:id/secrets/:field` | Dimentica un valore salvato. `409` se la variabile arriva dall'ambiente del container. |
| `POST` | `/config/services/:id/test` | Una fetch reale verso quel provider. Non registra nulla. |
| `POST` | `/config/channels/:id/test` | Una notifica di test, attraverso il dispatcher. |
| `GET` | `/config/push` | La chiave pubblica VAPID del canale web push, `{ publicKey }`: ciò che serve a un browser per iscriversi. La metà privata non lascia mai il processo. |
| `GET` `POST` | `/config/push/subscriptions` | I browser iscritti, come `{ devices }` (`id`, `label`, `createdAt` — mai l'endpoint né le sue chiavi). `POST` ne salva uno, `{ endpoint, keys: { p256dh, auth }, label }`, con `endpoint` un indirizzo `https://`; `201` con l'elenco aggiornato, `400` che nomina il campo non valido. |
| `DELETE` | `/config/push/subscriptions/:id` | Dimentica un browser. `204`, oppure `404` su un dispositivo sconosciuto. |
| `GET` `PATCH` | `/api/preferences` | `{ theme, accentColor, instanceName, logoUrl, uiLocale, notificationLocale, mapView, density, fleetOrder, groupOrder, timeZone, lastSeenAt, seenVersion }`. `theme` è `light`, `dark`, `system` oppure una delle varianti `contrast`, `colorblind`, `oled` (roadmap 4.18). `accentColor` è `#rrggbb` oppure `""` per quello del prodotto, `instanceName` è al massimo 40 caratteri e `logoUrl` è un indirizzo `http(s)` o un percorso che inizia con una sola `/` (roadmap 4.19) — qualunque altra cosa, compresi `data:` e `javascript:`, viene rifiutata; una stringa vuota rimette il predefinito. `lastSeenAt` è quando il riepilogo "mentre eri via" della Panoramica (roadmap 4.4) è stato confermato l'ultima volta, ISO 8601 o `null` per mai; `null` in un `PATCH` lo cancella. `seenVersion` è la versione la cui card "Novità" (roadmap 10.15) è stata chiusa l'ultima volta, `null` su una nuova installazione; `null` in un `PATCH` la cancella. `density` è `comfortable` o `compact` — quanto fitte stanno le liste della flotta (roadmap 13.1), salvata invece che dedotta dal viewport perché riguarda quanti provider ci sono. `fleetOrder` e `groupOrder` sono l'ordine manuale dell'operatore per provider e gruppi (roadmap 4.24): liste di slug distinti, `[]` per l'ordine automatico. `/status` restituisce `providers` e `groups` in quell'ordine; un id non elencato segue quelli elencati nell'ordine automatico. `timeZone` è `auto` — il fuso di questo browser — oppure un nome IANA; qualunque valore in cui il runtime non sappia formattare una data viene rifiutato. |
| `GET` | `/dashboards/default` | La disposizione dei widget della Panoramica (roadmap 4.1): `{ id, name, layout, isDefault, updatedAt }`, dove `layout` è `{ version: 1, widgets: [{ id, type, width, props }] }`. Una mai personalizzata risponde con la disposizione predefinita e `isDefault: true`; una salvata che questa versione non sa leggere risponde allo stesso modo, più `layoutInvalid: true`. |
| `PUT` | `/dashboards/default` | Salva una disposizione, `{ layout, updatedAt }`, dove `updatedAt` è la versione da cui è partita la modifica. Il `400` nomina il campo sbagliato (`layout.widgets.0.width: …`); il `409` significa che qualcun altro ha salvato nel frattempo, e porta la sua copia in `current`. |
| `DELETE` | `/dashboards/default/layout` | Dimentica la personalizzazione: la Panoramica torna a seguire la disposizione predefinita. Risponde con la dashboard come farebbe il `GET`. |
| `GET` | `/dashboards` | Tutte le dashboard nominate, nell'ordine del rail (roadmap 4.2): `[{ id, name, home, isDefault, updatedAt }]`, senza disposizioni. Esattamente una è `home`, quella su cui si apre la Panoramica; `GET /dashboards/:id` porta lo stesso `home`. Le tre route qui sopra accettano uno qualsiasi di questi id al posto di `default`. |
| `POST` | `/dashboards` | Ne crea una, `{ name, layout? }`. L'id viene dal nome (`Vendor che pago` diventa `vendor-che-pago`) e non cambia più, così una rinomina non rompe un segnalibro. Senza `layout` segue quella predefinita. `409` se il nome è già usato (senza badare alle maiuscole) o ce ne sono già 20. |
| `PATCH` | `/dashboards/:id` | La rinomina o la rende home, `{ name?, home?: true }`. Nessuno dei due sposta `updatedAt`, così una modifica aperta in un'altra scheda salva comunque. La home si passa, non si posa: `home: false` è un `400`. |
| `DELETE` | `/dashboards/:id` | La elimina. Se era la home, lo diventa la prima rimasta; l'ultima dashboard non si può eliminare (`409`). Risponde con la riga eliminata, `{ id, name, layout, position, home }`, per l'Annulla. |
| `POST` | `/dashboards/restore` | Annulla un'eliminazione: riprende ciò che ha risposto il `DELETE`, con lo stesso id, nello stesso posto del rail, di nuovo home se lo era. `409` se nel frattempo quell'id o quel nome sono stati presi. |
| `GET` | `/dashboards/:id/export` | La dashboard come file da condividere: `{ format: "isitdown.dashboard", version: 1, name, layout }`, inviato come allegato. Una che segue la disposizione predefinita esporta ciò che disegna, non un segnaposto. |
| `POST` | `/dashboards/import` | Crea una dashboard da quel file. Un nome già usato viene numerato — `Overview (2)` — invece che rifiutato; tutto ciò che non è un export è un `400` che dice cosa non va. |
| `GET` | `/debug/adapters` | Diagnostica degli adapter: per ogni provider il suo adapter, la base URL e le opzioni, più gli ultimi venti esiti di lettura (durata, tentativi, se era un `304`, e l'errore per intero). In memoria — diagnostica per l'esecuzione che hai davanti, non storico, quindi un restart la svuota. |
| `GET` | `/debug/adapters/:id/explain` | Perché un provider mostra lo stato che mostra (roadmap 5.11): `{ id, name, adapter, reading, components, rule, told, damping }` — l'ultima lettura (`null` per un provider che nessuno ha ancora letto), i suoi componenti, la regola che li ha riuniti (`scoped` alla selezione, oppure `overall`), lo stato che l'operatore ha saputo per ultimo, e il flap damping come `{ confirmSamples, count, held }`. Letto dallo stato che il poller già tiene: non fa mai un poll, quindi `404` solo per un id sconosciuto. |
| `POST` | `/debug/adapters/:id/probe` | Una lettura della pagina di quel provider, adesso, riportata per intero: l'intera lettura interpretata in caso di successo, l'errore dell'adapter in caso di fallimento (come `200` con `ok: false`, come il test di connessione). Non registra e non notifica nulla. `404` su un id sconosciuto. |
| `POST` | `/config/services/preview-read` | Una lettura di un provider non ancora salvato (roadmap 5.10), dai valori del form: `adapter`, `baseUrl`, `options`, `components` e `scopeToComponents` — la stessa lettura di `/debug/adapters/:id/probe`, così un selettore o una base URL sbagliati si vedono prima del primo ciclo. `{ ok, durationMs, status }` in caso di successo, `{ ok: false, durationMs, error }` quando la pagina non si legge (sempre `200`); `400` su un adapter sconosciuto o su opzioni che l'adapter rifiuta. Non registra e non notifica nulla. |
| `POST` | `/providers/:id/ack` | Dice che stai lavorando al guaio in corso di un provider — roadmap 3.1. È ciò che chiama il bottone *Preso in carico* di una notifica web push. Risponde `{ newly, by, at }`: vince la prima pressione, una seconda risponde `newly: false` con chi è arrivato prima. Si scioglie da sola quando il provider è operativo senza nulla di aperto. Provider sconosciuto `404`. I possessori del token API di sola lettura non possono chiamarla. |
| `POST` | `/providers/:id/mute` | Silenzia un provider — roadmap 3.1. È ciò che chiama *Silenzia 2h* della notifica. Scrive lo stesso `mutedUntil` del bottone mute della dashboard e risponde `{ mutedUntil }`. Corpo facoltativo `{ minutes }`, da 1 a 43200, default 120. Provider sconosciuto `404`. I possessori del token API di sola lettura non possono chiamarla. |
| `DELETE` | `/providers/:id/mute` | Toglie subito il silenzio a un provider — roadmap 12.1, è ciò che chiama `isitdown unmute`. Risponde `{ mutedUntil: null }`; provider sconosciuto `404`. Serve lo scope `mute`. |
| `GET` | `/drills/current` | L'esercitazione in corso, o altrimenti l'ultima — roadmap 15.10. `{ drill, reached }`: `drill` è `{ id, providerId, startedAt, endsAt, endedAt }` (`endedAt` null mentre è in corso) o null se non ce n'è mai stata una; `reached` è `[{ channel, sent, failed }]`, letto dal delivery log. |
| `POST` | `/drills` | Avvia un'esercitazione — roadmap 15.10. `{ providerId, minutes? }`, da 1 a 120, default 15. Il diff engine annuncia un finto disservizio grave del provider attraverso routing, quiet hours, escalation e canali reali, ogni messaggio preceduto dal marcatore di esercitazione; dopo `minutes` segue da sola la risoluzione. Non scrive nulla nella storia, nell'uptime né nello stato del provider; i messaggi restano nel delivery log, marcati `drill: true`. Manda messaggi veri a persone vere. `201 { drill }`; `409` se ne è già in corso un'altra; provider sconosciuto `404`. Solo `admin`. |
| `POST` | `/drills/:id/end` | Chiude subito un'esercitazione in corso e manda la risoluzione. `{ drill }`; `404` se non è in corso. Solo `admin`. |
| `POST` | `/push/:providerId?token=` | Il webhook del provider — roadmap 2.10. Si registra come URL di sottoscrizione su una pagina Statuspage; il corpo è un innesco, non una lettura, quindi il provider viene poi letto attraverso il suo adapter e passa per lo stesso motore di diff di un ciclo programmato. Richiede `PUSH_TOKEN` impostata e corrispondente, altrimenti `404`/`401`. POST a meno di dieci secondi l'una dall'altra ricevono `202 coalesced`. È l'unica rotta che il token API di sola lettura non protegge. Vedi [3.15](configuration.it.md#315-push-del-provider-invece-del-polling). |
| `GET` | `/config/provider-push` | Cosa serve per iscrivere il webhook di ogni provider — roadmap 1.2. `{ enabled, tokenRevealed, providers: [{ providerId, eligible, url, lastReceivedAt, received }] }`. `enabled` dice se `PUSH_TOKEN` è impostato, `eligible` se il provider è attivo e la dashboard ha una guida di iscrizione per il suo adapter (oggi Atlassian Statuspage), `url` l'indirizzo da incollare — `null` se una delle due cose manca. L'URL contiene il token push solo per una richiesta che potrebbe anche scrivere; chi usa un `API_TOKEN` in sola lettura riceve `<PUSH_TOKEN>` al suo posto, e `tokenRevealed` dice quale dei due. `lastReceivedAt` e `received` contano ogni post accettato, compresi quelli accorpati, e sopravvivono a un riavvio: Statuspage non manda eventi di prova, quindi l'arrivo di un post vero è l'unica prova che l'iscrizione funziona. |
| `GET`, `POST` | `/heartbeat/:providerId?token=` | Il ping dead-man's switch di un job — roadmap 2.5. Registra la chiamata e legge subito quel solo provider `heartbeat`, così un job in ritardo che ha chiamato si risolve all'istante; il verdetto è dell'adapter, attraverso il diff engine. Richiede `HEARTBEAT_TOKEN` impostato e corrispondente, altrimenti `404`/`401`; un provider che non è un heartbeat attivo risponde `404`. Le chiamate entro dieci secondi da una lettura rispondono `202 recorded`. Non protetta dal token API in sola lettura. Vedi [3.19](configuration.it.md#319-heartbeat--il-dead-mans-switch). |
| `GET` | `/config/heartbeats` | L'URL di ping di ogni provider heartbeat — roadmap 2.5. `{ enabled, tokenRevealed, heartbeats: [{ providerId, url, lastPingAt, pings }] }`. `enabled` dice se `HEARTBEAT_TOKEN` è impostato; `url` è `null` finché non lo è, o finché il provider è disattivato. Il token compare nell'URL solo per una richiesta che potrebbe anche scrivere; chi ha un `API_TOKEN` in sola lettura riceve `<HEARTBEAT_TOKEN>`, e `tokenRevealed` dice quale. |
| `POST` | `/poll` | Esegue subito un ciclo, tramite lo scheduler. Restituisce il riepilogo del ciclo. Corpo facoltativo `{ provider }`: legge solo quel provider e lascia la pianificazione com'è (roadmap 12.1, `isitdown poll <provider>`); provider sconosciuto `404`. |
| `GET` | `/events` | Server-sent events, una risposta long-lived per tab aperta. `hello` alla connessione (`lastPollAt`, `nextPollAt`, `serverNow` e la posizione dello stream: `stream`, `seq`), poi `cycle` alla fine di ogni ciclo (`finishedAt`, `providers`, `failed`, `changedProviders` e `status` — le righe di `/status` che il ciclo ha mosso, roadmap 8.7), e `schedule` (`nextPollAt`) appena lo scheduler ha armato la scadenza successiva. Ogni evento porta `seq`. Non JSON — vedi [6.5](#65-aggiornamenti-live). |
| `GET` | `/metrics` | Esposizione Prometheus. L'unico endpoint non JSON — vedi [6.4](#64-metriche-prometheus). |
| `GET` | `/badge.svg` | Un badge SVG per l'intero parco provider: la lettura peggiore in circolazione. Non JSON — vedi [6.6](#66-badge-e-riepilogo-widget). |
| `GET` | `/badge/:providerId.svg` | Lo stesso per un singolo provider. `404` (comunque come badge) se quell'id non esiste. |
| `GET` | `/widget` | Un oggetto di riepilogo piatto per il widget "custom API" di una dashboard homelab — vedi [6.6](#66-badge-e-riepilogo-widget). |
| `GET` | `/render/fleet.png`, `/render/fleet.svg` | Il parco provider come immagine fissa in bianco e nero (roadmap 4.25), per una cornice e-ink, un TRMNL, un Kindle in modalità kiosk o una chat. `?w=` e `?h=` impostano la dimensione in pixel, limitata a 200–2000 (default 800×480). Non JSON — vedi [6.6](#66-badge-e-riepilogo-widget). |
| `GET` | `/homeassistant` | Un oggetto piatto per provider per l'integrazione `rest` di Home Assistant (roadmap 4.12): `state` è `ON` per qualsiasi cosa diversa da operativo, che è ciò che `device_class: problem` si aspetta, più un sensore `fleet` acceso quando lo è qualcosa. Indicizzato per id del provider, così un `value_template` legge `value_json.providers.github.state` invece di cercare in una lista. |
| `GET` | `/homeassistant/configuration.yaml` | La configurazione Home Assistant di quel parco provider, generata e pronta da incollare: una risorsa `rest`, un binary sensor per provider. |
| `GET` | `/openapi.json` | L'intera API, leggibile da una macchina (roadmap 4.10) — OpenAPI 3.1, per generare un client. |
| `GET` | `/openapi.yaml` | Lo stesso documento in YAML, da leggere. |
| `GET` | `/` | La dashboard. |

### 6.1 Il documento OpenAPI

`GET /openapi.json` (e `/openapi.yaml`, lo stesso documento) descrive ogni rotta
di questa pagina in OpenAPI 3.1 — roadmap 4.10. È servito dall'istanza e non
solo committato nel repository, così la specifica su cui viene generato un
client è quella che quell'istanza implementa davvero.

È scritto a mano in `src/ui/openapi.ts` e nei moduli per area sotto
`src/ui/openapi/`, deliberatamente: le rotte Express non portano informazioni
di tipo su cosa rispondono, e una specifica dedotta da loro descriverebbe ogni
payload come `object`, cioè nulla di utile per un client generato. Tre
controlli lo tengono onesto (roadmap 13.3):

- `test/ui/openapi.test.ts` percorre il router dell'app in esecuzione e
  fallisce quando una rotta è registrata senza essere descritta, o descritta
  senza esistere.
- `test/helpers/openapiContract.ts` accompagna ogni test del server e
  d'integrazione (`node --import`): ogni risposta JSON provocata da un test viene
  validata contro lo schema documentato per la sua rotta e il suo stato. Il
  controllo legge ogni schema di oggetto come chiuso, quindi un campo che il
  codice aggiunge e la specifica non nomina fa fallire la CI; il documento
  pubblicato resta aperto, così un campo nuovo non è una modifica incompatibile
  per un client. Un oggetto che è davvero una mappa lo dichiara con
  `additionalProperties`.
- `test/ui/openapi.requests.test.ts` genera corpi che la specifica esclude — il
  tipo JSON sbagliato, un campo obbligatorio mancante, un campo del tipo
  sbagliato, un valore fuori dal suo enum — e si aspetta il `400` che ogni
  operazione con un corpo documenta.

`info.version` è la versione del *contratto* dell'API, non del prodotto: un
client generato su questo documento non ha motivo di essere rigenerato perché è
cambiato il CSS della dashboard.

Non è dichiarato nessuno schema di sicurezza, ed è un'affermazione più che
un'omissione: IsItDown è una dashboard per un solo operatore, legata alla
macchina su cui gira (vedi i non-obiettivi in `README.md`).

### 6.2 Home Assistant

`GET /homeassistant/configuration.yaml` scrive il blocco da incollare nel
`configuration.yaml` di Home Assistant, per il parco provider che questa istanza sta
osservando adesso — una risorsa `rest` e un binary sensor per provider, più un
sensore `fleet` acceso quando qualsiasi cosa non è operativa:

```yaml
rest:
  - resource: "http://isitdown:3000/homeassistant"
    scan_interval: 60
    binary_sensor:
      - name: "IsItDown GitHub"
        unique_id: isitdown_github
        device_class: problem
        value_template: "{{ value_json.providers.github.state }}"
```

È generato invece che scritto qui perché la parte interessante è un blocco per
provider, e trascriverne otto da una tabella è il modo in cui un'entità finisce
per puntare alla chiave sbagliata. La URL della risorsa è l'indirizzo da cui è
arrivata la richiesta: dentro il container di Home Assistant, `localhost`
significa Home Assistant.

Questa è la strada senza broker: una sola richiesta alimenta tutti i sensori —
Home Assistant preleva la risorsa una volta per `scan_interval` e ogni template
legge la propria chiave — e il tutto è una lettura SQLite che non tocca mai un
provider. Con un broker già in funzione (l'add-on Mosquitto, per esempio), la
MQTT discovery fa lo stesso senza niente da incollare, e anche nella Light
edition: l'interruttore `discovery` del canale mqtt
([configurazione](configuration.it.md#36-canali-di-notifica), roadmap 7.6). IsItDown
parla MQTT da sé, quindi nessuna delle due strade aggiunge una dipendenza a
runtime.

### 6.3 Backfill dello storico

All'avvio — e ogni volta che un provider viene aggiunto dalla dashboard —
l'edizione UI ricostruisce fino a 90 giorni di storico dal feed pubblico
degli incidenti del provider (`/api/v2/incidents.json` per i provider basati
su Statuspage), così le barre di uptime non partono vuote su un container
nuovo.

Gira insieme al primo ciclo di polling, non prima: il server risponde,
`/ready` passa e il primo ciclo parte mentre lo storico viene ancora letto (a
500 provider ci vuole circa un minuto). Finché non ha finito `/status` e
`/health` riportano `backfilling: true`, e la dashboard dice che le barre si
stanno ancora riempiendo, poi le rilegge quando ha finito.

Lo storico ricostruito è derivato, non misurato: un giorno è segnato come
degradato o down solo se un incidente noto lo ha attraversato, e i giorni
coperti senza incidenti sono considerati operativi. Il feed pubblico
restituisce al massimo i 50 incidenti più recenti, quindi la copertura varia
per provider; i giorni oltre la portata del feed restano grigi ("nessun
dato") ed esclusi dalle percentuali di uptime. Il backfill non genera mai
notifiche e non sovrascrive mai campioni osservati.

### 6.4 Metriche Prometheus

`GET /metrics` risponde nel formato di esposizione testuale di Prometheus
(`text/plain; version=0.0.4`), così qualsiasi Prometheus può fare scrape di
IsItDown senza adattatori in mezzo:

```yaml
scrape_configs:
  - job_name: isitdown
    static_configs:
      - targets: ["isitdown-ui:3000"]
```

Come `/status`, uno scrape è una lettura pura dello stato salvato e non
raggiunge mai un provider: farlo ogni 15 secondi non costa nulla a monte.
Vengono esportati solo i provider abilitati: uno disabilitato ha righe nel
database ma nessun ciclo le aggiornerà più, e un alert su una gauge congelata
è peggio di una serie assente.

La Light edition esporta le stesse serie sulla sua `LIGHT_HTTP_PORT` opzionale
(roadmap 11.1, vedi
[3.1](configuration.it.md#salute-metriche-e-un-badge--light_http_port)), tutte
tranne `isitdown_rate_limited_total`: non ha route limitate da contare.

| Metrica | Tipo | Etichette | Significato |
|---|---|---|---|
| `isitdown_providers_total` | gauge | — | Provider attualmente sotto polling. |
| `isitdown_provider_up` | gauge | `provider`, `name` | `1` quando il provider si dichiara pienamente operativo, `0` altrimenti — anche prima del primo poll. |
| `isitdown_provider_status` | gauge | `provider`, `status` | `1` sullo stato normalizzato corrente, `0` sugli altri quattro. Distingue `degraded` da `major_outage`, cosa che `_up` non può fare. |
| `isitdown_provider_active_incidents` | gauge | `provider` | Incidenti aperti sulla status page di quel provider. |
| `isitdown_provider_failure_count` | gauge | `provider` | Cicli di poll falliti consecutivi. Diverso da zero significa che è degradata *la nostra* visuale, non che il provider è down. |
| `isitdown_provider_last_fetch_timestamp_seconds` | gauge | `provider` | Quando il suo stato è stato letto con successo l'ultima volta. Assente fino al primo successo. |
| `isitdown_poll_duration_seconds` | gauge | `provider` | Quanto è durato il suo ultimo poll, retry inclusi. |
| `isitdown_polls_total` | counter | `provider`, `outcome` | Poll tentati dall'avvio, con `outcome` `success` o `failure`. |
| `isitdown_notifications_total` | counter | `channel`, `outcome` | Tentativi di invio dall'avvio, con `outcome` `sent` o `failed`. |
| `isitdown_rate_limited_total` | counter | `kind` | Richieste rifiutate con `429` dall'avvio, per bucket: `push`, `outbound` o `write` (roadmap 9.9, `RATE_LIMITS`). Ogni bucket è esportato da zero. |
| `isitdown_last_cycle_timestamp_seconds` | gauge | — | Quando è finito l'ultimo ciclo. Assente finché questo processo non ne ha eseguito uno. |

I counter sono per processo, non per database: ripartono da zero al riavvio —
che è ciò che Prometheus si aspetta da un counter — invece di essere derivati
dalla tabella `notifications`, che viene potata insieme al resto dello storico
e farebbe tornare indietro un counter.

Due alert che vale la pena avere, e nessuno dei due è "il provider è down":

```yaml
groups:
  - name: isitdown
    rules:
      # Il provider si dichiara down, e lo fa da dieci minuti.
      - alert: ProviderDown
        expr: isitdown_provider_up == 0
        for: 10m
      # Il nostro monitoraggio è cieco — nessun ciclo riuscito da quindici minuti.
      - alert: IsItDownStalled
        expr: time() - isitdown_last_cycle_timestamp_seconds > 900
```

Accanto a esse è committata una dashboard Grafana (roadmap 4.14):
`docs/grafana/isitdown.json`. Importala con **Dashboards → New → Import →
Upload JSON**, poi scegli il Prometheus che raccoglie IsItDown — il file porta
una variabile di datasource e non un uid fisso, quindi non c'è nulla da
modificare prima. Tre righe: il parco provider (provider interrogati, provider non
operativi, incident aperti, tempo dall'ultimo ciclo, provider su cui siamo
diventati ciechi) sopra una timeline di stato per provider, il polling (durata e
tasso di errori per provider) e le notifiche (invii per canale ed esito, più gli
errori di un giorno per canale). Un test verifica ogni query del file contro i
nomi delle metriche che `/metrics` esporta davvero, così una serie rinominata fa
fallire la build invece di svuotare un pannello in silenzio. La dashboard
sovrappone anche le annotazioni scritte dal canale `grafana` (roadmap 7.2,
[Configurazione §3.6](configuration.it.md#36-canali-di-notifica)): attiva quel
canale e l'outage di un provider compare come una regione su ogni pannello.

Non c'è autenticazione: questa è una dashboard locale per un singolo operatore. Non
pubblicare la porta 3000 su una rete di cui non ti fidi.

---

### 6.5 Aggiornamenti live

La dashboard viene notificata invece di interrogare: apre `/events` una volta,
aggiorna la sua copia di `/status` con ciò che un ciclo ha mosso e rilegge il
resto che l'evento nomina.

```bash
curl -N localhost:3000/events
#   event: hello
#   data: {"lastPollAt":"...","nextPollAt":"...","serverNow":"...","stream":"...","seq":12}
#   event: cycle
#   data: {"startedAt":"...","finishedAt":"...","providers":4,"failed":0,"changedProviders":["github"],
#          "status":{"providers":[{"id":"github",...}],"reads":{"base":"...","offsets":[null,0,1830,412]},
#                    "pollIntervalMinutes":3,"lastPollAt":"...","backfilling":false},"seq":13}
#   event: schedule
#   data: {"nextPollAt":"...","serverNow":"...","seq":14}
```

Server-sent events, non WebSocket: niente di ciò che la dashboard invia ha
bisogno di un socket — ogni sua scrittura è già una richiesta HTTP — e gli SSE
viaggiano su HTTP semplice con la riconnessione gestita dal browser, quindi non
costano una dipendenza nuova.

Dalla roadmap 8.7 un evento `cycle` porta `status`: le righe di `/status` che
quel ciclo ha mosso, intere e costruite dalla stessa funzione della route, più
`reads` — le righe rilette senza cambiare, come un istante e lo scarto di ogni
riga da esso in millisecondi, nell'ordine della flotta (`null` per una riga che
non si è mossa). Lo stream non è compresso, quindi gli orari di lettura viaggiano
in forma compatta. La dashboard aggiorna la sua copia invece di rileggere la
flotta; la scadenza successiva arriva come `schedule`, perché lo scheduler la
arma solo dopo che l'evento del ciclo è partito. Su 100 provider, un ciclo che ne
muove uno manda circa 1,4 KB, dove la rilettura che sostituisce era una richiesta
più circa 2 KB di `/status` compresso.

Le patch tornano solo se applicate in ordine, tutte, quindi ogni evento è
numerato. Una tab che salta un numero, o che si riconnette a un `hello` il cui
`stream` o `seq` non è dove l'aveva lasciato (un riavvio, un ciclo perso mentre
era via), butta la sua copia e rilegge tutto. Lo stesso fa `status:
{"resync":true}`, che il server manda quando non ha niente con cui confrontare —
il primo ciclo dopo che si è connessa la prima tab — o quando dei provider sono
stati aggiunti, rimossi o riordinati.

Un evento `cycle` rilegge anche le chiavi economiche (incidenti, notifiche,
manutenzioni); i 90 giorni di cronologia e la mappa solo quando
`changedProviders` non è vuoto, che per la maggior parte dei cicli non lo è. Il
polling non scompare, arretra: con lo stream connesso ogni query scende a un
intervallo di sicurezza di due minuti, perché uno stream che il browser crede
ancora aperto ma i cui eventi hanno smesso di arrivare — un proxy che lo ha
chiuso, un portatile sospeso — lascerebbe la dashboard ferma senza dirlo. Se lo
stream cade, le query tornano al ritmo di 30 secondi finché non si riconnette, e
l'etichetta del prossimo poll nell'header porta un badge **Live** quando è il
push a tenere fresca la pagina.

Dietro un reverse proxy servono buffering disattivato (la risposta manda
`X-Accel-Buffering: no` per nginx) e un read timeout più lungo di un heartbeat,
che viene scritto ogni 20 secondi.

---

### 6.6 Badge e riepilogo widget

Due endpoint in sola lettura rivolti verso l'esterno, non alla dashboard.

`GET /badge/github.svg` disegna un badge piatto — il nome del provider, la sua
lettura attuale e il colore che le corrisponde — da incollare in un README:

```markdown
![GitHub](http://localhost:3000/badge/github.svg)
```

`GET /badge.svg` fa lo stesso per l'intero parco provider, riportando la lettura peggiore in
circolazione. Sono disegnati qui invece di essere scaricati da shields.io, così
un'istanza senza accesso a internet in uscita li serve comunque, ed entrambi
rispondono con `Cache-Control: max-age=60` — abbastanza perché un README molto
visitato non diventi un generatore di carico, abbastanza poco perché un badge non
resti verde un'ora dopo l'inizio di un disservizio. Un provider mai interrogato
legge `unknown`, in grigio: mai verde.

`GET /widget` risponde nella forma che `homepage` e Dashy si aspettano da un
widget "custom API" — conteggi e una parola, nessuno storico annidato:

```json
{
  "version": 1,
  "status": "major_outage",
  "providers": 4,
  "operational": 2,
  "degraded": 1,
  "down": 1,
  "unknown": 0,
  "muted": 1,
  "incidents": 2,
  "lastPollAt": "2026-08-19T14:32:07.000Z",
  "retentionDays": 120
}
```

Nessuno dei due contatta un provider e nessuno dei due registra qualcosa: sono
letture dello stato salvato, ed è questo che li rende interrogabili spesso.

Il riepilogo è un'API pubblica e versionata (roadmap 7.7): le ricette per le home
qui sotto ne nominano i campi, e così ogni configurazione che un operatore ne ha
ricavato. Un campo può essere aggiunto in qualsiasi momento; rinominarne o
toglierne uno fa salire `version`. Un test fissa la forma, e un altro legge ogni
ricetta in `docs/widgets/` e fallisce se una nomina un campo che `/widget` non
restituisce.


`GET /render/fleet.png?w=800&h=480` disegna il parco provider come immagine per uno
schermo senza colori e senza browser (roadmap 4.25): un PNG a 1 bit, inchiostro nero su
bianco, per una cornice e-ink, un TRMNL, un Kindle in modalità kiosk o una chat che
vuole un'unica immagine. Lo stato è detto a parole (`OK`, `DEGRADED`, `PARTIAL OUTAGE`,
`DOWN`, `UNKNOWN`) e con la forma: un provider non operativo è disegnato invertito,
bianco su una barra nera, e le righe peggiori vengono per prime, così un parco troppo
lungo per il pannello perde la coda sana e un'ultima riga dice `+N MORE`. Il testo è
grande quanto permette l'intero parco. Viene rasterizzato nel server con un font 5×7
incorporato — maiuscole, cifre e la punteggiatura che un nome porta; il resto è
disegnato come `?` — quindi non serve alcun pacchetto in più. `/render/fleet.svg` è la
stessa pagina come testo vettoriale. Entrambi hanno `Cache-Control: max-age=60` e, come
il badge, leggono lo stato salvato senza contattare un provider.

#### Home page dell'homelab

Roadmap 7.7. Quattro ricette pronte per le home page che un homelab di solito
usa, ognuna provata contro un'istanza vera e ritratta nell'immagine sotto
(Homepage 2.10, Homarr 2.16, Glance 0.8.8, Dashy 4.10). Ognuna è un file in
[`docs/widgets/`](widgets/): copialo e cambia `http://isitdown.local:3000` con
l'indirizzo della tua istanza. La home page legge `/widget` dal proprio server
(Dashy attraverso il suo proxy), quindi l'indirizzo è quello che il container
della home page raggiunge — su una rete Compose condivisa, il nome del servizio,
per esempio `http://isitdown:3000`.

| Home page | Ricetta | Come |
|---|---|---|
| [Homepage](https://gethomepage.dev) | [`isitdown.homepage.yaml`](widgets/isitdown.homepage.yaml) | Un widget di servizio `customapi`: incolla la voce in `services.yaml`. `remap` trasforma la parola di stato in una frase. |
| [Homarr](https://homarr.dev) (v2) | [`isitdown.homarr.json`](widgets/isitdown.homarr.json) | Una definizione `homarr-custom-widget-v2`: *Manage → Custom widgets → Import*, conferma l'indirizzo che mostra, poi aggiungi *IsItDown* a una board. Non serve nessuna credenziale. |
| [Glance](https://github.com/glanceapp/glance) | [`isitdown.glance.yaml`](widgets/isitdown.glance.yaml) | Un widget `custom-api`: incollalo nei `widgets:` di una colonna in `glance.yml`. La riga di stato diventa verde, rossa o grigia di conseguenza. |
| [Dashy](https://dashy.to) | [`isitdown.dashy.yaml`](widgets/isitdown.dashy.yaml) | Un widget `customapi`: incollalo nei `widgets:` di una sezione in `conf.yml`. `useProxy: true` perché IsItDown non manda header CORS. |

| Homepage | Homarr |
|---|---|
| ![IsItDown in Homepage](img/widgets/homepage.png) | ![IsItDown in Homarr](img/widgets/homarr.png) |
| **Glance** | **Dashy** |
| ![IsItDown in Glance](img/widgets/glance.png) | ![IsItDown in Dashy](img/widgets/dashy.png) |

Tutte e quattro interrogano una volta al minuto (Homarr ogni 30 secondi);
`/widget` è una lettura dello stato salvato, quindi un intervallo più breve non
costa nulla a IsItDown ma non mostra nulla di più recente dell'ultimo ciclo di
poll. Nessuna può usare un iframe al suo posto: la dashboard risponde
`frame-ancestors 'none'`.

#### Widget per la home del telefono

Roadmap 4.30. Il non-goal "nessuna app mobile" esclude un'app nativa, non un
widget: le due ricette qui sotto leggono `/widget` e non aggiungono codice a
IsItDown. Il telefono deve raggiungere l'istanza — stessa Wi-Fi, una VPN o un nome
sulla tailnet.

- **iOS, con [Scriptable](https://scriptable.app).** Copia
  [`docs/widgets/isitdown.scriptable.js`](widgets/isitdown.scriptable.js) in
  Scriptable, imposta `BASE_URL`, poi aggiungi alla home un widget Scriptable e
  scegli lo script. Mostra lo stato peggiore a parole e a colore, i conteggi e
  l'ultimo poll; un tocco apre la dashboard. Se l'istanza non risponde scrive
  `Unreachable` invece dell'ultima risposta buona.
- **Android, con [KWGT](https://kustom.rocks).** Aggiungi un livello Testo e usa la
  formula web-get, che restituisce un campo del JSON per chiamata:

  ```text
  $wg("http://isitdown.local:3000/widget", json, ".status")$
  $wg("http://isitdown.local:3000/widget", json, ".operational")$/$wg("http://isitdown.local:3000/widget", json, ".providers")$ up
  ```

  Imposta l'intervallo di aggiornamento del livello a cinque minuti; un'azione al
  tocco sul widget può aprire l'URL della dashboard. Colora per stato con
  `$if(wg("…", json, ".status") = major_outage, #f87171, #34d399)$`.

#### Launcher e system tray

Tre client [community](docker.it.md#cosa-è-ufficiale-e-cosa-è-community) di sola lettura, in [`integrations/`](../integrations/), ciascuno con il proprio README. Leggono `/status` con un eventuale `Authorization: Bearer <token>` (basta un token `read`), non condividono codice con il server e aprono un provider su `#/providers/<id>`.

- **[Raycast](../integrations/raycast/README.it.md)** (macOS): una lista di provider con icone di stato e filtro, più un comando nella barra dei menu con lo stato peggiore.
- **[Alfred](../integrations/alfred/README.it.md)** (macOS): un workflow per Alfred 5, parola chiave `isd`, pronto da importare come [`IsItDown.alfredworkflow`](../integrations/alfred/IsItDown.alfredworkflow) (`./build.sh` lo ricostruisce).
- **[Windows tray](../integrations/windows-tray/README.it.md)**: un solo script PowerShell, un punto nell'area di notifica del colore dello stato peggiore.

  ![Il menu di IsItDown nella tray di Windows](img/integrations/windows-tray-menu.png)

### 6.7 La pagina di stato pubblica

Due rotte, spente se `PUBLIC_PAGE` non è `true`, che rispondono `404` quando non
lo è (vedi [3.18](configuration.it.md#318-la-pagina-di-stato-pubblica)):

```bash
curl -s localhost:3000/public | head -5
#   <!doctype html>
#   <html lang="it">

curl -s localhost:3000/public/summary.json | jq '{overall, providers: (.providers | length)}'
#   {
#     "overall": "degraded",
#     "providers": 4
#   }
```

Una voce per ogni provider pubblicato:

```json
{
  "title": "Stato Acme",
  "overall": "degraded",
  "generatedAt": "2026-09-17T10:00:00.000Z",
  "providers": [
    {
      "id": "github",
      "name": "GitHub",
      "status": "degraded",
      "statusUrl": "https://www.githubstatus.com",
      "uptime90": 99.94,
      "days": [{ "day": "2026-06-19", "status": "operational", "uptime": 100 }],
      "openIncidents": [
        { "title": "Elevated API errors", "status": "investigating", "updatedAt": "2026-09-17T09:12:00.000Z" }
      ],
      "maintenance": null
    }
  ]
}
```

`statusUrl` è `null` per gli adattatori `http`, `tcp`, `dns` e `uptimekuma`, il
cui URL base è un host tuo e non la pagina pubblica di un fornitore.

Un provider può essere nascosto, mostrato con un alias o limitato al solo stato
(`publicPage` su `PATCH /config/services/:id`, vedi
[3.18](configuration.it.md#318-la-pagina-di-stato-pubblica)); la risposta allora
non ha quella voce, oppure ha un id `provider-N`, un alias al posto di `name` e
nessun incidente, manutenzione o `statusUrl`.

Entrambe le risposte sono in cache per un minuto. `summary.json` invia
`access-control-allow-origin: *`, perché una proiezione pubblicata che non
contiene nulla di privato è esattamente ciò che si vuole poter chiamare dalla
propria pagina. Nessuna delle due rotte è protetta da `API_TOKEN`.

### 6.8 Marker dei deploy dalla CI

Una pipeline di deploy può segnare ogni rilascio sui grafici (roadmap 7.5),
così "è stato il nostro rilascio o il loro?" diventa un'occhiata all'andamento
in Cronologia invece di una ricerca su due timeline. Le due ricette qui sotto
chiamano [`POST /annotations`](#6-api-http) con un token che ha solo lo scope
`annotations:write` — crealo in **Impostazioni → Token API**
([3.12](configuration.it.md#312-raggiungere-lapi-da-un-altro-host)) e tienilo
tra i segreti della CI. Nessuna delle due installa niente: servono `curl` e
`jq`, che i runner ospitati hanno già.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="img/deploy-marker-dark-it.png">
  <img src="img/deploy-marker-light-it.png" alt="Un marker di deploy, la linea tratteggiata con l'etichetta acme/api@4f2c9e1 by maria, sul grafico dell'andamento in Cronologia" width="880">
</picture>

**GitHub Actions** — l'Action composita in
[`integrations/github-action`](../integrations/github-action/action.yml),
fissata a un tag di rilascio:

```yaml
- name: Segna il deploy su IsItDown
  uses: DevManfre/isitdown/integrations/github-action@v2.67.0
  with:
    url: https://isitdown.example.com
    token: ${{ secrets.ISITDOWN_TOKEN }}
    # Opzionali:
    # text: "api ${{ github.ref_name }}"    # default: <repo>@<sha breve> by <autore>
    # providers: github, stripe             # default: tutto il parco provider
    # colour: warn                          # accent (default), warn, danger, neutral
```

**GitLab CI** — lo stesso script, scaricato allo stesso tag:

```yaml
annotate-deploy:
  stage: .post
  image: alpine:3
  needs: [deploy]
  variables:
    ISITDOWN_URL: https://isitdown.example.com
    ISITDOWN_ANNOTATION_TEXT: "$CI_PROJECT_PATH@$CI_COMMIT_SHORT_SHA by $GITLAB_USER_LOGIN"
    # ISITDOWN_ANNOTATION_PROVIDERS: "github, stripe"
  script:
    - apk add --no-cache curl jq
    - curl -fsSL -o annotate.sh https://raw.githubusercontent.com/DevManfre/isitdown/v2.67.0/integrations/github-action/annotate.sh
    - sh annotate.sh   # ISITDOWN_TOKEN arriva da una variabile CI/CD mascherata
```

Un solo marker per tutto il parco, a meno che non si indichino dei provider:
allora uno per provider. L'etichetta è lunga al massimo i 120 caratteri
dell'API — un messaggio di commit più lungo viene tagliato con un'ellissi
invece di essere rifiutato — e virgolette o a capo vengono escapati, mai
incollati nella richiesta. Un rifiuto fa fallire lo step con il motivo
dell'istanza (`HTTP 403 (this token lacks the annotations:write scope)`), mai
con il token; segna lo step `continue-on-error: true` (`allow_failure: true` su
GitLab) se un intoppo del monitoraggio non deve far fallire un rilascio. La CI
esegue l'Action contro l'immagine costruita a ogni push, con un token che ha
solo questo scope.
