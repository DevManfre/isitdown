# Un homelab con Home Assistant

**Config pronto:** [`examples/recipes/homelab.yml`](../../examples/recipes/homelab.yml)

L'edizione Light in un container accanto a Home Assistant: i servizi esterni su
cui la casa si appoggia, le macchine al suo interno, e Home Assistant come posto
in cui arrivano le notizie.

## Cosa aggiunge al percorso base

- **Servizi esterni** — Tailscale, Docker Hub e Cloudflare dal catalogo, al
  posto dei tre del percorso base.
- **Due sonde in LAN** — il router con `icmp`, Home Assistant con `http`. Il suo
  `/api/` risponde `401` senza token, il che vuol dire comunque che è su: `401`
  viene accettato invece di mettere un token nel file
  ([`icmp`](../configuration.it.md#gli-adapter-icmp-e-docker--le-macchine-dellhomelab)).
- **Home Assistant come canale, in due modi:**
  - `mqtt` — un messaggio JSON retained per provider su `isitdown/<provider>`,
    verso l'add-on Mosquitto. Un sensore MQTT in Home Assistant lo legge;
    essendo retained, sa com'è messo ogni provider anche dopo un riavvio.
  - `webhook` — un'automazione attivata da webhook, per "fai lampeggiare la luce
    dell'ingresso quando qualcosa cade". L'id del webhook nell'URL è il segreto,
    quindi l'URL è una variabile.
- **`egress.allow`** — l'edizione Light legge comunque gli indirizzi in LAN, con
  un avviso all'avvio; elencarli dice che lo volevi
  ([3.38](../configuration.it.md#338-la-policy-di-uscita--cosa-può-raggiungere-una-sonda)).

```yaml
notifications:
  mqtt:
    enabled: true
    brokerUrl: "${MQTT_BROKER_URL}"
    username: "${MQTT_USERNAME}"
    password: "${MQTT_PASSWORD}"
  webhook:
    enabled: true
    url: "${HA_WEBHOOK_URL}"
```

## Variabili

| Variabile | Cosa |
|---|---|
| `MQTT_BROKER_URL` | `mqtt://homeassistant.local:1883` per l'add-on Mosquitto |
| `MQTT_USERNAME` | un utente di Home Assistant creato per IsItDown |
| `MQTT_PASSWORD` | la sua password |
| `HA_WEBHOOK_URL` | `http://homeassistant.local:8123/api/webhook/<id>` dal trigger dell'automazione |

## Poi

- Preferisci sensori senza broker? L'edizione UI serve `/homeassistant` per
  l'integrazione `rest` di Home Assistant e scrive lo YAML al posto tuo
  ([6.2](../api.it.md#62-home-assistant)); l'edizione Light no.
- Altre macchine: un NAS o la porta di un database sono una sonda `tcp`, uno
  stack di container è l'adapter `docker` dietro un socket proxy.
