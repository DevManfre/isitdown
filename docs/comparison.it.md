[← README](../README.it.md)

## 14. Confronto con le alternative

**Ultimo controllo: 2026-12-15.** Prezzi, numeri e date di rilascio cambiano;
ogni cifra qui sotto rimanda a dove è stata letta. Questa pagina viene
ricontrollata prima di ogni rilascio major.

IsItDown risponde a una domanda: *un servizio da cui dipendo è giù, per sua
stessa ammissione?* Legge le status page pubbliche dei fornitori, sulla tua
macchina, e ti avvisa quando una cambia. Quasi tutti gli strumenti con cui
viene confrontato rispondono a un'altra domanda — *il mio servizio è su?* —
sondandolo. Servono entrambe, e a molti conviene usarne uno per tipo.

### 14.1 In sintesi

| | Legge le status page dei fornitori | Sonda i tuoi endpoint | Dove gira | Licenza | Prezzo |
|---|---|---|---|---|---|
| **IsItDown** | Sì — 207 nel catalogo, più qualunque pagina Statuspage, instatus, Better Stack, cState… dall'URL | Sì: HTTP, TCP, ICMP, DNS, Docker, IMAP | La tua macchina (container) | MIT | Gratis |
| [StatusGator](https://statusgator.com/) | Sì — oltre 13.570 servizi | No | Hosted | Proprietaria | Piano gratuito; a pagamento da 79 $/mese ([piani](https://statusgator.com/plans)) |
| [IsDown](https://isdown.app/) | Sì — oltre 6.320 servizi | No | Hosted | Proprietaria | Prova di 14 giorni; da 27 $/mese ([prezzi](https://isdown.app/pricing)) |
| [Uptime Kuma](https://github.com/louislam/uptime-kuma) | No | Sì: HTTP, keyword, JSON, TCP, ping, DNS, push, Docker… | La tua macchina | MIT | Gratis |
| [Gatus](https://github.com/TwiN/gatus) | No | Sì: HTTP, ICMP, TCP, UDP, DNS, gRPC, SSH, TLS… | La tua macchina | Apache-2.0 | Gratis |
| [Upptime](https://github.com/upptime/upptime) | No | Sì: HTTP, da GitHub Actions | GitHub (Actions, Issues, Pages) | MIT | Gratis |
| [Statping-ng](https://github.com/statping-ng/statping-ng) | No | Sì: HTTP, TCP | La tua macchina | GPL-3.0 | Gratis |

| | Canali di notifica | Storia | Pagina di stato pubblica |
|---|---|---|---|
| **IsItDown** | 33, da Telegram e ntfy a PagerDuty, MQTT e annotazioni Grafana | Letture grezze per `retentionDays` (120 di default), rollup giornalieri oltre | Sì, con privacy per provider ([3.18](configuration.it.md#318-la-pagina-di-stato-pubblica)) |
| StatusGator | Slack, Teams, Discord, Google Chat, email, SMS, PagerDuty, Opsgenie, webhook… | Da 1 mese (gratis) a 24 mesi, secondo il piano | Sì, da 1 a 5 board secondo il piano |
| IsDown | Oltre 20; PagerDuty, Opsgenie e webhook dal piano Premium | 6–24 mesi, secondo il piano | Sì, da 2 a illimitate secondo il piano |
| Uptime Kuma | Oltre 90 | Non documentata | Sì, più d'una, ognuna sul suo dominio |
| Gatus | Circa 40 | Ultimi 100 risultati per endpoint di default (configurabile) | Sì |
| Upptime | Slack, Teams, Telegram, Discord, gateway email e SMS… | Ogni controllo, in git | Sì, su GitHub Pages |
| Statping-ng | Email, Slack, Twilio e altri | Non documentata | Sì |

Fonti: i README e le pagine dei rilasci dei progetti, e le pagine dei prezzi
dei fornitori, tutte lette il 2026-12-15.

### 14.2 Dove vince l'altro

- **StatusGator** — una sessantina di volte i fornitori, senza niente da far
  girare. Gli avvisi precoci raccolti dagli utenti possono scattare prima che un
  fornitore ammetta il problema; IsItDown sa solo quello che dice la pagina, più
  quello che misurano le tue sonde. Account di team e storia lunga sono inclusi
  nel piano.
- **IsDown** — lo stesso, a meno: migliaia di fornitori, niente da gestire,
  status page a cui possono iscriversi i tuoi clienti.
- **Qualunque servizio hosted, per il failover** — quando la tua rete o la tua
  macchina sono giù, un IsItDown self-hosted è giù con loro e non può dirtelo.
  Un controllo hosted continua a guardare da fuori.
- **Uptime Kuma** — la scelta migliore per sondare i tuoi servizi: più tipi di
  monitor, oltre 90 servizi di notifica, un'interfaccia curata e una community
  molto grande. Le sonde di IsItDown servono a verificare la pagina di un
  fornitore, non a sostituire Kuma.
- **Gatus** — asserzioni sulla risposta (body, scadenza del certificato, tempo
  di risposta) scritte come configurazione, in un ingombro minimo.
- **Upptime** — nessuna infrastruttura, e una status page pubblica gratuita la
  cui storia intera è un log di git.
- **Statping-ng** — un piccolo binario unico con una status page integrata. Il
  suo ultimo rilascio, v0.93.0, è del 2025-06-04, e da allora non c'è stato
  nessun commit ([commit](https://github.com/statping-ng/statping-ng/commits)).

### 14.3 Dove si colloca IsItDown

- Dipendi da fornitori (un hosting del codice, una CDN, un processore di
  pagamenti, un'API di modelli) e vuoi sapere quando sono *loro* a dire di
  essere giù — senza abbonamento, e senza mandare a terzi la lista dei tuoi
  fornitori.
- Vuoi averlo accanto a qualche sonda delle tue macchine, in un posto solo, con
  componenti, incidenti e manutenzioni del fornitore invece di un solo bit
  su/giù.
- Vuoi sapere con quanto ritardo arriva la notizia: il tempo fra la pubblicazione
  di un incidente e la lettura da parte di IsItDown è misurato e pubblicato, per
  adapter ([15](detection.it.md)).
- Usi già uno degli strumenti sopra: `isitdown import` legge un export di Uptime
  Kuma, Gatus, Statping o StatusGator ([10.3](cli.it.md#103-isitdown-import)).

Qualcosa qui è superato o ingiusto verso un progetto? Apri una issue — lo scopo
di questa pagina è essere corretta.
