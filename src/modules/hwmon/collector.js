// Сбор показателей железа: процессор, ОЗУ, видеокарта, диски, подкачка, температура.
// Опрос идёт только пока открыт раздел, показано окно или запущена игра — в остальное время таймеров нет.
const os = require('os');
const { execFile } = require('child_process');
const logic = require('./logic');

const GPU_QUERY = [
  'name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,clocks.gr,fan.speed,clocks.mem,utilization.memory,temperature.memory',
  'name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,clocks.gr,fan.speed',
];
const COUNTER_MS = 10000; // счётчики диска/подкачки — реже, они дороже
const TEMP_MS = 30000;
const DISK_MS = 10 * 60000;

let gpuIndex = 0;
let gpuOk = true;
let lastCpus = null;
let counters = { at: 0, value: null };
let countersBusy = false;
let temp = { at: 0, value: null };
let tempBusy = false;
let disks = { at: 0, value: [] };
let windowsGpu = { at: 0, value: null };

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 2 << 20 }, (err, out) => resolve(err ? null : String(out || '')));
  });
}

function ps(command, timeout = 10000) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], timeout);
}

async function gpu() {
  if (!gpuOk) return windowsGpu.value;
  const out = await run('nvidia-smi', [`--query-gpu=${GPU_QUERY[gpuIndex]}`, '--format=csv,noheader,nounits'], 5000);
  if (out == null) {
    // Драйвер не знает часть полей (старый nvidia-smi) — пробуем короткий набор один раз.
    if (gpuIndex === 0) { gpuIndex = 1; return gpu(); }
    gpuOk = false;
    return windowsGpu.value;
  }
  const g = logic.parseGpu(String(out).split(/\r?\n/)[0]);
  if (g) g.source = 'nvidia';
  return g;
}

// Если nvidia-smi нет (AMD/Intel), показываем хотя бы загрузку 3D-движка из счётчиков Windows.
async function gpuWindows() {
  if (Date.now() - windowsGpu.at < COUNTER_MS) return windowsGpu.value;
  windowsGpu.at = Date.now();
  const out = await ps("$g=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue | Where-Object {$_.Name -like '*engtype_3D*'} | Measure-Object UtilizationPercentage -Sum; if($g){[math]::Min(100,[math]::Round($g.Sum))}");
  const util = out == null ? null : Number(String(out).trim());
  if (Number.isFinite(util)) windowsGpu.value = { name: 'Видеокарта (счётчики Windows)', util, temp: null, memUsed: null, memTotal: null, power: null, clock: null, fan: null, source: 'windows' };
  else windowsGpu.value = null;
  return windowsGpu.value;
}

async function countersSample() {
  if (countersBusy || Date.now() - counters.at < COUNTER_MS) return counters.value;
  countersBusy = true;
  const command = [
    "$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction SilentlyContinue | Select-Object -First 1;",
    "$d=Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -ErrorAction SilentlyContinue | Where-Object {$_.Name -eq '_Total'} | Select-Object -First 1;",
    "[pscustomobject]@{pagesIn=[double]$m.PagesInputPersec;diskBusy=[double]$d.PercentDiskTime;read=[double]$d.DiskReadBytesPersec;write=[double]$d.DiskWriteBytesPersec} | ConvertTo-Json -Compress",
  ].join(' ');
  const out = await ps(command);
  countersBusy = false;
  counters.at = Date.now();
  try {
    const j = JSON.parse(String(out).trim());
    counters.value = {
      pagesIn: Number.isFinite(j.pagesIn) ? j.pagesIn : null,
      diskBusy: Number.isFinite(j.diskBusy) ? Math.min(100, j.diskBusy) : null,
      read: Number.isFinite(j.read) ? j.read : null,
      write: Number.isFinite(j.write) ? j.write : null,
    };
  } catch { /* счётчики недоступны — не страшно */ }
  return counters.value;
}

async function cpuTemperature() {
  if (tempBusy || Date.now() - temp.at < TEMP_MS) return temp.value;
  tempBusy = true;
  const out = await ps("Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Sort-Object CurrentTemperature -Descending | Select-Object -First 1 -ExpandProperty CurrentTemperature");
  tempBusy = false;
  temp.at = Date.now();
  const raw = Number(String(out || '').trim());
  // Значение в десятых долях кельвина; всё вне 20–110 °C считаем мусором (часто датчик платы).
  const c = Number.isFinite(raw) && raw > 0 ? raw / 10 - 273.15 : null;
  temp.value = c != null && c > 20 && c < 110 ? Math.round(c) : null;
  return temp.value;
}

async function diskInfo() {
  if (Date.now() - disks.at < DISK_MS) return disks.value;
  disks.at = Date.now();
  const out = await ps("Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object FriendlyName,MediaType,HealthStatus,@{n='SizeGb';e={[math]::Round($_.Size/1GB)}} | ConvertTo-Json -Compress");
  try {
    const parsed = JSON.parse(String(out).trim());
    disks.value = (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);
  } catch { /* нет прав или нет дисков */ }
  return disks.value;
}

function coreLoads(prev, now) {
  if (!prev || !now || prev.length !== now.length) return [];
  return now.map((c, i) => {
    const p = prev[i].times;
    const t = c.times;
    const dt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.idle - p.idle) + (t.irq - p.irq);
    return dt > 0 ? Math.round((1 - (t.idle - p.idle) / dt) * 100) : 0;
  });
}

async function sample() {
  const cpus = os.cpus();
  const cores = coreLoads(lastCpus, cpus);
  const cpu = logic.cpuLoad(lastCpus, cpus);
  lastCpus = cpus;
  const [g0, c, t] = await Promise.all([gpu(), countersSample(), cpuTemperature()]);
  const g = g0 || (await gpuWindows());
  return {
    t: Date.now(),
    cpu,
    cpuMax: cores.length ? Math.max(...cores) : null,
    cores,
    ramUsed: os.totalmem() - os.freemem(),
    ramTotal: os.totalmem(),
    ramAvail: os.freemem(),
    gpu: g,
    cpuTemp: t,
    diskBusy: c?.diskBusy ?? null,
    pagesIn: c?.pagesIn ?? null,
    diskRead: c?.read ?? null,
    diskWrite: c?.write ?? null,
  };
}

module.exports = { sample, diskInfo, gpu, countersSample, cpuTemperature, GPU_QUERY, reset: () => { lastCpus = null; gpuOk = true; gpuIndex = 0; } };
