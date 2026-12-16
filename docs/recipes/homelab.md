# A homelab with Home Assistant

**Ready config:** [`examples/recipes/homelab.yml`](../../examples/recipes/homelab.yml)

The Light edition in a container next to Home Assistant: the outside services
the house leans on, the boxes inside it, and Home Assistant as the place the
news lands.

## What it adds to the base path

- **Outside services** — Tailscale, Docker Hub and Cloudflare from the catalog,
  in place of the base path's three.
- **Two probes on the LAN** — the router with `icmp`, Home Assistant with
  `http`. Its `/api/` answers `401` without a token, which still means it is up,
  so `401` is accepted instead of putting a token in the file
  ([`icmp`](../configuration.md#the-icmp-and-docker-adapters--the-homelabs-own-boxes)).
- **Home Assistant as the channel, two ways:**
  - `mqtt` with `discovery: "true"` — every provider appears in Home Assistant
    on its own, as a binary sensor under one *IsItDown* device, through the
    Mosquitto add-on: no YAML to write, and a provider removed from the file
    disappears from Home Assistant too
    ([3.6](../configuration.md#36-notification-channels)). The retained JSON
    message on `isitdown/<provider>` is still there for anything else that
    listens.
  - `webhook` — a webhook-triggered automation, for "flash the hall light when
    something goes down". The webhook id in the URL is the secret, so the URL
    is a variable.
- **`egress.allow`** — the Light edition reads LAN addresses anyway, with a
  warning at start; listing them says you meant it
  ([3.38](../configuration.md#338-the-egress-policy--what-a-probe-may-reach)).

```yaml
notifications:
  mqtt:
    enabled: true
    brokerUrl: "${MQTT_BROKER_URL}"
    username: "${MQTT_USERNAME}"
    password: "${MQTT_PASSWORD}"
    discovery: "true"
  webhook:
    enabled: true
    url: "${HA_WEBHOOK_URL}"
```

## Variables

| Variable | What |
|---|---|
| `MQTT_BROKER_URL` | `mqtt://homeassistant.local:1883` for the Mosquitto add-on |
| `MQTT_USERNAME` | a Home Assistant user made for IsItDown |
| `MQTT_PASSWORD` | its password |
| `HA_WEBHOOK_URL` | `http://homeassistant.local:8123/api/webhook/<id>` from the automation's trigger |

## Next

- Prefer sensors with no broker? The UI edition serves `/homeassistant` for
  Home Assistant's `rest` integration and writes the YAML for you
  ([6.2](../api.md#62-home-assistant)); the Light edition does not.
- More boxes: a NAS or a database port is a `tcp` probe, a stack of containers
  is the `docker` adapter behind a socket proxy.
