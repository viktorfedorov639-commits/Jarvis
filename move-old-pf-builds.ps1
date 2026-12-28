# Move old DeskPilot build folders/installer out of Program Files into the backup folder.
# Run elevated (UAC) because source lives under Program Files (x86).
$ErrorActionPreference = 'Stop'
$pf    = 'C:\Program Files (x86)\Deskpilot\DeskPilot'
$dest  = 'C:\src\DeskPilot\backup\old-pf-builds'
$log   = Join-Path $env:TEMP 'deskpilot-move-old-pf.log'
try {
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  $moved = @()
  foreach ($name in @('dist-new', 'dist2')) {
    $src = Join-Path $pf $name
    if (Test-Path -LiteralPath $src) {
      Move-Item -LiteralPath $src -Destination (Join-Path $dest $name) -Force
      $moved += $name
    }
  }
  $oldSetup = Join-Path $pf 'dist\DeskPilot-Setup-1.0.0-DESKTOP-ALGJ1OH.exe'
  if (Test-Path -LiteralPath $oldSetup) {
    Move-Item -LiteralPath $oldSetup -Destination (Join-Path $dest 'DeskPilot-Setup-1.0.0-DESKTOP-ALGJ1OH.29.11.exe') -Force
    $moved += 'dist\DeskPilot-Setup-1.0.0-DESKTOP-ALGJ1OH.exe'
  }
  ('OK|' + ($moved -join ';')) | Set-Content -LiteralPath $log -Encoding UTF8
} catch {
  ('ERR|' + $_.Exception.Message) | Set-Content -LiteralPath $log -Encoding UTF8
  exit 1
}
