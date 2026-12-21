# IsItDown in the Windows tray

A read-only notification-area icon for your own [IsItDown](https://github.com/devmanfre/isitdown) instance (UI edition): one dot in the colour of the worst status.

One PowerShell script, `isitdown-tray.ps1`. No install, no dependency, no compiled code: it uses the .NET `NotifyIcon` that Windows already has, and runs on Windows PowerShell 5.1 and PowerShell 7. It reads `GET /status` and nothing else, and shares no code with the server.

## What you get

- The icon is drawn at runtime as a filled circle: green operational, yellow degraded, orange partial outage, red major outage, slate no data yet, **grey when the instance cannot be reached**.
- The tooltip is the summary in words (`IsItDown: Major outage, 2 of 31 affected`), so the status never rests on colour alone. Windows caps it at 63 characters; it is truncated, never an error.
- Right-click: the providers that are not operational (click one to open it in the dashboard, `<instance>/#/providers/<id>`), **Open dashboard**, **Exit**. Left-click opens the dashboard.
- Refreshes every 60 seconds.
- `-Balloon` adds a balloon notification when the worst status changes, and when the instance becomes unreachable.

## Run it

```powershell
.\isitdown-tray.ps1 -Url http://isitdown.local:3000
```

| Parameter | Default | |
|---|---|---|
| `-Url` | `$env:ISITDOWN_URL`, else `http://localhost:3000` | Base address of the UI edition. |
| `-Token` | `$env:ISITDOWN_TOKEN` | Optional. Only needed when the instance sets `API_TOKEN`; sent as `Authorization: Bearer <token>`. |
| `-Balloon` | off | Balloon notification on a change. |
| `-IntervalSeconds` | `60` | Refresh period, 10 at the least. |

To keep the token out of a shortcut's command line, set `ISITDOWN_TOKEN` as a user environment variable instead of passing `-Token`.

## Start with Windows

Press `Win+R`, type `shell:startup`, and in that folder create a shortcut whose target is:

```
powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\path\to\isitdown-tray.ps1" -Url http://isitdown.local:3000 -Balloon
```

`-WindowStyle Hidden` hides the console (it can flash for a moment as it starts); `-ExecutionPolicy Bypass` applies to this launch only and changes no system setting. Use `pwsh.exe` in place of `powershell.exe` for PowerShell 7. New tray icons often land in the overflow flyout (`^`): drag it onto the bar once to keep it visible.

## Screenshots

The menu, opened against an instance started with `DEMO_SEED=true`, on Windows PowerShell 5.1:

![The IsItDown tray menu: a heading with the worst status, the one provider in trouble, Open dashboard and Exit](../../docs/img/integrations/windows-tray-menu.png)

Its heading is the same summary the icon's tooltip shows.

## What was verified

On Windows 11 through WSL2, with a stand-in HTTP server answering a `/status` body: the script parses under Windows PowerShell 5.1 with no errors, starts hidden, stays alive and polls on its timer, sending the bearer token. Not verified: PowerShell 7 (not installed there; the script avoids `??`, ternaries and other 7-only syntax). The menu above was rendered by this script against a demo instance and looked at; the icon in the notification area, its tooltip and the balloon have not been.
