# Сетевой помощник DeskPilot: параллельные пинги, шлюз, соединения игры. JSON-команды построчно в stdin.
# Отдельный процесс, чтобы пинги с таймаутами не задерживали основной помощник (буфер, таймлайн).
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$buf = [byte[]]::new(32)

# Пинг сразу всех целей; ttl — для поиска узлов трассы (ответ TtlExpired с адресом узла).
function Ping-Many($targets, [int]$timeout) {
  $jobs = @()
  foreach ($t in $targets) {
    $p = New-Object System.Net.NetworkInformation.Ping
    $ttl = if ($t.ttl) { [int]$t.ttl } else { 128 }
    $opt = New-Object System.Net.NetworkInformation.PingOptions($ttl, $true)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try { $task = $p.SendPingAsync([string]$t.host, $timeout, $buf, $opt) } catch { $task = $null }
    $jobs += [pscustomobject]@{ t = $t; task = $task; sw = $sw }
  }
  $tasks = @($jobs | Where-Object { $_.task } | ForEach-Object { $_.task })
  if ($tasks.Count) { try { [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$tasks, $timeout + 2000) } catch { } }
  foreach ($j in $jobs) {
    $r = $null
    if ($j.task -and $j.task.Status -eq 'RanToCompletion') { $r = $j.task.Result }
    $status = if ($r) { $r.Status.ToString() } elseif ($j.task) { 'Error' } else { 'BadHost' }
    $ms = if ($r -and $r.Status -eq 'Success') { [int]$r.RoundtripTime } else { $null }
    @{ host = [string]$j.t.host; ttl = $j.t.ttl; status = $status; ms = $ms; addr = if ($r -and $r.Address) { $r.Address.ToString() } else { '' } }
  }
}

function Get-Gateways {
  $phys = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up' | ForEach-Object { $_.InterfaceIndex })
  $list = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.IPv4DefaultGateway } | ForEach-Object {
    @{ alias = $_.InterfaceAlias; gw = $_.IPv4DefaultGateway[0].NextHop; physical = ($phys -contains $_.InterfaceIndex) }
  })
  # Через что реально идёт интернет: VPN-туннели часто ставят маршруты 0.0.0.0/1 + 128.0.0.0/1.
  $half = Get-NetRoute -DestinationPrefix '0.0.0.0/1' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($half) { $via = $half.InterfaceAlias; $viaIdx = $half.InterfaceIndex }
  else {
    $def = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object {
      $ifm = (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).InterfaceMetric
      [pscustomobject]@{ alias = $_.InterfaceAlias; idx = $_.InterfaceIndex; metric = $_.RouteMetric + $ifm }
    } | Sort-Object metric | Select-Object -First 1
    $via = $def.alias; $viaIdx = $def.idx
  }
  @{ list = $list; via = $via; viaPhysical = ($phys -contains $viaIdx) }
}

# Удалённые TCP-адреса процессов по имени (например aces — War Thunder). UDP-адреса Windows не показывает.
function Get-Conns([string[]]$names) {
  $procs = @(Get-Process -Name $names -ErrorAction SilentlyContinue)
  if (-not $procs.Count) { return @{ running = $false; conns = @() } }
  $ids = $procs | ForEach-Object { $_.Id }
  $conns = @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Where-Object {
    ($ids -contains $_.OwningProcess) -and $_.RemoteAddress -notmatch '^(127\.|::1|0\.0\.0\.0)'
  } | ForEach-Object { @{ addr = $_.RemoteAddress; port = $_.RemotePort; pid = $_.OwningProcess } })
  @{ running = $true; name = $procs[0].ProcessName; conns = $conns }
}

# Счётчики сетевых адаптеров: сырые байты для расчёта скорости в Node (разница между замерами).
function Get-NetStats {
  $list = @(Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Where-Object { $null -ne $_.ReceivedBytes })
  @($list | ForEach-Object { @{ name = [string]$_.Name; rx = [double]$_.ReceivedBytes; tx = [double]$_.SentBytes } })
}

[Console]::Out.WriteLine('{"ready":true}')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = $null
  try {
    $m = $line.TrimStart([char]0xFEFF) | ConvertFrom-Json
    $id = $m.id
    $data = switch ($m.cmd) {
      'ping' { ,@(Ping-Many $m.targets ([int]$m.timeout)) }
      'gateways' { Get-Gateways }
      'conns' { Get-Conns @($m.names) }
      'netstat' { ,@(Get-NetStats) }
      default { throw "Неизвестная команда: $($m.cmd)" }
    }
    [Console]::Out.WriteLine((@{ id = $id; ok = $true; data = $data } | ConvertTo-Json -Compress -Depth 6))
  } catch {
    [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
}
