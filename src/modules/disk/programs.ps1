# Installed programs (Uninstall registry keys) + UserAssist last-run times.
# Read-only. Output: single JSON line { programs: [...], runs: [...] }.
# NOTE: keep this file ASCII-only: Windows PowerShell 5.1 reads .ps1 without BOM as ANSI.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$keys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$programs = Get-ItemProperty $keys |
  Where-Object { $_.DisplayName } |
  Select-Object DisplayName, DisplayVersion, Publisher, InstallDate, EstimatedSize, InstallLocation, SystemComponent, UninstallString

function ConvertTo-Rot13([string]$s) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) {
    if ($ch -ge 'a' -and $ch -le 'z') { [void]$sb.Append([char]([int][char]'a' + ([int]$ch - [int][char]'a' + 13) % 26)) }
    elseif ($ch -ge 'A' -and $ch -le 'Z') { [void]$sb.Append([char]([int][char]'A' + ([int]$ch - [int][char]'A' + 13) % 26)) }
    else { [void]$sb.Append($ch) }
  }
  $sb.ToString()
}

# UserAssist: ROT13 value names, last-run FILETIME at offset 60 (8 bytes, little endian).
$runs = @()
$uaRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\UserAssist'
Get-ChildItem $uaRoot -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -eq 'Count' } | ForEach-Object {
  $key = $_
  foreach ($name in ($key | Get-Item | Select-Object -ExpandProperty Property)) {
    if ($name -notmatch '^[A-Za-z0-9+=:\\._!\-]{8,}$') { continue }
    $plain = ConvertTo-Rot13 $name
    $isExe = $plain -match '\.exe$'
    $isApp = $plain -match '!App$'
    if (-not $isExe -and -not $isApp) { continue }
    $data = (Get-ItemProperty $key.PSPath -Name $name).$name
    if (-not $data -or $data.Length -lt 68) { continue }
    $ft = [BitConverter]::ToInt64($data, 60)
    if ($ft -le 0) { continue }
    try { $dt = [DateTime]::FromFileTimeUtc($ft) } catch { continue }
    if ($dt.Year -lt 2007 -or $dt.Year -gt 2100) { continue }
    $app = ''
    if ($isApp) { $app = ($plain -replace '_\w+!App$', '') }
    $runs += [pscustomobject]@{
      exe = $(if ($isExe) { [IO.Path]::GetFileName($plain).ToLowerInvariant() } else { '' })
      dir = $(if ($isExe) { [IO.Path]::GetDirectoryName($plain).ToLowerInvariant().TrimEnd('\') } else { '' })
      app = $app.ToLowerInvariant()
      ts  = ([DateTimeOffset]$dt).ToUnixTimeMilliseconds()
    }
  }
}

[pscustomobject]@{ programs = @($programs); runs = @($runs) } | ConvertTo-Json -Compress -Depth 4
