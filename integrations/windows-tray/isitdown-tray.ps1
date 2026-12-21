<#
.SYNOPSIS
  IsItDown in the Windows notification area: one coloured dot for the worst status.

.DESCRIPTION
  Read-only client of an IsItDown UI edition's GET /status. Draws the tray icon
  at runtime (a filled circle in the worst status colour), keeps a tooltip with
  a summary, and lists the providers that are not operational in the context
  menu. Works on Windows PowerShell 5.1 and PowerShell 7. Shares no code with
  the server: it reads the documented JSON only.

.PARAMETER Url
  Base address of the instance. Falls back to $env:ISITDOWN_URL, then http://localhost:3000.

.PARAMETER Token
  Optional API token, sent as "Authorization: Bearer <token>". Falls back to $env:ISITDOWN_TOKEN.

.PARAMETER Balloon
  Show a balloon notification when the worst status changes.

.PARAMETER IntervalSeconds
  Refresh period. Default 60.

.EXAMPLE
  powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File isitdown-tray.ps1 -Url http://isitdown.local:3000 -Balloon
#>
param(
  [string]$Url = $env:ISITDOWN_URL,
  [string]$Token = $env:ISITDOWN_TOKEN,
  [switch]$Balloon,
  [int]$IntervalSeconds = 60
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Url)) { $Url = 'http://localhost:3000' }
$Url = $Url.Trim().TrimEnd('/')

# Windows PowerShell 5.1 negotiates TLS 1.0/1.1 by default; an https instance needs 1.2.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# Worst first. `unknown` sits below a real fault and above operational, like the dashboard headline.
$Order = @('major_outage', 'partial_outage', 'degraded', 'unknown', 'operational')
$Label = @{
  operational    = 'Operational'
  degraded       = 'Degraded'
  partial_outage = 'Partial outage'
  major_outage   = 'Major outage'
  unknown        = 'No data yet'
}
$Colour = @{
  operational    = [System.Drawing.Color]::FromArgb(52, 211, 153)
  degraded       = [System.Drawing.Color]::FromArgb(251, 191, 36)
  partial_outage = [System.Drawing.Color]::FromArgb(251, 146, 60)
  major_outage   = [System.Drawing.Color]::FromArgb(248, 113, 113)
  unknown        = [System.Drawing.Color]::FromArgb(148, 163, 184)
  unreachable    = [System.Drawing.Color]::FromArgb(107, 114, 128)
}

function New-DotIcon([System.Drawing.Color]$Fill) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)
    $brush = New-Object System.Drawing.SolidBrush $Fill
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(160, 15, 23, 42)), 2
    $g.FillEllipse($brush, 3, 3, 26, 26)
    $g.DrawEllipse($pen, 3, 3, 26, 26)
    $brush.Dispose(); $pen.Dispose()
    $hIcon = $bmp.GetHicon()
    $tmp = [System.Drawing.Icon]::FromHandle($hIcon)
    $icon = $tmp.Clone()   # own copy, so the native handle can be released
    $tmp.Dispose()
    return @{ Icon = $icon; Handle = $hIcon }
  } finally {
    $g.Dispose(); $bmp.Dispose()
  }
}

Add-Type -Namespace IsItDown -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
public static extern bool DestroyIcon(System.IntPtr handle);
'@

function Get-Status {
  $headers = @{ Accept = 'application/json' }
  if (-not [string]::IsNullOrWhiteSpace($Token)) { $headers['Authorization'] = 'Bearer ' + $Token.Trim() }
  # -UseBasicParsing is harmless on 5.1 (no IE engine needed) and ignored on 7.
  $body = Invoke-RestMethod -Uri ($Url + '/status') -Headers $headers -Method Get -TimeoutSec 10 -UseBasicParsing
  if ($null -eq $body -or $null -eq $body.PSObject.Properties['providers']) { throw 'Unexpected /status response' }
  $list = @()
  foreach ($p in @($body.providers)) {
    if ($null -eq $p.PSObject.Properties['overallStatus'] -or $Order -notcontains [string]$p.overallStatus) { throw 'Unexpected /status response' }
    if ($p.enabled -eq $true) {
      $list += [pscustomobject]@{ Id = [string]$p.id; Name = [string]$p.name; Status = [string]$p.overallStatus }
    }
  }
  return $list
}

function Get-Worst($Providers) {
  if ($Providers.Count -eq 0) { return 'unknown' }
  $worst = 'operational'
  foreach ($p in $Providers) {
    if ([array]::IndexOf($Order, $p.Status) -lt [array]::IndexOf($Order, $worst)) { $worst = $p.Status }
  }
  return $worst
}

function Limit-Text([string]$Text, [int]$Max) {
  if ($Text.Length -le $Max) { return $Text }
  return $Text.Substring(0, $Max - 1) + [char]0x2026
}

function Open-Link([string]$Target) { Start-Process $Target }

$tray = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$tray.ContextMenuStrip = $menu
$tray.Visible = $true
$script:lastWorst = $null
$script:iconHandle = [IntPtr]::Zero
$script:currentIcon = $null

function Set-TrayIcon([System.Drawing.Color]$Fill) {
  $made = New-DotIcon $Fill
  $tray.Icon = $made.Icon
  if ($null -ne $script:currentIcon) { $script:currentIcon.Dispose() }
  if ($script:iconHandle -ne [IntPtr]::Zero) { [void][IsItDown.Native]::DestroyIcon($script:iconHandle) }
  $script:currentIcon = $made.Icon
  $script:iconHandle = $made.Handle
}

function Update-Menu($Providers, [string]$Heading) {
  $menu.Items.Clear()
  $head = $menu.Items.Add($Heading)
  $head.Enabled = $false
  foreach ($p in ($Providers | Where-Object { $_.Status -ne 'operational' } |
      Sort-Object @{ Expression = { [array]::IndexOf($Order, $_.Status) } }, Name)) {
    $item = $menu.Items.Add((Limit-Text ($p.Name + ' - ' + $Label[$p.Status]) 60))
    $item.Tag = $Url + '/#/providers/' + [Uri]::EscapeDataString($p.Id)
    $item.Add_Click({ param($s, $e) Open-Link ([string]$s.Tag) })
  }
  [void]$menu.Items.Add('-')
  $open = $menu.Items.Add('Open dashboard')
  $open.Add_Click({ Open-Link $Url })
  $exit = $menu.Items.Add('Exit')
  $exit.Add_Click({
      $timer.Stop(); $tray.Visible = $false; $tray.Dispose()
      [System.Windows.Forms.Application]::ExitThread()
    })
}

function Update-Tray {
  try {
    $providers = @(Get-Status)
    $worst = Get-Worst $providers
    $bad = @($providers | Where-Object { $_.Status -ne 'operational' })
    if ($providers.Count -eq 0) { $summary = 'IsItDown: no providers yet' }
    elseif ($bad.Count -eq 0) { $summary = 'IsItDown: all ' + $providers.Count + ' operational' }
    else { $summary = 'IsItDown: ' + $Label[$worst] + ', ' + $bad.Count + ' of ' + $providers.Count + ' affected' }
    Set-TrayIcon $Colour[$worst]
    $tray.Text = Limit-Text $summary 63        # NotifyIcon.Text throws above 63 characters
    Update-Menu $providers $summary
    if ($Balloon -and $null -ne $script:lastWorst -and $script:lastWorst -ne $worst) {
      $tray.BalloonTipTitle = 'IsItDown'
      $tray.BalloonTipText = $Label[$script:lastWorst] + ' -> ' + $Label[$worst]
      $tray.ShowBalloonTip(5000)
    }
    $script:lastWorst = $worst
  } catch {
    Set-TrayIcon $Colour['unreachable']
    $tray.Text = Limit-Text ('IsItDown: unreachable (' + $Url + ')') 63
    Update-Menu @() ('Unreachable: ' + (Limit-Text $_.Exception.Message 80))
    if ($Balloon -and $script:lastWorst -ne 'unreachable' -and $null -ne $script:lastWorst) {
      $tray.BalloonTipTitle = 'IsItDown'
      $tray.BalloonTipText = 'Cannot reach ' + $Url
      $tray.ShowBalloonTip(5000)
    }
    $script:lastWorst = 'unreachable'
  }
}

$tray.Add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-Link $Url } })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(10, $IntervalSeconds) * 1000
$timer.Add_Tick({ Update-Tray })

Update-Tray
$timer.Start()
[System.Windows.Forms.Application]::Run()
