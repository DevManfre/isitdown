[← README](../README.it.md)

## 15. Ritardo di rilevamento

Quanto tempo dopo la pubblicazione di un incidente IsItDown lo legge? Questa
pagina è la risposta misurata, per adapter, sugli ultimi 90 giorni. La rigenera
un job pianificato ([9.4](development.it.md#94-test-e-controlli)), non una mano.

### 15.1 Le cifre

<!-- detection:begin -->
**Aggiornato il 2027-01-01.** 2,0 ore di osservazione in 1 sessioni dal 2027-01-01; 8320 letture, di cui 49 fallite.

| Adapter | Pagine osservate | Incidenti misurati | Ritardo mediano | Caso peggiore | Nota |
|---|---:|---:|---:|---:|---|
| `statuspage` | 176 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `betterstack` | 9 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `rss` | 9 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `datadog` | 3 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `instatus` | 2 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `sorry` | 2 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `uptimecom` | 2 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `aws` | 1 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `azure` | 1 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `cstate` | 1 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `gcp` | 1 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
| `slack` | 1 | 0 | — | — | nessun nuovo incidente durante l'osservazione |
<!-- detection:end -->

Guarda il conteggio prima della mediana: la mediana di un incidente è un
incidente.

### 15.2 Come si misura

- Per alcune ore al giorno un job legge ogni pagina del catalogo incluso con gli
  stessi adapter del prodotto, ogni tre minuti — il valore predefinito di
  `pollIntervalMinutes`.
- Un incidente è misurato quando viene pubblicato *mentre il job osserva*. Il
  ritardo va dall'orario di pubblicazione dichiarato dalla pagina alla fine della
  prima lettura che lo conteneva, cioè la definizione usata dalla dashboard
  ([7.8](how-it-works.it.md#78-quanto-velocemente-viene-rilevato-un-incidente)).
- Un incidente già aperto alla prima lettura di una pagina resta fuori, e così
  uno vecchio riaperto più tardi: nessuno osservava quando sono stati pubblicati.
- Una lettura fallita non viene corretta. L'incidente aspetta la successiva, come
  farebbe sulla tua macchina.

Con una lettura ogni tre minuti e nient'altro di mezzo, la mediana sarebbe circa
un minuto e mezzo e il caso peggiore circa tre. Ciò che supera questi valori è la
cache del fornitore, una lettura fallita o una lenta.

### 15.3 Cosa non dice

- **Non quanto in fretta i fornitori ammettono un problema.** L'orologio parte
  quando il fornitore pubblica, non quando il servizio si rompe. Solo una
  tua sonda può vedere quel secondo intervallo.
- **Non quando vieni avvisato.** Ore di silenzio, instradamento e riepiloghi
  vengono dopo la lettura, e sono configurazione tua.
- **Alcuni adapter non si possono misurare.** Le pagine RSS, Instatus, Better
  Stack, Uptime.com, AWS e Azure danno l'orario in cui un incidente è *iniziato*,
  non quello in cui è stato pubblicato. Sono lette con la stessa cadenza, ma la
  tabella non riporta un ritardo invece di inventarne uno.
- **Gli incidenti brevi possono sfuggire.** Uno aperto e chiuso fra due letture
  non compare in nessuna cifra.
- **Dipende da due orologi.** Quello del fornitore e quello del job; quando il
  primo è avanti, il ritardo conta come zero.
- **Le ore non sono tutta la giornata.** Il job osserva nel pomeriggio UTC,
  che copre l'orario di lavoro sia in Europa sia nelle Americhe.
