$ErrorActionPreference = 'Stop'
$log = 'C:\src\DeskPilot\dist\uac-replace.log'
try {
  $new = 'C:\src\DeskPilot\dist\DeskPilot-Portable-1.0.0.exe'
  $pfRoot = 'C:\Program Files (x86)\Deskpilot\DeskPilot'
  $pfDist = Join-Path $pfRoot 'dist'
  $old = Join-Path $pfDist 'DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.exe'
  $plain = Join-Path $pfDist 'DeskPilot-Portable-1.0.0.exe'
  $bakDir = 'C:\src\DeskPilot\backup'
  New-Item -ItemType Directory -Force -Path $bakDir | Out-Null
  $proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'DeskPilot*' }
  if ($proc) { throw 'DeskPilot is still running' }
  if (Test-Path -LiteralPath $old) { Copy-Item -LiteralPath $old -Destination (Join-Path $bakDir 'DeskPilot-Portable-1.0.0-DESKTOP-ALGJ1OH.old.exe') -Force }
  Copy-Item -LiteralPath $new -Destination $old -Force
  Copy-Item -LiteralPath $new -Destination $plain -Force
  $r = robocopy 'C:\src\DeskPilot\src' (Join-Path $pfRoot 'src') /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1
  if ($LASTEXITCODE -ge 8) { throw "robocopy src failed: $LASTEXITCODE" }
  robocopy 'C:\src\DeskPilot\tests' (Join-Path $pfRoot 'tests') /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy tests failed: $LASTEXITCODE" }
  $h1 = (Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash
  $h2 = (Get-FileHash -LiteralPath $plain -Algorithm SHA256).Hash
  $hn = (Get-FileHash -LiteralPath $new -Algorithm SHA256).Hash
  $ok = ($h1 -eq $hn -and $h2 -eq $hn)
  Set-Content -LiteralPath $log -Encoding UTF8 -Value ("ok=" + $ok + "`nold=$h1`nplain=$h2`nnew=$hn`nsize=" + (Get-Item -LiteralPath $old).Length + "`ntime=" + (Get-Item -LiteralPath $old).LastWriteTime.ToString('s'))
  if (-not $ok) { throw 'hash mismatch after copy' }
} catch {
  Set-Content -LiteralPath $log -Encoding UTF8 -Value ("ERROR: " + $_.Exception.Message)
  exit 1
}
