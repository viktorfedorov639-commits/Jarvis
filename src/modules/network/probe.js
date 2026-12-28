// Отдельный долгоживущий процесс NetProbe.ps1 (пинги, шлюзы, соединения игры). Перезапуск при падении.
const { spawn } = require('child_process');
const path = require('path');

let proc = null;
let buf = '';
let nextId = 1;
const waiting = new Map();
let stopped = false;

function script() {
  return path.join(__dirname, '..', '..', 'main', 'native', 'NetProbe.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

function start() {
  if (proc) return;
  stopped = false;
  proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script()], { windowsHide: true });
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.ok) w.resolve(m.data);
      else w.reject(new Error(m.error));
    }
  });
  proc.on('exit', () => {
    proc = null;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error('Сетевой помощник перезапускается')); }
    waiting.clear();
  });
  proc.on('error', () => { proc = null; });
}

function call(cmd, args = {}, timeout = 15000) {
  if (stopped) return Promise.reject(new Error('Сетевой помощник остановлен'));
  start();
  if (!proc) return Promise.reject(new Error('Не удалось запустить сетевой помощник'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('Сетевой помощник не ответил')); }, timeout);
    waiting.set(id, { resolve, reject, timer });
    proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });
}

function stop() {
  stopped = true;
  if (proc) proc.kill();
  proc = null;
}

module.exports = {
  ping: (targets, timeout = 1000) => call('ping', { targets, timeout }, timeout + 10000),
  gateways: () => call('gateways'),
  netstat: () => call('netstat', {}, 5000),
  conns: (names) => call('conns', { names }),
  stop,
  restart: () => { stopped = false; },
};
