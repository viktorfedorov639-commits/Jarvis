# Update the DeskPilot build pinned on the taskbar in one step.
# The taskbar shortcut and the Start Menu shortcut point to a fixed path on the Desktop:
#   <Desktop>\DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.exe
# Replacing that file keeps the pin valid, so after each update the new build just has to land there.
#
# Usage (from C:\src\DeskPilot):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-pinned.ps1
#     -SkipBuild          use the already built dist\DeskPilot-Portable-1.0.0.exe
#     -SyncProgramFiles   also mirror exe/src/tests into Program Files (x86), asks for UAC
#     -NoRestart          do not relaunch the app afterwards
param(
  [switch]$SkipBuild,
  [switch]$SyncProgramFiles,
  [switch]$NoRestart
)
$ErrorActionPreference = 'Stop'

$repo     = Split-Path -Parent $PSScriptRoot
$built    = Join-Path $repo 'dist\DeskPilot-Portable-1.0.0.exe'
$desktop  = [Environment]::GetFolderPath('Desktop')
$dest     = Join-Path $desktop 'DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.exe'
$bakDir   = Join-Path $repo 'backup'
$backup   = Join-Path $bakDir 'pinned-prev.exe'
$pinDir   = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
$startLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\DeskPilot.lnk'

function Get-DeskPilotProcesses {
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' }
}

function Stop-DeskPilot {
  $procs = Get-DeskPilotProcesses
  if (-not $procs) { return }
  # Ask the main window to close first so settings/chats get flushed, then force leftovers.
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) { try { [void]$p.CloseMainWindow() } catch { } }
  }
  $deadline = (Get-Date).AddSeconds(12)
  while ((Get-Date) -lt $deadline -and (Get-DeskPilotProcesses)) { Start-Sleep -Milliseconds 300 }
  Get-DeskPilotProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
  if (Get-DeskPilotProcesses) { throw 'DeskPilot is still running' }
}

function Invoke-PinTaskbar([string]$path) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'powershell.exe'
  $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + (Join-Path $repo 'src\main\native\WinHelper.ps1') + '"'
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $p.StandardInput.WriteLine((@{ id = 1; cmd = 'taskbarpin'; path = $path } | ConvertTo-Json -Compress))
  $p.StandardInput.Close()
  $out = $p.StandardOutput.ReadToEnd()
  if (-not $p.WaitForExit(10000)) { try { $p.Kill() } catch { } }
  foreach ($line in ($out -split "`n")) {
    try {
      $m = $line.Trim() | ConvertFrom-Json
      if ($m.id -eq 1) { if ($m.ok) { return [string]$m.data } else { return 'error: ' + $m.error } }
    } catch { }
  }
  return 'no-response'
}

# 1. Build (same command that produced the verified portable exe).
if (-not $SkipBuild) {
  Write-Host '[1/5] building portable exe...'
  Push-Location $repo
  try {
    $nodeExe = $null
    foreach ($c in @($env:DP_NODE, (Get-Command node -ErrorAction SilentlyContinue).Source, "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
      if ($c -and (Test-Path -LiteralPath $c)) { $nodeExe = $c; break }
    }
    if (-not $nodeExe) { throw 'node.exe not found (set DP_NODE to its full path)' }
    & $nodeExe 'node_modules/electron-builder/out/cli/cli.js' --win portable
    if ($LASTEXITCODE -ne 0) { throw "electron-builder failed with code $LASTEXITCODE" }
  } finally { Pop-Location }
} else {
  Write-Host '[1/5] build skipped (-SkipBuild)'
}
if (-not (Test-Path -LiteralPath $built)) { throw "build output not found: $built" }
$newHash = (Get-FileHash -LiteralPath $built -Algorithm SHA256).Hash

# 2. Stop the running app (files are locked while it runs).
Write-Host '[2/5] stopping DeskPilot...'
Stop-DeskPilot

# 3. Backup the previous pinned exe and put the new build in its place.
Write-Host '[3/5] replacing the pinned exe...'
if (Test-Path -LiteralPath $dest) {
  New-Item -ItemType Directory -Path $bakDir -Force | Out-Null
  Copy-Item -LiteralPath $dest -Destination $backup -Force
}
$copied = $false
for ($try = 1; $try -le 8 -and -not $copied; $try++) {
  try {
    Copy-Item -LiteralPath $built -Destination $dest -Force -ErrorAction Stop
    $copied = $true
  } catch {
    if ($try -eq 8) { throw }
    # A just-killed extracted process or OneDrive can hold the Desktop file for a moment.
    Start-Sleep -Milliseconds 700
  }
}
$destHash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash
if ($destHash -ne $newHash) { throw "hash mismatch after copy: built=$newHash dest=$destHash" }

# Keep the Start Menu shortcut on the same exe.
if (Test-Path -LiteralPath $startLnk) {
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($startLnk)
  $s.TargetPath = $dest
  $s.WorkingDirectory = Split-Path $dest
  $s.IconLocation = "$dest,0"
  $s.Save()
}

# 4. Make sure the taskbar pin still points to this exe (re-pin if Windows dropped it).
Write-Host '[4/5] checking taskbar pin...'
$ws = New-Object -ComObject WScript.Shell
$pinned = $false
if (Test-Path -LiteralPath $pinDir) {
  foreach ($lnk in [System.IO.Directory]::GetFiles($pinDir, '*.lnk')) {
    try { if ($ws.CreateShortcut($lnk).TargetPath -ieq $dest) { $pinned = $true; break } } catch { }
  }
}
if (-not $pinned) {
  $r = Invoke-PinTaskbar $dest
  Write-Host "  re-pin result: $r"
  if ($r -eq 'pinned' -or $r -eq 'already') { $pinned = $true }
}
$tb = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Taskband' -ErrorAction SilentlyContinue).Favorites
$inBand = $false
if ($tb) {
  $text = [Text.Encoding]::Unicode.GetString($tb)
  $inBand = $text.Contains($dest)
}
Write-Host ("  pinned shortcut: {0}; taskband entry: {1}" -f $pinned, $inBand)
if (-not ($pinned -and $inBand)) {
  Write-Host '  WARNING: Windows does not see the pin. Right-click the Desktop exe -> "Pin to taskbar".'
}

# 5. Optionally mirror to Program Files (elevated), then restart from the pinned exe.
if ($SyncProgramFiles) {
  $uacScript = Join-Path $repo 'replace-in-pf86.ps1'
  if (Test-Path -LiteralPath $uacScript) {
    Write-Host '[5/5] syncing Program Files (UAC prompt)...'
    $log = Join-Path $repo 'dist\uac-replace.log'
    Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$uacScript)
    if (Test-Path -LiteralPath $log) {
      $txt = Get-Content -LiteralPath $log -Raw
      if ($txt -match 'ok=True') { Write-Host '  Program Files synced' } else { Write-Host "  Program Files sync failed: $txt" }
    } else { Write-Host '  Program Files sync produced no log (UAC cancelled?)' }
  } else { Write-Host "  $uacScript not found, skipped" }
}
if (-not $NoRestart) {
  Write-Host '[5/5] restarting from the pinned exe...'
  Start-Process -FilePath $dest
  Start-Sleep -Seconds 3
  $alive = Get-CimInstance Win32_Process -Filter "Name = 'DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -ieq $dest }
  if ($alive) { Write-Host '  running' } else { Write-Host '  WARNING: launcher process not found after restart' }
} else {
  Write-Host '[5/5] restart skipped (-NoRestart)'
}
Write-Host ("DONE: {0}`n  sha256: {1}`n  size: {2}" -f $dest, $destHash, (Get-Item -LiteralPath $dest).Length)
