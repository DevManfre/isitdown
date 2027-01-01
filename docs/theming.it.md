[← README](../README.it.md)

## 8. Tema e localizzazione

### 8.1 Tema

Edizione UI. Tre stati: **chiaro / scuro / sistema**, ciclati dall'header — e tre
varianti scelte in **Impostazioni → Aspetto** (roadmap 4.18): **alto contrasto**,
**per daltonici** e **nero OLED**.

- **Una variante è una correzione sopra uno sfondo, non una quarta palette.** Il
  documento porta due attributi: `data-theme` (lo sfondo, `light` o `dark`, che
  leggono il `dark:` di Tailwind e il globo) e `data-variant` (cosa ha di diverso).
  `contrast` e `colorblind` stanno sullo sfondo chiaro, `oled` su quello scuro, e
  ogni blocco in `tokens.css` elenca solo i valori di palette che cambia.
  - **Alto contrasto** porta ogni colore del testo a WCAG AAA (7:1) su entrambi gli
    sfondi, rende il divisore una linea vera e scurisce con esso i riempimenti di
    stato.
  - **Per daltonici** sostituisce la coppia rosso/verde su cui si appoggiano i colori
    di stato con blu, ambra, arancio e viola scuro (le tinte di Okabe–Ito, scurite per
    superare 4.5:1 come testo). Ogni stato porta già una parola e una forma, quindi è
    la seconda linea di difesa, non l'unica. Un test rifiuta una palette in cui
    "operativo" non sia blu o "disservizio grave" non abbia blu per distinguersi dal
    verde.
  - **Nero OLED** spegne del tutto lo sfondo (`#000`) per un wallboard sempre acceso.
  - Il pulsante nell'header cicla ancora chiaro, scuro e sistema; premuto su una
    variante torna al chiaro. `tokens.test.ts` tiene ogni variante alla propria soglia
    di contrasto.
- **Identità dell'istanza** (roadmap 4.19). Impostazioni → Aspetto prende anche un
  **colore d'accento**, un **nome dell'istanza** e un **indirizzo del logo**, per una
  dashboard su un monitor in ufficio. L'accento scrive `--color-accent`,
  `--status-accent`, `--primary-foreground` e `--primary-hover` sul documento — il
  testo su un pulsante è quello tra due inchiostri che si legge meglio sul colore
  scelto — e mai un colore di stato, che farebbe mentire la dashboard. Un suggerimento
  avverte quando l'accento è sotto 3:1 rispetto alla pagina, e il tema ad alto
  contrasto mantiene il proprio. Il nome sostituisce quello del prodotto nella barra
  laterale, nel wallboard e nel titolo della scheda; il logo (un indirizzo `https`, o
  un percorso sullo stesso host — mai `data:` né `javascript:`) sostituisce il
  simbolo accanto, e ripiega su quello del prodotto se non si carica. Ciascuno è vuoto
  di default e ripiega per conto suo. L'accento è salvato anche nel browser, così lo
  script inline lo dipinge prima che parta React.

- **Token, non colori per componente.** Ogni colore è una custom property CSS.
  `css/tokens.css` è l'unico file della dashboard a cui è permesso contenere un colore
  letterale, e un test lo impone. La palette chiara sta su `:root` nudo, quella scura
  la sovrascrive in `:root[data-theme="dark"]`, e le stesse sovrascritture sono
  replicate sotto `prefers-color-scheme: dark` protette da
  `:root:not([data-theme="light"])` così "sistema" funziona in entrambe le direzioni.
  Tutti e tre i blocchi dichiarano un set di token identico, e anche questo è
  verificato da un test: un token definito in un solo tema si renderizzerebbe male.
- **I componenti shadcn leggono gli stessi token.** `tokens.css` mappa anche le
  variabili semantiche che le primitive shadcn si aspettano — `--background`,
  `--foreground`, `--primary`, `--border`, `--ring` e le altre — su questa palette,
  così un componente shadcn di serie non richiede nessun override per componente per
  adattarsi al design system. La variante `dark:` di Tailwind è ri-legata, tramite
  `@custom-variant`, dalla classe predefinita `.dark` di shadcn all'attributo
  `[data-theme="dark"]` di questo repo, così il toggle del tema esistente — che
  imposta un attributo, non una classe — continua a pilotarlo. Nulla di questo
  tocca lo script di pre-paint qui sotto, che continua a impostare solo
  `data-theme`.
- **I grafici leggono gli stessi token**, quindi non hanno mai bisogno di una palette
  scura separata.
- **Sistema è il default.** Senza una scelta esplicita il tema segue il sistema
  operativo e reagisce ai suoi cambi dal vivo, senza reload.
- **Persistito due volte**: in `localStorage`, così lo script inline nel `<head>` può
  applicarlo *prima del primo paint* ed evitare il lampo del tema sbagliato; e nella
  tabella delle impostazioni, così un browser nuovo sulla stessa istanza riparte da
  dove avevi lasciato.
- **Palette**: Nocturne, dal prototipo Claude Design. La modalità chiara legge le
  stesse rampe tonali dall'altro capo — nessun colore è stato inventato, comprese le
  cinque tinte di severità, che hanno un valore proprio per tema.

- **Chrome illuminata** (roadmap 7.6), ridimensionata dal redesign calmo: niente
  si anima più in modo ambientale, quindi la griglia di punti e il fascio che
  percorre il bordo non ci sono più. Restano i token (`--gradient-primary`,
  `--gradient-hero-live`, `--shadow-glow`) — la scheda in cima alla pagina dell'incidente
  prende una tinta della severità dell'incidente (di «operativo» una volta risolto) — e le tile dei
  provider il cui bordo risponde al puntatore (`.tile-lit` in `motion.css`).

### 8.2 Localizzazione

Due livelli, con `en` come lingua di partenza e fallback in entrambi:

| Livello | File | Usato da |
|---|---|---|
| Testo delle notifiche | `src/core/i18n/<lang>.json` | entrambe le edizioni |
| Testo della dashboard | `src/ui/web/locales/<lang>.json` | edizione UI |

`src/core/i18n/` non è toccato dallo stack della dashboard; il server continua a
risolvere da sé le stringhe di notifica, in entrambe le edizioni, esattamente come
prima. La dashboard ora risolve le proprie stringhe tramite `react-i18next`,
configurato con `keySeparator: false` e interpolazione a parentesi singola
(`{name}`, non la `{{name}}` predefinita) — le stesse chiavi piatte
`area.subject.variant` e la stessa sintassi dei placeholder che i cataloghi già
usavano. I plurali usano i suffissi di chiave `_one`/`_other` di i18next, non una
coppia con il punto. I cataloghi sono **incorporati nel bundle, non recuperati via
fetch**: `src/ui/web/lib/i18n.ts` importa entrambi i file JSON direttamente, quindi
viaggiano dentro il bundle JS e `GET /locales/:lang.json` non esiste più come
route.

Regole imposte dai test, non solo documentate:

- **Nessun letterale visibile all'utente nel codice.** Ogni stringa è una chiave
  piatta con punti; il valore vive in un catalogo. Output del logger, messaggi di
  `Error`, id degli adapter e percorsi delle route sono rivolti agli sviluppatori e
  restano in inglese semplice.
- **Ogni catalogo ha esattamente l'insieme di chiavi di `en`**, e ogni valore tradotto
  porta gli stessi placeholder nominati della sorgente. Una stringa non può uscire
  tradotta a metà.
- **Ogni chiave che la dashboard richiede esiste** — un errore di battitura si
  renderizzerebbe come la chiave stessa nel browser.
- **Mai comporre una frase da frammenti tradotti.** L'ordine delle parole cambia da
  lingua a lingua, quindi una chiave contiene l'intera frase. I plurali sono chiavi
  separate `_one`/`_other`, non composte nel punto di chiamata; una lingua con più
  forme ha anche quelle (polacco, russo e ucraino aggiungono `_few` e `_many`;
  spagnolo, francese, italiano e portoghese un `_many` per i milioni), una con meno
  ha solo `_other` (giapponese, coreano, cinese), e il test di parità chiede
  esattamente quelle.
- **Il testo tradotto si mette in minuscolo con `lowerCase()`** di `lib/i18n.ts`, mai
  con un `toLowerCase()` nudo: il turco ha due lettere i, e la chiamata nuda sbaglia.
- **Nessun font viene scaricato per giapponese, coreano o cinese.** `--font-cjk` in
  `tokens.css` elenca i caratteri di sistema per ciascuna lingua, dopo Inter.
- **Date, numeri, percentuali e durate** passano da `Intl.*` nella lingua attiva. I
  timestamp delle notifiche sono l'eccezione deliberata: sempre UTC con suffisso
  esplicito, così un operatore che legge avvisi in due lingue non deve mai indovinare.
- La lingua della dashboard e quella delle notifiche sono **impostazioni separate**:
  una UI in inglese può mandare avvisi in italiano.
- Aggiungere una lingua di **notifica** è un file JSON sotto `src/core/i18n/` —
  nessuna modifica al codice. Aggiungere una lingua della **dashboard** è un file
  JSON sotto `src/ui/web/locales/` più una riga di import in
  `src/ui/web/lib/i18n.ts`, perché i cataloghi sono incorporati nel bundle invece
  che scoperti da disco a runtime.

In distribuzione: `en`, `de`, `es`, `fr`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `tr`, `uk`
e `zh`, cioè cinese semplificato (roadmap 5.14, ALE-179, ALE-180, ALE-181). La
risoluzione della lingua è la preferenza salvata, poi `en`. Il selettore sta in
**Impostazioni → Aspetto**, non nell'header: con quattordici lingue una fila di sigle
nella chrome smette di essere un colpo d'occhio e diventa ingombro. Ognuna è
elencata col proprio nome — «Deutsch», non «Tedesco» — perché chi non legge la
lingua attuale cerca la parola della propria.

> Il catalogo italiano ha avuto una revisione madrelingua nella roadmap 5.15; le
> altre lingue sono state scritte sulla sorgente inglese e non l'hanno avuta.

> Le stringhe italiane sono state scritte insieme all'implementazione e non hanno
> avuto una revisione da madrelingua. Vale anche per questo documento.

**Tradurre su una piattaforma** (roadmap 14.10). I cataloghi sono pronti per
[Weblate](https://weblate.org), il cui servizio ospitato ha un piano gratuito per i
progetti open source. Le sue modifiche tornano come pull request su `dev`, attraverso
la stessa CI di tutte le altre. Il progetto su Weblate non è ancora aperto: fino ad
allora le traduzioni arrivano come [normali pull request](../CONTRIBUTING.md#translating).
Servono due componenti, con queste impostazioni:

| Impostazione | Dashboard | Notifiche |
|---|---|---|
| Formato del file | i18next JSON file v4 | JSON file |
| Maschera dei file | `src/ui/web/locales/*.json` | `src/core/i18n/*.json` |
| File base monolingue | `src/ui/web/locales/en.json` | `src/core/i18n/en.json` |
| Modifica del file base | no | no |
| Flag di traduzione | `placeholders:r"\{\w+\}"` | `placeholders:r"\{\w+\}"` |

Entrambi usano `dev` come branch del repository, le pull request di GitHub come
sistema di controllo versione e l'add-on *Customize JSON output* con rientro di due
spazi. Un test tiene i cataloghi tradotti in quel formato, così una pull request
mostra le stringhe cambiate e nient'altro. `en.json` è la sorgente e resta in mano al
repository: le chiavi nuove le aggiunge, lì e in ogni catalogo, la modifica che ne ha
bisogno.

`npm run i18n:glossary` scrive `dist/glossary/<lang>.csv`, i termini fissi del
prodotto (gli stati, la vita di un incidente, la manutenzione) come i cataloghi già li
traducono, pronti da caricare nel glossario di Weblate. Una traduzione che sposta
pixel in una lingua coperta dal controllo visivo ha comunque bisogno che un
maintainer ne approvi il frame.

### 8.3 Accessibilità

La dashboard è la console di un singolo operatore, e quell'operatore può usare
una tastiera, uno screen reader, un'impostazione di contrasto alto, o tutti e tre
(roadmap 5.13). Cosa è garantito, e verificato:

- **Contrasto.** Ogni colore di stato usato come *testo* supera WCAG AA (4.5:1)
  sia sulla pagina sia sulla card, in entrambi i temi — e sulla tinta su cui è
  disegnato, e il testo secondario sul riempimento dei chip. `src/ui/web/css/tokens.test.ts`
  calcola i rapporti da `tokens.css`, così una modifica alla palette che ne rompe
  uno fa fallire la suite invece di essere spedita. L'audit ha trovato due
  difetti reali nel tema scuro: un'interruzione parziale e una grave avevano lo
  stesso colore, e l'*etichetta* di stato leggeva dal grigio quasi-sfondo che
  serve alle barre dei giorni non misurati (1,3:1 — non è testo). Entrambi
  corretti; le barre mantengono quel grigio come token `-fill` separato.
- **Tastiera.** Ogni dialog segue il contratto di Radix — il focus entra
  all'apertura, il Tab resta dentro, Escape chiude, il focus torna al trigger — e
  i dialog accumulati (aggiungi/modifica servizio, rimuovi, diagnostica, regole
  di instradamento) hanno ognuno un test che lo dimostra invece di darlo per
  scontato. Gli elementi cliccabili scritti a mano (una riga di provider, una
  tile ad anello) ricevono un anello di focus visibile da `base.css` a
  specificità zero, sotto quello che una primitiva ha già.
- **Scorciatoie da tastiera** (roadmap 4.17). La grammatica di GitHub e Linear: `g`
  seguito da una lettera porta da qualche parte — `g o` Panoramica, `g p` Provider,
  `g c` Componenti, `g i` Incidenti, `g h` Storico, `g d` Registro delle consegne, `g s` Impostazioni —
  e un tasto da solo fa una cosa: `/` apre la palette, `p` interroga ora, `?` mostra
  la mappa di tutte (anche nella palette). Restano fuori da un campo di testo, da un
  dialogo aperto e da qualunque combinazione con ⌘, Ctrl o Alt, e una `g` dimenticata
  per 1,2 secondi viene dimenticata. Una sola tabella in `lib/shortcuts.ts` guida sia
  il riconoscitore sia la mappa, quindi una scorciatoia che funziona è una
  scorciatoia elencata.
- **Filtri che restano** (roadmap 4.16). Stato, finestra e ricerca degli Incidenti, la
  finestra dello Storico, l'ordinamento e l'interruttore tutti/problemi dei Provider e
  lo stato del Registro delle consegne sono portati dall'indirizzo — un link incollato
  riapre la stessa vista — e ricordati per browser, così il link nella barra laterale
  atterra dove era stato lasciato. La precedenza è: l'indirizzo, poi ciò che era
  ricordato, poi il valore predefinito; una scelta uguale al predefinito viene tolta da
  entrambi, così i link restano corti e un filtro azzerato non ritorna.
- **Screen reader** (roadmap 4.20). `tools/visual-regression.mjs` esegue axe-core
  (WCAG 2.0/2.1 A e AA, 2.2 AA) su ogni schermata che cattura — tutte le viste, entrambi
  i temi, entrambe le lingue — e sulle tre varianti di tema, e fallisce a una
  violazione; una deroga va in `ACCEPTED` con la sua ragione, nel diff. Ha trovato e
  corretto: parole di stato sotto 4.5:1 sulla propria tinta, testo secondario a 3.46:1
  sui chip in scuro, un badge distruttivo a 2.89:1, tre grafici con un nome ma senza
  `role="img"`, un'area dei toast la cui etichetta veniva ignorata e un link il cui nome
  ometteva il numero stampato. Ora anche ciò che il flusso cambia viene detto a voce:
  un'unica area educata nascosta nella shell nomina i provider il cui stato è cambiato
  dall'ultima lettura (tre nominati, gli altri contati), la pila dei toast annuncia ogni
  nuova scheda da sola e una scrittura rifiutata è un avviso.
- **Componenti** (roadmap 4.23). Tutti i componenti di tutti i provider in una tabella,
  i peggiori prima, su `#/components` — "c'è qualcosa che si chiama API giù?" senza
  aprire ogni provider. Il filtro testuale cerca nel nome del componente o del suo
  provider (è così che si trova "eu-west": i componenti non hanno una regione propria),
  e i chip di stato contano quanti ne ha ogni stato; entrambi stanno nell'indirizzo
  come i filtri della 4.16.
- **Modalità incidente** (roadmap 4.22). Finché è aperta un'interruzione grave — su un
  provider né silenziato né in una finestra di manutenzione dichiarata — una banda
  sopra il layout della Panoramica porta l'incidente, da quanto è aperto, chi altro
  coinvolge, gli ultimi aggiornamenti con le note dell'operatore, le annotazioni
  dell'ultimo giorno e un campo "Aggiungi una nota". "Torna alla vista normale" la
  nasconde solo per quell'incidente; il successivo la riporta. Alla risoluzione, una
  striscia di una riga dice quanto è durato per dieci minuti, con un link
  all'incidente per il post-mortem.
- **Ordine della flotta** (roadmap 4.24). "Ordina" sulla Panoramica apre un dialogo in
  cui provider e gruppi si trascinano — o si spostano con le frecce accanto a ogni
  riga — nell'ordine in cui i widget della Panoramica e il wallboard li elencano.
  L'ordine è tenuto dall'istanza (`fleetOrder` e `groupOrder` in `/api/preferences`),
  così lo schermo in ufficio concorda con il portatile che l'ha sistemato; un provider
  aggiunto dopo va in fondo, e "Ordine automatico" lo dimentica.
- **QR code del wallboard** (roadmap 4.26). Un QR code sta nell'angolo del wallboard e
  apre la dashboard sul telefono, alla pagina del provider messo peggio — o alla
  Panoramica quando non c'è nulla che non va. Segue il provider peggiore, non la
  pagina su cui è la rotazione, perché nessuno inquadra un codice che cambia ogni
  quindici secondi. È nero su bianco in ogni tema, perché una fotocamera legge il
  contrasto, e codifica l'indirizzo a cui il wallboard è stato aperto: aprilo
  dall'indirizzo di rete della macchina e non da `localhost`, o il telefono verrà
  mandato a se stesso.
- **Pulse di stato** (roadmap 4.27). Quando lo stream porta il cambio di stato di un
  provider, il suo tile, la sua card o la sua riga emette un anello — rosso per uno stato
  peggiore, verde per uno migliore — per circa due secondi, così un cambiamento non
  passa inosservato in una vista densa. La prima lettura dopo aver aperto la scheda è
  solo un riferimento e non fa pulsare nulla. Con `prefers-reduced-motion` l'anello non
  si propaga: resta fermo per gli stessi due secondi. L'annuncio per lo screen reader
  (roadmap 4.20) dice lo stesso cambiamento a parole.
- **Suono di avviso** (roadmap 4.28). Impostazioni → Aspetto può riprodurre un tono
  breve quando un provider peggiora mentre la scheda è aperta — pensato per un secondo
  monitor. È disattivato di default, con un volume (25, 50 o 100%) e la gravità minima
  che suona ancora (Degradato, Interruzione parziale o Interruzione grave). Il tono è
  sintetizzato, non un file, e scende di tono con la gravità; un tono per aggiornamento,
  per il cambio peggiore al suo interno, mai uno per provider. Una ripresa, e un
  provider che ha appena iniziato o smesso di essere misurato, non suonano. La scelta è
  tenuta in questo browser, non nell'istanza, perché un altoparlante appartiene alla
  macchina su cui la scheda è aperta. I browser tengono una pagina muta finché non è
  stata cliccata una volta; il pulsante **Prova** lo dice se è per questo che è rimasto
  zitto.
- **Panoramica su telefono** (roadmap 4.29). Sotto i 768px la Panoramica si apre su
  una lista pensata per una mano: prima ciò che va controllato, in righe abbastanza
  alte da colpire, e i provider operativi ripiegati sotto un pulsante "Mostra tutti".
  Scorri una riga con un problema a sinistra per silenziarla per 1 o 24 ore (una barra
  Annulla aspetta sei secondi); il menu ⋯ della riga fa lo stesso con le quattro durate
  consuete, per chi non scorre. Tira giù la pagina dall'alto e rilascia per interrogare
  subito — il "Aggiorna ora" dell'intestazione, a portata di pollice. Lo stato è sempre
  scritto accanto all'icona, e il silenziamento è la stessa scrittura delle Impostazioni.
- **Stati vuoti, di caricamento ed errore, rivisti insieme** (roadmap 4.21). L'harness
  visivo cattura anche ogni vista senza nulla configurato, con una flotta tranquilla
  che non ha ancora incidenti, storia o messaggi, e con il backend spento. La passata
  ne ha cambiati tre: una finestra senza letture mostra `—` invece di 0,00% e non
  nomina un provider migliore o peggiore, un server fermo lo dice invece di "Failed
  to fetch", e la Panoramica vuota non offre più una storia di 90 giorni del nulla.
- **La palette dei comandi.** `⌘K` (o `Ctrl+K`) su qualsiasi schermata — oppure
  il pulsante di ricerca nell'header, che porta scritta la scorciatoia perché il
  secondo utilizzo sia da tastiera — apre una
  sola casella di ricerca sopra la console (roadmap 5.4): ogni vista che elenca
  la rail, ogni provider abilitato — cercabile con il nome a schermo o con l'id
  con cui è stato configurato — più **Poll now** e il tema. Un provider apre il
  drawer della vista History (un provider ha anche una pagina sua, `#/providers/<id>`). È montata nella shell e non in una vista,
  così la scorciatoia risponde ovunque, e si apre con le sue viste e le sue
  azioni anche quando la lettura dello stato è fallita.
- **Schermi stretti.** Due soglie, perché la fascia tablet non è un desktop
  piccolo. **Sotto i 768px** il rail esce dal layout — è la primitiva `Sidebar`
  a nasconderlo lì — quindi le quattro viste tra cui un operatore si muove
  diventano una barra di schede fissata in fondo allo schermo; il margine di
  pagina scende da 32px a 16px; ogni dialog si ancora al bordo inferiore come
  foglio invece che al centro dello schermo; le voci dei menu sono alte 44px.
  **Sotto i 1024px** — quindi anche su tablet, dove il rail c'è di nuovo ma la
  pagina non è ancora larga — l'header tiene una riga sola: titolo, pulsante
  a icona della ricerca e controllo del poll, e il pulsante del tema non c'è (il
  tema si sceglie in Settings → Appearance, e su telefono anche nel foglio
  **Altro**, che contiene Impostazioni, log invii e ricerca); l'hero è a una colonna
  invece che testo accanto all'anello di uptime; le righe della flotta, la
  lista della cronologia e le righe degli invii restano una carta o una riga
  impilata invece delle colonne condivise del desktop. Erano quelle colonne a
  far sparire il testo su tablet: cinque tracce in 464px lasciavano il titolo
  dell'hero sovrapposto all'anello e il titolo dell'header troncato a zero.
- **Grafici.** Una fila di barre colorate non dice nulla ad alta voce: le barre
  di uptime, la striscia dei componenti, quella dei poll, la sparkline e l'anello
  del provider portano ognuno un riassunto di una frase ("Stato giornaliero su 90
  giorni: 84 operativi, 3 con problemi, 3 non misurati"), nella lingua attiva. Un
  pallino di stato è nascosto all'albero di accessibilità dove lo stato è scritto
  accanto, e porta lo stato a parole dove non lo è.
- **Movimento.** `prefers-reduced-motion: reduce` appiattisce ogni animazione di
  ingresso, spostamento in hover e pulsazione in `motion.css`, e le view che
  animano in JavaScript controllano la stessa query.
