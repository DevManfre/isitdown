# Sviluppare su API di AI

**Config pronto:** [`examples/recipes/ai-developer.yml`](../../examples/recipes/ai-developer.yml)

Quando il modello comincia a restituire errori, sapere se è il tuo codice o il
provider prima di metterti a fare debug.

## Cosa aggiunge al percorso base

- **I provider dei modelli** — Anthropic, OpenAI e Hugging Face, più GitHub per
  il codice. Hugging Face pubblica su Better Stack invece che su Statuspage: un
  `adapter` diverso, le stesse quattro righe.
- **`confirmSamples: 2`** — le API dei modelli oscillano tra degradato e
  operativo più della media, quindi un cambiamento deve reggere per due letture
  prima di notificare. Costa un intervallo di polling di ritardo.

```yaml
confirmSamples: 2

services:
  - id: hugging-face
    name: Hugging Face
    adapter: betterstack
    baseUrl: https://status.huggingface.co
```

## Variabili

| Variabile | Cosa |
|---|---|
| `TELEGRAM_BOT_TOKEN` | il token del bot, da @BotFather |
| `TELEGRAM_CHAT_ID` | la chat in cui scrive |

## Poi

- Nel catalogo ci sono anche Mistral AI, Cohere, Groq e Pinecone.
- Ti interessa solo l'API, non l'app di chat? Elenca i componenti che usi sotto
  `components` e imposta `scopeToComponents: true`
  ([guardare solo una parte di un provider](../configuration.it.md#monitorare-solo-una-parte-di-un-provider)).
