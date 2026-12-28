// BLE-маяк ПК для поиска телефоном: компилирует крошечный WinRT-helper в папку данных и держит его,
// пока работает сервер «Телефона». В объявлении только IP/порт/протокол — ключи и сертификаты не передаются.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

let child = null;
let currentKey = '';
let busy = false;
let generation = 0;
let lastError = '';

function run(file, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || stdout || err.message).trim().slice(0, 500)));
      else resolve(String(stdout || ''));
    });
  });
}

function frameworkDir() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const x64 = path.join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  return fs.existsSync(path.join(x64, 'csc.exe')) ? x64 : path.join(root, 'Microsoft.NET', 'Framework', 'v4.0.30319');
}

async function compileHelper(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'DeskPilotBleBeacon.exe');
  // Исходник лежит в app.asar: внешний csc его не прочитает, поэтому сначала копируем в данные.
  const source = fs.readFileSync(path.join(__dirname, 'BleBeacon.cs'), 'utf8');
  const src = path.join(dir, 'BleBeacon.cs');
  let same = false;
  try { same = fs.readFileSync(src, 'utf8') === source; } catch { /* ещё не скопирован */ }
  if (!same) fs.writeFileSync(src, source);
  if (fs.existsSync(exe) && fs.statSync(exe).mtimeMs >= fs.statSync(src).mtimeMs) return exe;

  const fw = frameworkDir();
  const winmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WinMetadata');
  const csc = path.join(fw, 'csc.exe');
  await run(csc, [
    '/nologo', '/target:exe', `/out:${exe}`,
    `/r:${path.join(winmd, 'Windows.Foundation.winmd')}`,
    `/r:${path.join(winmd, 'Windows.Devices.winmd')}`,
    `/r:${path.join(winmd, 'Windows.Storage.winmd')}`,
    `/r:${path.join(fw, 'System.Runtime.dll')}`,
    src,
  ], 45000);
  return exe;
}

function stop() {
  generation++;
  currentKey = '';
  const p = child;
  child = null;
  if (!p) return;
  try { p.stdin.write('stop\n'); p.stdin.end(); } catch { /* процесс уже завершён */ }
  const timer = setTimeout(() => { try { p.kill(); } catch { /* уже завершён */ } }, 700);
  timer.unref?.();
}

// cfg: { ip, port, https, instance } или null для остановки. Повторный sync с тем же адресом ничего не делает.
async function sync(dir, cfg) {
  if (!cfg) { stop(); return; }
  const key = JSON.stringify(cfg);
  if (child && key === currentKey) return;
  if (busy) return; // следующий периодический sync применит актуальный адрес
  busy = true;
  try {
    stop();
    const expected = generation;
    const exe = await compileHelper(dir);
    if (expected !== generation) return; // сервер успели выключить, пока шла компиляция
    const p = spawn(exe, [cfg.ip, String(cfg.port), cfg.https ? '1' : '0', cfg.instance], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child = p;
    currentKey = key;
    lastError = '';
    p.stdout.on('data', (d) => {
      const text = String(d);
      if (/ERROR|Aborted|Failed/i.test(text)) lastError = text.trim().slice(0, 300);
    });
    p.stderr.on('data', (d) => { lastError = String(d).trim().slice(0, 300); });
    p.on('error', (e) => { lastError = e.message; if (child === p) { child = null; currentKey = ''; } });
    p.on('exit', () => { if (child === p) { child = null; currentKey = ''; } });
  } catch (e) {
    lastError = e.message || String(e);
  } finally {
    busy = false;
  }
}

module.exports = {
  sync,
  stop,
  status: () => ({ running: !!child, error: lastError }),
};
