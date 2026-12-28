<#
Hinweis: Datei mit UTF-8-BOM und nur ASCII-Anführungszeichen, sonst liest Windows PowerShell 5.1 sie falsch.
Start-Test Windows (Plan C1) für den Windows-Test-PC: Installer still installieren (je Benutzer, ohne Admin), App starten,
Hauptfenster abwarten, Bildschirmfoto, Deinstallationseintrag und Lizenz prüfen, App beenden, optional deinstallieren.
Nichts erzwingen: der PC ist oft belegt - erst `flotte status` bzw. die Belegung prüfen.

  powershell -ExecutionPolicy Bypass -File windows-start.ps1 -Setup C:\work\bergwork-pdf_0.1.1_x64-setup.exe `
    -Product "bergwork PDF" -Binary bergwork-pdf -Title "berg:work PDF" [-Out C:\work\smoke] [-Uninstall]

Exit 0 = grün. Ergebnis: <Out>\start.png, <Out>\ergebnis.txt.
Hinweis: Ein Update-Test (alte Version installiert, neue mit /P /UPDATE darüber) ist der Ablauf von Projects
(apps/bergwork-projects/docs/RELEASE.md §9) - hier nur der Erststart.
#>
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Product,
  [Parameter(Mandatory = $true)][string]$Binary,
  [Parameter(Mandatory = $true)][string]$Title,
  [string]$Out = "$env:TEMP\bergwork-smoke",
  [int]$Limit = 90,
  [switch]$Uninstall
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$log = Join-Path $Out "ergebnis.txt"
function Say($text) { $text | Tee-Object -FilePath $log -Append }
function Fail($text) { Say "FEHLER: $text"; exit 1 }

Say "Start-Test $Product - $(Get-Date -Format s) - $Setup"
$installDir = Join-Path $env:LOCALAPPDATA $Product
$exe = Join-Path $installDir "$Binary.exe"

$t0 = Get-Date
$p = Start-Process -FilePath $Setup -ArgumentList "/S" -PassThru -Wait
if ($p.ExitCode -ne 0) { Fail "Installer endete mit $($p.ExitCode)" }
Say "Installiert in $([int]((Get-Date) - $t0).TotalSeconds)s nach $installDir"
if (-not (Test-Path $exe)) { Fail "$exe fehlt" }
if (Test-Path (Join-Path $env:ProgramFiles $Product)) { Fail "Installation landete in Program Files (soll je Benutzer sein)" }

$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Product"
if (-not (Test-Path $uninstallKey)) { Fail "Deinstallationseintrag $uninstallKey fehlt" }
$entry = Get-ItemProperty $uninstallKey
Say "Deinstallationseintrag: $($entry.DisplayName) $($entry.DisplayVersion), Herausgeber $($entry.Publisher)"
$startMenu = Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Filter "$Product.lnk" -Recurse -ErrorAction SilentlyContinue
if (-not $startMenu) { Fail "Startmenü-Verknüpfung fehlt" }

$t1 = Get-Date
$app = Start-Process -FilePath $exe -PassThru
$found = $null
while (((Get-Date) - $t1).TotalSeconds -lt $Limit) {
  if ($app.HasExited) { Fail "App beendet sich sofort (Exit $($app.ExitCode))" }
  $found = Get-Process -Name $Binary -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match $Title } | Select-Object -First 1
  if ($found) { break }
  Start-Sleep -Seconds 1
}
if (-not $found) { Fail "kein Fenster $Title nach $Limit s" }
Say "Fenster $($found.MainWindowTitle) nach $([int]((Get-Date) - $t1).TotalSeconds)s"
Start-Sleep -Seconds 8

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$shot = Join-Path $Out "start.png"
$bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png)
Say "Bildschirmfoto: $shot"

Get-Process -Name $Binary -ErrorAction SilentlyContinue | Stop-Process -Force
if ($Uninstall) {
  $u = Start-Process -FilePath (Join-Path $installDir "uninstall.exe") -ArgumentList "/S" -PassThru -Wait
  Start-Sleep -Seconds 3
  if (Test-Path $exe) { Fail "Deinstallation ließ $exe liegen" }
  Say "Deinstalliert (Exit $($u.ExitCode))"
}
Say "OK: Start-Test grün"
exit 0
