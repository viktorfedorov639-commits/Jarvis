# Build and deploy DeskPilot to a fixed local folder (no portable self-extraction on every start).
# Shortcuts (Desktop, Start Menu, taskbar pin) and autostart are pointed at the fixed exe.
#
# Usage (from C:\src\DeskPilot):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-pinned.ps1
#     -SkipBuild    use the already built dist\win-unpacked
#     -NoRestart    do not relaunch the app afterwards
param(
  [switch]$SkipBuild,
  [switch]$NoRestart
)
$ErrorActionPreference = 'Stop'

$repo     = Split-Path -Parent $PSScriptRoot
$builtDir = Join-Path $repo 'dist\win-unpacked'
$destDir  = Join-Path $env:LOCALAPPDATA 'Programs\DeskPilot'
$destExe  = Join-Path $destDir 'DeskPilot.exe'
$bakDir   = Join-Path $repo 'backup'
$desk     = [Environment]::GetFolderPath('Desktop')
$startDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$startLnk = Join-Path $startDir 'DeskPilot.lnk'
$pinDir   = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
$oldDeskExe = Join-Path $desk 'DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.exe'

function Get-DeskPilotProcesses {
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' -or $_.ProcessName -eq 'whisper-server' }
}

function Stop-DeskPilot {
  $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' }
  if (-not $procs) { return }
  # Ask the main window to close first so settings/chats get flushed, then force leftovers.
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) { try { [void]$p.CloseMainWindow() } catch { } }
  }
  $deadline = (Get-Date).AddSeconds(12)
  while ((Get-Date) -lt $deadline -and (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' })) { Start-Sleep -Milliseconds 300 }
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
  if (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' }) { throw 'DeskPilot is still running' }
}

function Set-Shortcut([string]$lnk, [string]$target, [string]$workDir) {
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = $workDir
  $s.IconLocation = "$target,0"
  $s.Description = 'DeskPilot'
  $s.Save()
}

# 1. Build unpacked app (no portable wrapper, no self-extraction at runtime).
if (-not $SkipBuild) {
  Write-Host '[1/5] building unpacked app...'
  Push-Location $repo
  try {
    $nodeExe = $null
    foreach ($c in @($env:DP_NODE, (Get-Command node -ErrorAction SilentlyContinue).Source, "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
      if ($c -and (Test-Path -LiteralPath $c)) { $nodeExe = $c; break }
    }
    if (-not $nodeExe) { throw 'node.exe not found (set DP_NODE to its full path)' }
    & $nodeExe 'node_modules/electron-builder/out/cli/cli.js' --win dir
    if ($LASTEXITCODE -ne 0) { throw "electron-builder failed with code $LASTEXITCODE" }
  } finally { Pop-Location }
} else {
  Write-Host '[1/5] build skipped (-SkipBuild)'
}
if (-not (Test-Path -LiteralPath (Join-Path $builtDir 'DeskPilot.exe'))) { throw "build output not found: $builtDir" }
$newHash = (Get-FileHash -LiteralPath (Join-Path $builtDir 'DeskPilot.exe') -Algorithm SHA256).Hash

# 2. Stop the running app (files are locked while it runs).
Write-Host '[2/5] stopping DeskPilot...'
Stop-DeskPilot

# 3. Mirror the unpacked build into the fixed folder.
Write-Host "[3/5] deploying to $destDir ..."
New-Item -ItemType Directory -Path $destDir -Force | Out-Null
if (Test-Path -LiteralPath $destExe) {
  New-Item -ItemType Directory -Path $bakDir -Force | Out-Null
  Copy-Item -LiteralPath $destExe -Destination (Join-Path $bakDir 'pinned-prev.exe') -Force
}
robocopy $builtDir $destDir /MIR /R:3 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -gt 7) { throw "robocopy failed with code $LASTEXITCODE" }
$destHash = (Get-FileHash -LiteralPath $destExe -Algorithm SHA256).Hash
if ($destHash -ne $newHash) { throw "hash mismatch after deploy: built=$newHash dest=$destHash" }

# Keep the old portable exe as a backup, not as the primary desktop launcher.
if (Test-Path -LiteralPath $oldDeskExe) {
  New-Item -ItemType Directory -Path $bakDir -Force | Out-Null
  $portableBak = Join-Path $bakDir 'DeskPilot-Portable-1.0.0-backup.exe'
  if (-not (Test-Path -LiteralPath $portableBak)) { Copy-Item -LiteralPath $oldDeskExe -Destination $portableBak -Force }
  Remove-Item -LiteralPath $oldDeskExe -Force -ErrorAction SilentlyContinue
}

# 4. Shortcuts and taskbar pin.
Write-Host '[4/5] updating shortcuts...'
$deskLnk = Join-Path $desk 'DeskPilot.lnk'
Set-Shortcut $deskLnk $destExe $destDir
New-Item -ItemType Directory -Path $startDir -Force | Out-Null
Set-Shortcut $startLnk $destExe $destDir
$pinned = $false
if (Test-Path -LiteralPath $pinDir) {
  $ws = New-Object -ComObject WScript.Shell
  foreach ($lnk in [System.IO.Directory]::GetFiles($pinDir, '*.lnk')) {
    $name = Split-Path -Leaf $lnk
    try {
      $old = $ws.CreateShortcut($lnk).TargetPath
      if ($name -like 'DeskPilot*' -or $old -like '*DeskPilot*') {
        Set-Shortcut $lnk $destExe $destDir
        $pinned = $true
        Write-Host "  pin updated: $name"
      }
    } catch { }
  }
}
if (-not $pinned) {
  Write-Host '  WARNING: taskbar pin not found. Right-click Desktop\DeskPilot.lnk -> "Pin to taskbar".'
}

# Autostart: keep the setting but point it at the fixed exe (the app also syncs this on launch).
$settingsFile = Join-Path $env:APPDATA 'DeskPilot\data\settings.json'
if (Test-Path -LiteralPath $settingsFile) {
  try {
    $st = Get-Content -LiteralPath $settingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($st.autostart) {
      Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'local.deskpilot.app' -Value ('"' + $destExe + '" --hidden')
    }
  } catch { Write-Host "  autostart sync skipped: $($_.Exception.Message)" }
}

# Remove stale portable extraction folders left in %TEMP% (only folders that contain DeskPilot.exe + app.asar).
$removedDirs = 0
$removedMb = 0
foreach ($d in (Get-ChildItem -LiteralPath $env:TEMP -Directory -ErrorAction SilentlyContinue)) {
  $exeInDir = Join-Path $d.FullName 'DeskPilot.exe'
  $asarInDir = Join-Path $d.FullName 'resources\app.asar'
  if ((Test-Path -LiteralPath $exeInDir) -and (Test-Path -LiteralPath $asarInDir)) {
    try {
      $mb = (Get-ChildItem -LiteralPath $d.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB
      Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction Stop
      $removedDirs++
      $removedMb += $mb
    } catch { }
  }
}
Write-Host ("  temp unpack folders removed: {0} ({1:N0} MB)" -f $removedDirs, $removedMb)

# 5. Restart from the fixed exe.
if (-not $NoRestart) {
  Write-Host '[5/5] restarting from fixed folder...'
  Start-Process -FilePath $destExe -WorkingDirectory $destDir
  Start-Sleep -Seconds 3
  $alive = Get-CimInstance Win32_Process -Filter "Name = 'DeskPilot.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -ieq $destExe }
  if ($alive) { Write-Host '  running' } else { Write-Host '  WARNING: DeskPilot process not found after restart' }
} else {
  Write-Host '[5/5] restart skipped (-NoRestart)'
}
Write-Host ("DONE: {0}`n  sha256: {1}`n  size: {2}" -f $destExe, $destHash, (Get-Item -LiteralPath $destExe).Length)
