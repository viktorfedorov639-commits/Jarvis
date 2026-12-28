# Отчёт о входе в Windows (только чтение): какие программы запустились после входа, кто их запустил
# (родительский процесс) и какие окна папок открыты. Ловит то, что не видно в списке автозагрузки.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$session = (Get-Process -Id $PID).SessionId
$all = Get-CimInstance Win32_Process
$byId = @{}
foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }

# Вход ≈ запуск первого explorer.exe в нашей сессии.
$explorer = $all | Where-Object { $_.Name -eq 'explorer.exe' -and $_.SessionId -eq $session } | Sort-Object CreationDate | Select-Object -First 1
$logon = if ($explorer) { $explorer.CreationDate } else { (Get-CimInstance Win32_OperatingSystem).LastBootUpTime }
$until = $logon.AddMinutes(5)

$procs = foreach ($p in $all) {
  if ($p.SessionId -ne $session -or -not $p.CreationDate -or $p.CreationDate -lt $logon -or $p.CreationDate -gt $until) { continue }
  if (-not $p.ExecutablePath -or $p.ExecutablePath -like "$env:SystemRoot\*") { continue }
  $par = $byId[[int]$p.ParentProcessId]
  [pscustomobject]@{
    name = $p.Name; path = $p.ExecutablePath; started = $p.CreationDate.ToString('o')
    parent = $(if ($par) { $par.Name } else { '' }); parentPath = $(if ($par) { [string]$par.ExecutablePath } else { '' })
    command = [string]$p.CommandLine
  }
}

$folders = @()
try {
  foreach ($w in (New-Object -ComObject Shell.Application).Windows()) {
    try { $folders += [string]$w.Document.Folder.Self.Path } catch {}
  }
} catch {}

[pscustomobject]@{
  logon = $logon.ToString('o'); collected = (Get-Date).ToString('o')
  processes = @($procs | Sort-Object started); folders = @($folders | Where-Object { $_ })
  restartApps = [int](Get-ItemProperty 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name RestartApps).RestartApps
  persistFolders = [int](Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name PersistBrowsers).PersistBrowsers
} | ConvertTo-Json -Depth 4 -Compress
