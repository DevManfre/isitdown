# IsItDown for Raycast

A read-only [Raycast](https://raycast.com) extension for your own [IsItDown](https://github.com/devmanfre/isitdown) instance (UI edition): which of the providers you watch are down, without opening the dashboard.

It reads `GET /status` and nothing else, shares no code with the server, and never writes.

## Commands

| Command | What it does |
|---|---|
| **IsItDown Status** | A list of every enabled provider, worst first. Each row carries a status icon (colour *and* shape) and the status in words, so it never relies on colour alone. Type to filter by name, id or status. |
| **IsItDown Menu Bar** | The worst status across all providers as a menu bar icon, with the number of affected providers beside it. The menu lists them; click one to open it. Refreshes every 5 minutes. |

Actions on a provider: **Open in Dashboard** (`↵`), **Copy Dashboard URL**, **Open Overview** (`⌘O`), **Refresh** (`⌘R`).

The dashboard link is the real hash route, `<instance>/#/providers/<id>`.

## Preferences

| Preference | Default | |
|---|---|---|
| **Instance URL** | `http://localhost:3000` | Base address of the UI edition, no trailing slash. |
| **API Token** | empty | Optional. Only needed when the instance sets `API_TOKEN`; sent as `Authorization: Bearer <token>`. A token with the read scope is enough. |

An unreachable instance, a rejected token or an answer that is not IsItDown's each show a plain error with a shortcut to the preferences.

## Install and run

Requires Node 22 or later and Raycast on macOS.

```bash
cd integrations/raycast
npm install
npm run dev
```

`npm run dev` registers the extension in Raycast and reloads it on save. Other scripts: `npm run build` (`ray build -e dist`), `npm run lint`, `npm run fix-lint`. Type-check with `npx tsc --noEmit`.

## Screenshots

<!-- TODO: capture on macOS with Raycast's Window Capture (⌘⇧⌥M): the list, and the menu bar. The Store wants them in metadata/, PNG, 2000×1250. -->

_Screenshots pending._

## Publishing to the Raycast Store (not done yet)

Next step, not part of this folder's job. What the Store asks for:

- A pull request to [`raycast/extensions`](https://github.com/raycast/extensions), adding this folder as `extensions/isitdown/` (the `ray` CLI can `npm run publish` it).
- `author` in `package.json` must be a real Raycast account handle: `ray lint` checks it against raycast.com and currently fails on this one until the handle exists.
- 3 to 6 screenshots in `metadata/` (2000×1250 PNG), a 512×512 icon (`assets/extension-icon.png`, done), `CHANGELOG.md` (done) and `package-lock.json` (done).
- `ray lint` and `ray build` passing, Title Case command titles, MIT license.
- A review by the Raycast team, who may ask for changes before merging.

## Not verified on this machine

Built on Linux: `tsc`, `ray build` and `ray lint` run there; the extension itself needs Raycast on macOS to be seen.
