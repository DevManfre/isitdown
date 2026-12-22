# IsItDown nella system tray di Windows

Un'icona di sola lettura nell'area di notifica per la tua istanza di [IsItDown](https://github.com/devmanfre/isitdown) (edizione UI): un punto del colore dello stato peggiore.

Un solo script PowerShell, `isitdown-tray.ps1`. Nessuna installazione, nessuna dipendenza, nessun codice compilato: usa il `NotifyIcon` di .NET che Windows ha già, e gira su Windows PowerShell 5.1 e su PowerShell 7. Legge `GET /status` e nient'altro, e non condivide codice con il server.

## Cosa ottieni

- L'icona è disegnata a runtime come un cerchio pieno: verde operativo, giallo degradato, arancione interruzione parziale, rosso interruzione grave, ardesia nessun dato, **grigio quando l'istanza non è raggiungibile**.
- Il tooltip è il riepilogo a parole (`IsItDown: Major outage, 2 of 31 affected`), quindi lo stato non poggia mai sul solo colore. Windows lo limita a 63 caratteri; viene troncato, mai un errore.
- Clic destro: i provider non operativi (clicca per aprirlo nella dashboard, `<istanza>/#/providers/<id>`), **Open dashboard**, **Exit**. Il clic sinistro apre la dashboard.
- Si aggiorna ogni 60 secondi.
- `-Balloon` aggiunge una notifica a fumetto quando lo stato peggiore cambia e quando l'istanza diventa irraggiungibile.

## Avvio

```powershell
.\isitdown-tray.ps1 -Url http://isitdown.local:3000
```

| Parametro | Predefinito | |
|---|---|---|
| `-Url` | `$env:ISITDOWN_URL`, altrimenti `http://localhost:3000` | Indirizzo base dell'edizione UI. |
| `-Token` | `$env:ISITDOWN_TOKEN` | Facoltativo. Serve solo se l'istanza imposta `API_TOKEN`; viene inviato come `Authorization: Bearer <token>`. |
| `-Balloon` | disattivo | Notifica a fumetto a ogni cambio. |
| `-IntervalSeconds` | `60` | Periodo di aggiornamento, almeno 10. |

Per tenere il token fuori dalla riga di comando di un collegamento, imposta `ISITDOWN_TOKEN` come variabile d'ambiente utente invece di passare `-Token`.

## Avvio con Windows

Premi `Win+R`, scrivi `shell:startup`, e in quella cartella crea un collegamento che ha come destinazione:

```
powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\percorso\isitdown-tray.ps1" -Url http://isitdown.local:3000 -Balloon
```

`-WindowStyle Hidden` nasconde la console (può lampeggiare un attimo all'avvio); `-ExecutionPolicy Bypass` vale solo per questo avvio e non cambia nessuna impostazione di sistema. Usa `pwsh.exe` al posto di `powershell.exe` per PowerShell 7. Le nuove icone finiscono spesso nel menu a comparsa (`^`): trascinala sulla barra una volta per tenerla visibile.

## Screenshot

Il menu, aperto su un'istanza avviata con `DEMO_SEED=true`, con Windows PowerShell 5.1:

![Il menu di IsItDown nella tray: un'intestazione con lo stato peggiore, l'unico provider in difficoltà, Open dashboard ed Exit](../../docs/img/integrations/windows-tray-menu.png)

L'intestazione è lo stesso riepilogo che mostra il tooltip dell'icona.

## Cosa è stato verificato

Su Windows 11 tramite WSL2, con un server HTTP di prova che risponde con un corpo `/status`: lo script si analizza senza errori sotto Windows PowerShell 5.1, parte nascosto, resta vivo e interroga alla scadenza del timer, inviando il bearer token. Non verificato: PowerShell 7 (lì non è installato; lo script evita `??`, ternari e ogni altra sintassi solo-7). Il menu qui sopra è stato disegnato da questo script contro un'istanza demo e guardato; l'icona nell'area di notifica, il suo tooltip e il fumetto no.
