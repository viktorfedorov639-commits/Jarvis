// Пункт «Отправить на телефон (DeskPilot)» в контекстном меню Проводника.
// Классический пункт (HKCU, без прав администратора): в Windows 11 он в «Показать дополнительные
// параметры» или сразу по Shift + правый клик. Верхний уровень нового меню доступен только
// подписанным MSIX-пакетам, поэтому туда не встраиваемся.
const { execFile } = require('child_process');

const FLAG = '--send-to-phone';
const KEY = 'HKCU\\Software\\Classes\\*\\shell\\DeskPilotPhone';
const LABEL = 'Отправить на телефон (DeskPilot)';

function reg(args) {
  return new Promise((resolve, reject) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(String(out))));
  });
}

// Пути файлов из командной строки: всё, что идёт после флага.
function parseArgs(argv) {
  const i = (argv || []).indexOf(FLAG);
  if (i < 0) return null;
  return argv.slice(i + 1).filter((a) => a && !a.startsWith('--'));
}

function commandLine(exe) {
  return `"${exe}" ${FLAG} "%1"`;
}

async function register(exe) {
  await reg(['add', KEY, '/ve', '/d', LABEL, '/f']);
  await reg(['add', KEY, '/v', 'Icon', '/d', `"${exe}",0`, '/f']);
  // Player — Windows вызывает пункт и для выделения из многих файлов (до 100), по процессу на файл.
  await reg(['add', KEY, '/v', 'MultiSelectModel', '/d', 'Player', '/f']);
  await reg(['add', KEY, '/v', 'Position', '/d', 'Top', '/f']); // первым пунктом в меню
  await reg(['add', KEY + '\\command', '/ve', '/d', commandLine(exe), '/f']);
}

async function unregister() {
  try { await reg(['delete', KEY, '/f']); } catch { /* уже нет */ }
}

async function registered() {
  try {
    const out = await reg(['query', KEY + '\\command', '/ve']);
    const m = out.match(/REG_SZ\s+(.+)/);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

// Включает/выключает пункт; путь к exe обновляется, если программа переехала.
async function sync(enabled, exe) {
  const now = await registered();
  if (!enabled) {
    if (now) await unregister();
    return false;
  }
  await register(exe); // каждый запуск: путь к программе и порядок пунктов всегда актуальны
  return true;
}

// Несколько файлов → Windows запускает по процессу на каждый; собираем их в одну пачку.
function batcher(onBatch, delay = 500) {
  let list = [];
  let timer = null;
  return (paths) => {
    list.push(...paths);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = [...new Set(list)];
      list = [];
      onBatch(batch);
    }, delay);
  };
}

// ---- Пункт в НОВОМ меню Windows 11: подписанный пакет-«паспорт» (shellext/) с внешним содержимым ----
// Пакет ставится только когда сертификат DeskPilot уже доверенный (его добавляет сам пользователь).
const MODERN_NAME = 'local.deskpilot.shell';
const MODERN_VERSION = '1.0.0.1'; // как Version в shellext/AppxManifest.xml

function ps(script, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script],
      { windowsHide: true, timeout }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim().split('\n')[0])) : resolve(String(out).trim())));
  });
}

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const MODERN_CLSID = '0B76B496-D2BB-4578-8C8A-EC27CCAA2919';

// { installed, version, trusted, thumbprint, works, dirCreated }
// works — объект меню реально создаётся (как его создаёт Проводник); dirCreated — когда создана папка установки.
async function modernStatus(cerPath, externalDir) {
  const out = await ps(`$p = Get-AppxPackage -Name ${q(MODERN_NAME)};` +
    `$c = New-Object Security.Cryptography.X509Certificates.X509Certificate2(${q(cerPath)});` +
    `$t = (Test-Path ('Cert:\\LocalMachine\\TrustedPeople\\' + $c.Thumbprint)) -or (Test-Path ('Cert:\\LocalMachine\\Root\\' + $c.Thumbprint));` +
    `$w = $false; if ($p) { try { $o = [Activator]::CreateInstance([type]::GetTypeFromCLSID([guid]'${MODERN_CLSID}')); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o); $w = $true } catch { } };` +
    `$d = ''; if (${q(externalDir || '')} -and (Test-Path ${q(externalDir || '.')})) { $d = (Get-Item ${q(externalDir || '.')}).CreationTimeUtc.Ticks.ToString() };` +
    `@{ installed = [bool]$p; version = [string]$p.Version; trusted = [bool]$t; thumbprint = $c.Thumbprint; works = $w; dirCreated = $d } | ConvertTo-Json -Compress`);
  return JSON.parse(out);
}

// Регистрация пакета. При Add-AppxPackage Windows записывает на папку установки (внешнее содержимое) разрешения
// пакета: условное право для SYSAPPID пакета и права его идентификаторов возможностей. Без них посредник
// (dllhost в контексте пакета) получает «Отказано в доступе», и Проводник молча прячет пункт. Установщик
// DeskPilot пересоздаёт папку и эти разрешения теряются — поэтому после каждой установки пакет снимается
// и регистрируется заново (простое обновление той же версии разрешения не восстанавливает).
async function modernInstall(msixPath, externalDir) {
  await ps(`Get-AppxPackage -Name ${q(MODERN_NAME)} | Remove-AppxPackage;` +
    `Add-AppxPackage -Path ${q(msixPath)} -ExternalLocation ${q(externalDir)} -ForceApplicationShutdown`, 180000);
}

async function modernRemove() {
  await ps(`Get-AppxPackage -Name ${q(MODERN_NAME)} | Remove-AppxPackage`);
}

module.exports = { MODERN_NAME, MODERN_VERSION, MODERN_CLSID, modernStatus, modernInstall, modernRemove, FLAG, KEY, LABEL, parseArgs, commandLine, register, unregister, registered, sync, batcher };
