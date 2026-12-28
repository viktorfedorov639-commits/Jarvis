// Shift+C в Проводнике → выделенные файлы на телефон. Сам перехват — отдельный процесс ExplorerHook.ps1:
// клавиатура перехватывается только пока активно окно Проводника. Здесь — запуск, перезапуск и разбор вывода.
const { spawn } = require('child_process');
const path = require('path');

let proc = null;
let onSend = null;
let wanted = false;
let restartTimer = null;
let fails = 0;

function script() {
  return path.join(__dirname, 'native', 'ExplorerHook.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

// Строка вывода → { send: [...] } | { error } | null.
function parseLine(line) {
  try {
    const m = JSON.parse(line);
    if (Array.isArray(m.send)) return { send: m.send.filter((p) => typeof p === 'string' && p) };
    if (m.error) return { error: String(m.error) };
  } catch { /* не JSON — служебный вывод */ }
  return null;
}

function launch() {
  if (proc || !wanted) return;
  const started = Date.now();
  proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script()], { windowsHide: true });
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const r = parseLine(buf.slice(0, i).trim());
      buf = buf.slice(i + 1);
      if (r && r.send && r.send.length && onSend) onSend(r.send);
      if (r && r.error) console.error('explorer hook:', r.error);
    }
  });
  proc.on('exit', () => {
    proc = null;
    if (!wanted) return;
    // Упал — перезапускаем с паузой; если падает сразу раз за разом, ждём дольше.
    fails = Date.now() - started < 10000 ? fails + 1 : 0;
    restartTimer = setTimeout(launch, Math.min(5 * 60000, 3000 * 2 ** fails));
  });
  proc.on('error', () => { proc = null; });
}

function start(handler) {
  onSend = handler;
  wanted = true;
  launch();
}

function stop() {
  wanted = false;
  clearTimeout(restartTimer);
  if (proc) {
    try { proc.stdin.end(); } catch { /* уже закрыт */ }
    proc.kill();
  }
  proc = null;
}

module.exports = { start, stop, parseLine, running: () => !!proc };
