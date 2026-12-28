# Read-only: lists autostart entries (registry Run keys, Startup folders, logon/boot scheduled tasks).
# State follows the same StartupApproved keys that Windows Task Manager uses.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$approvedBase = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
$skip = @('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider')

function Get-Approved($hive, $sub, $name) {
  $key = "${hive}:\$approvedBase\$sub"
  $v = (Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue).$name
  if ($v -is [byte[]] -and $v.Length -gt 0) { return (($v[0] -band 1) -eq 0) }
  return $true
}

$items = New-Object System.Collections.ArrayList

$runKeys = @(
  @{ hive = 'HKCU'; path = 'Software\Microsoft\Windows\CurrentVersion\Run'; sub = 'Run'; scope = 'user' },
  @{ hive = 'HKLM'; path = 'Software\Microsoft\Windows\CurrentVersion\Run'; sub = 'Run'; scope = 'machine' },
  @{ hive = 'HKLM'; path = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; sub = 'Run32'; scope = 'machine' }
)
foreach ($rk in $runKeys) {
  $full = "$($rk.hive):\$($rk.path)"
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $props = Get-ItemProperty -LiteralPath $full
  foreach ($p in $props.PSObject.Properties) {
    if ($skip -contains $p.Name) { continue }
    [void]$items.Add([pscustomobject]@{
      source = 'registry'; scope = $rk.scope; hive = $rk.hive; key = $rk.path; approved = $rk.sub
      name = $p.Name; command = [string]$p.Value; enabled = (Get-Approved $rk.hive $rk.sub $p.Name)
    })
  }
}

# Скрытые от Диспетчера задач источники: RunOnce (однократный запуск при следующем входе) и политики.
$hiddenKeys = @(
  @{ hive = 'HKCU'; path = 'Software\Microsoft\Windows\CurrentVersion\RunOnce'; source = 'runonce'; scope = 'user' },
  @{ hive = 'HKLM'; path = 'Software\Microsoft\Windows\CurrentVersion\RunOnce'; source = 'runonce'; scope = 'machine' },
  @{ hive = 'HKLM'; path = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce'; source = 'runonce'; scope = 'machine' },
  @{ hive = 'HKCU'; path = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run'; source = 'policy'; scope = 'user' },
  @{ hive = 'HKLM'; path = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run'; source = 'policy'; scope = 'machine' }
)
foreach ($rk in $hiddenKeys) {
  $full = "$($rk.hive):\$($rk.path)"
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $props = Get-ItemProperty -LiteralPath $full
  foreach ($p in $props.PSObject.Properties) {
    if ($skip -contains $p.Name) { continue }
    [void]$items.Add([pscustomobject]@{
      source = $rk.source; scope = $rk.scope; hive = $rk.hive; key = $rk.path; name = $p.Name
      command = [string]$p.Value; enabled = $true; readonly = $true
    })
  }
}

$shell = New-Object -ComObject WScript.Shell
$folders = @(
  @{ dir = [Environment]::GetFolderPath('Startup'); hive = 'HKCU'; scope = 'user' },
  @{ dir = [Environment]::GetFolderPath('CommonStartup'); hive = 'HKLM'; scope = 'machine' }
)
foreach ($f in $folders) {
  if (-not $f.dir -or -not (Test-Path -LiteralPath $f.dir)) { continue }
  foreach ($file in Get-ChildItem -LiteralPath $f.dir -File) {
    if ($file.Name -ieq 'desktop.ini') { continue }
    $target = $file.FullName
    if ($file.Extension -ieq '.lnk') {
      $lnk = $shell.CreateShortcut($file.FullName)
      if ($lnk.TargetPath) { $target = ('"' + $lnk.TargetPath + '" ' + $lnk.Arguments).Trim() }
    }
    [void]$items.Add([pscustomobject]@{
      source = 'folder'; scope = $f.scope; hive = $f.hive; key = $f.dir; approved = 'StartupFolder'
      name = $file.Name; command = $target; file = $file.FullName; enabled = (Get-Approved $f.hive 'StartupFolder' $file.Name)
    })
  }
}

$tasks = Get-ScheduledTask | Where-Object {
  $_.TaskPath -notlike '\Microsoft\*' -and ($_.Triggers | Where-Object {
    $_.CimClass.CimClassName -in @('MSFT_TaskLogonTrigger', 'MSFT_TaskBootTrigger', 'MSFT_TaskSessionStateChangeTrigger')
  })
}
foreach ($t in $tasks) {
  $act = $t.Actions | Select-Object -First 1
  $cmd = if ($act.Execute) { ('"' + $act.Execute + '" ' + $act.Arguments).Trim() } else { '' }
  [void]$items.Add([pscustomobject]@{
    source = 'task'; scope = 'machine'; name = $t.TaskName; taskPath = $t.TaskPath; command = $cmd
    author = [string]$t.Author; enabled = ($t.State -ne 'Disabled')
  })
}

# Следы удалённых записей: Windows помнит состояние вкл/выкл даже после удаления ярлыка или ключа.
$known = @{}
foreach ($i in $items) { $known["$($i.hive)|$($i.approved)|$($i.name)"] = $true }
foreach ($h in 'HKCU', 'HKLM') {
  foreach ($sub in 'Run', 'Run32', 'StartupFolder') {
    $key = "${h}:\$approvedBase\$sub"
    if (-not (Test-Path -LiteralPath $key)) { continue }
    foreach ($p in (Get-ItemProperty -LiteralPath $key).PSObject.Properties) {
      if ($skip -contains $p.Name -or $known["$h|$sub|$($p.Name)"]) { continue }
      [void]$items.Add([pscustomobject]@{
        source = 'stale'; scope = $(if ($h -eq 'HKCU') { 'user' } else { 'machine' }); hive = $h; approved = $sub
        name = $p.Name; command = ''; enabled = (Get-Approved $h $sub $p.Name); readonly = $true
      })
    }
  }
}

ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
