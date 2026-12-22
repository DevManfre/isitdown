# IsItDown for Alfred

A read-only [Alfred 5](https://www.alfredapp.com) workflow for your own [IsItDown](https://github.com/devmanfre/isitdown) instance (UI edition). Type `isd` to see which providers are down.

It reads `GET /status` and nothing else, shares no code with the server, and needs no dependency: macOS's own `curl` and `osascript -l JavaScript` (JXA) do the work, because macOS ships no `jq` or Python.

## Install

Alfred's Powerpack is required for workflows.

```bash
cd integrations/alfred
./build.sh                       # writes IsItDown.alfredworkflow
open IsItDown.alfredworkflow
```

Alfred then asks for the two settings below.

## Use

| You type | You get |
|---|---|
| `isd` | Every enabled provider, worst first. Each row has a per-status icon (colour and shape) and the status in words in the subtitle, with when it was last checked. |
| `isd git` | The same list filtered by name, id or status word as you type (`isd degraded`). |

`↵` opens the provider in the dashboard (`<instance>/#/providers/<id>`); `⌘C` copies its URL; `⇧` or `⌘Y` previews it.

If the instance cannot be reached, rejects the token, or answers something that is not IsItDown's `/status` shape, the list is one item that says so.

## Configuration

Open the workflow in Alfred and click **[x]** (Configure Workflow).

| Variable | Default | |
|---|---|---|
| `isitdown_url` | `http://localhost:3000` | Base address of the UI edition, no trailing slash. |
| `isitdown_token` | empty | Optional. Only needed when the instance sets `API_TOKEN`; sent as `Authorization: Bearer <token>`. It is not exported with the workflow, and it reaches `curl` on stdin, never on the command line. |

## Layout

```
workflow/info.plist      the workflow: Script Filter (keyword isd) → Open URL
workflow/isitdown.zsh    curl, then hands the answer to the JXA below
workflow/filter.js       pure JSON → Alfred items, plus the JXA entry point
workflow/icons/          one icon per status
filter.test.cjs          the logic under Node: node --test integrations/alfred/filter.test.cjs
build.sh                 zips workflow/ into IsItDown.alfredworkflow
```

## Screenshots

<!-- TODO: capture on macOS with Alfred open on `isd`, one frame with a provider down. -->

_Screenshot pending._

## Not verified on this machine

Built on Linux, which has neither Alfred nor `osascript`. Verified there: `info.plist` parses as a property list, the filter logic passes its Node tests, and the built archive unzips with `info.plist` at its root. Not verified: the workflow running inside Alfred, and the `curl` + JXA path on macOS.
