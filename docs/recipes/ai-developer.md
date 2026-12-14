# Building on AI APIs

**Ready config:** [`examples/recipes/ai-developer.yml`](../../examples/recipes/ai-developer.yml)

When the model starts returning errors, know whether it is your code or the
provider before you start debugging.

## What it adds to the base path

- **The model providers** — Anthropic, OpenAI and Hugging Face, plus GitHub for
  the code. Hugging Face publishes on Better Stack rather than Statuspage: a
  different `adapter`, the same four lines.
- **`confirmSamples: 2`** — model APIs move between degraded and operational
  more than most, so a change has to hold for two polls before it notifies. It
  costs one poll interval of delay.

```yaml
confirmSamples: 2

services:
  - id: hugging-face
    name: Hugging Face
    adapter: betterstack
    baseUrl: https://status.huggingface.co
```

## Variables

| Variable | What |
|---|---|
| `TELEGRAM_BOT_TOKEN` | the bot's token, from @BotFather |
| `TELEGRAM_CHAT_ID` | the chat it posts to |

## Next

- Mistral AI, Cohere, Groq and Pinecone are in the catalog too.
- Only the API matters, not the chat app? List the components you use under
  `components` and set `scopeToComponents: true`
  ([watching only part of a provider](../configuration.md#watching-only-part-of-a-provider)).
