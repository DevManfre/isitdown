# IsItDown per Alfred

Un workflow [Alfred 5](https://www.alfredapp.com) di sola lettura per la tua istanza di [IsItDown](https://github.com/devmanfre/isitdown) (edizione UI). Scrivi `isd` per vedere quali provider sono giù.

Legge `GET /status` e nient'altro, non condivide codice con il server e non ha dipendenze: lavorano il `curl` di macOS e `osascript -l JavaScript` (JXA), perché macOS non porta `jq` né Python.

## Installazione

Per i workflow serve il Powerpack di Alfred.

```bash
cd integrations/alfred
./build.sh                       # scrive IsItDown.alfredworkflow
open IsItDown.alfredworkflow
```

Alfred chiede poi le due impostazioni qui sotto.

## Uso

| Scrivi | Ottieni |
|---|---|
| `isd` | Tutti i provider abilitati, dal peggiore. Ogni riga ha un'icona per stato (colore e forma) e lo stato a parole nel sottotitolo, con quando è stato controllato l'ultima volta. |
| `isd git` | La stessa lista filtrata per nome, id o parola di stato mentre scrivi (`isd degraded`). |

`↵` apre il provider nella dashboard (`<istanza>/#/providers/<id>`); `⌘C` ne copia l'URL; `⇧` o `⌘Y` ne mostra l'anteprima.

Se l'istanza non è raggiungibile, rifiuta il token o risponde con qualcosa che non ha la forma del `/status` di IsItDown, la lista è un solo elemento che lo dice.

## Configurazione

Apri il workflow in Alfred e clicca **[x]** (Configure Workflow).

| Variabile | Predefinito | |
|---|---|---|
| `isitdown_url` | `http://localhost:3000` | Indirizzo base dell'edizione UI, senza slash finale. |
| `isitdown_token` | vuoto | Facoltativo. Serve solo se l'istanza imposta `API_TOKEN`; viene inviato come `Authorization: Bearer <token>`. Non viene esportato con il workflow e arriva a `curl` dallo stdin, mai dalla riga di comando. |

## Struttura

```
workflow/info.plist      il workflow: Script Filter (parola chiave isd) → Open URL
workflow/isitdown.zsh    curl, poi passa la risposta al JXA qui sotto
workflow/filter.js       JSON → elementi Alfred (funzione pura) e punto d'ingresso JXA
workflow/icons/          un'icona per stato
filter.test.cjs          la logica sotto Node: node --test integrations/alfred/filter.test.cjs
build.sh                 comprime workflow/ in IsItDown.alfredworkflow
```

## Screenshot

<!-- TODO: catturalo su macOS con Alfred aperto su `isd`, un frame con un provider giù. -->

_Screenshot in arrivo._

## Non verificato su questa macchina

Costruito su Linux, che non ha né Alfred né `osascript`. Verificato lì: `info.plist` si legge come property list, la logica del filtro passa i suoi test Node e l'archivio costruito si decomprime con `info.plist` alla radice. Non verificato: il workflow dentro Alfred e il percorso `curl` + JXA su macOS.
