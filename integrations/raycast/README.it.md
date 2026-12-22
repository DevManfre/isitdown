# IsItDown per Raycast

Un'estensione [Raycast](https://raycast.com) di sola lettura per la tua istanza di [IsItDown](https://github.com/devmanfre/isitdown) (edizione UI): quali dei provider che osservi sono giù, senza aprire la dashboard.

Legge `GET /status` e nient'altro, non condivide codice con il server e non scrive mai.

## Comandi

| Comando | Cosa fa |
|---|---|
| **IsItDown Status** | Una lista di tutti i provider abilitati, dal peggiore. Ogni riga ha un'icona di stato (colore *e* forma) e lo stato a parole, quindi non si affida mai al solo colore. Scrivi per filtrare per nome, id o stato. |
| **IsItDown Menu Bar** | Lo stato peggiore tra tutti i provider come icona nella barra dei menu, con accanto il numero di provider coinvolti. Il menu li elenca; cliccane uno per aprirlo. Si aggiorna ogni 5 minuti. |

Azioni su un provider: **Open in Dashboard** (`↵`), **Copy Dashboard URL**, **Open Overview** (`⌘O`), **Refresh** (`⌘R`).

Il link alla dashboard è la vera rotta con hash, `<istanza>/#/providers/<id>`.

## Preferenze

| Preferenza | Predefinito | |
|---|---|---|
| **Instance URL** | `http://localhost:3000` | Indirizzo base dell'edizione UI, senza slash finale. |
| **API Token** | vuoto | Facoltativo. Serve solo se l'istanza imposta `API_TOKEN`; viene inviato come `Authorization: Bearer <token>`. Basta un token con lo scope di lettura. |

Un'istanza irraggiungibile, un token rifiutato o una risposta che non è di IsItDown mostrano ciascuno un errore chiaro con la scorciatoia alle preferenze.

## Installazione ed esecuzione

Servono Node 22 o successivo e Raycast su macOS.

```bash
cd integrations/raycast
npm install
npm run dev
```

`npm run dev` registra l'estensione in Raycast e la ricarica a ogni salvataggio. Altri script: `npm run build` (`ray build -e dist`), `npm run lint`, `npm run fix-lint`. Controllo dei tipi con `npx tsc --noEmit`.

## Screenshot

<!-- TODO: catturali su macOS con Window Capture di Raycast (⌘⇧⌥M): la lista e la barra dei menu. Lo Store li vuole in metadata/, PNG, 2000×1250. -->

_Screenshot in arrivo._

## Pubblicazione sul Raycast Store (non ancora fatta)

Passo successivo, fuori dal compito di questa cartella. Cosa chiede lo Store:

- Una pull request a [`raycast/extensions`](https://github.com/raycast/extensions) che aggiunge questa cartella come `extensions/isitdown/` (la CLI `ray` la prepara con `npm run publish`).
- `author` in `package.json` deve essere l'handle di un vero account Raycast: `ray lint` lo verifica su raycast.com e per ora fallisce su questo finché l'handle non esiste.
- Da 3 a 6 screenshot in `metadata/` (PNG 2000×1250), un'icona 512×512 (`assets/extension-icon.png`, fatta), `CHANGELOG.md` (fatto) e `package-lock.json` (fatto).
- `ray lint` e `ray build` che passano, titoli dei comandi in Title Case, licenza MIT.
- La revisione del team Raycast, che può chiedere modifiche prima del merge.

## Non verificato su questa macchina

Costruita su Linux: `tsc`, `ray build` e `ray lint` girano lì; l'estensione vera e propria richiede Raycast su macOS per essere vista.
