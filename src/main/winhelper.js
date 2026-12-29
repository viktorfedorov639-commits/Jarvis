// Обёртка над WinHelper.ps1: один долгоживущий процесс PowerShell, запросы по JSON-строкам.
const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

function scriptPath() {
  // В собранном приложении скрипт распакован рядом с app.asar.
  return path.join(__dirname, 'native', 'WinHelper.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

let proc = null;
let ready = null;
let nextId = 1;
const pending = new Map();
let stopped = false;
let quickExits = 0;
let timeouts = 0; // подряд неотвеченных запросов — признак зависшего PowerShell
const READY_MS = Number(process.env.DP_WH_READY_MS) || 20000;
const HUNG_AFTER = 3;

// Сразу после входа в Windows PowerShell иногда так и не сообщает о готовности. Раньше все вызовы
// ждали его вечно: буфер обмена молча переставал сохранять. Теперь зависший помощник перезапускается.
function restart(reason) {
  console.error('[winhelper] перезапуск:', reason);
  const p = proc;
  proc = null;
  ready = null;
  timeouts = 0;
  if (p) { p.removeAllListeners('exit'); try { p.kill(); } catch { /* уже завершён */ } }
  for (const x of pending.values()) { clearTimeout(x.timer); x.reject(new Error('winhelper перезапущен: ' + reason)); }
  pending.clear();
}

let respawnTimer = null;
function start() {
  if (proc) return ready;
  stopped = false;
  clearTimeout(respawnTimer);
  proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', process.env.DP_WH_SCRIPT || scriptPath()], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const bornAt = Date.now();
  proc.stdin.setDefaultEncoding('utf8');
  proc.stdin.on('error', () => { /* процесс завершился — обработает 'exit' */ });
  const me = proc;
  let failReady = () => {};
  ready = new Promise((resolve, reject) => {
    failReady = reject;
    const t = setTimeout(() => {
      if (proc === me) restart('нет сигнала готовности за ' + READY_MS / 1000 + ' с');
      reject(new Error('winhelper не запустился'));
    }, READY_MS);
    t.unref?.();
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.ready) { clearTimeout(t); return resolve(true); }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      timeouts = 0;
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error));
    });
  });
  proc.stderr.on('data', (d) => console.error('[winhelper]', d.toString()));
  ready.catch(() => { /* ждущие вызовы получат ошибку сами */ });
  proc.on('exit', () => {
    if (proc !== me) return;
    proc = null;
    ready = null;
    failReady(new Error('winhelper завершился при запуске')); // не заставлять вызовы ждать весь таймаут готовности
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('winhelper завершился')); }
    pending.clear();
    // Быстрые падения подряд (скрипт заблокирован антивирусом и т. п.) — пауза растёт до минуты,
    // чтобы не запускать PowerShell каждые 2 секунды бесконечно.
    quickExits = Date.now() - bornAt < 10000 ? quickExits + 1 : 0;
    if (stopped) return;
    respawnTimer = setTimeout(() => { if (!stopped) start().catch(() => {}); }, Math.min(60000, 2000 * 2 ** Math.min(quickExits, 5)));
    respawnTimer.unref?.();
  });
  return ready;
}

async function call(cmd, args = {}, timeout = 5000) {
  await start();
  if (!proc) throw new Error('winhelper не запущен');
  const id = nextId++;
  const me = proc;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      // Несколько запросов подряд без ответа — процесс завис: перезапускаем.
      if (++timeouts >= HUNG_AFTER && proc === me) restart(`${HUNG_AFTER} запроса без ответа`);
      reject(new Error(`winhelper: таймаут ${cmd}`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    me.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });
}

function stop() {
  stopped = true;
  clearTimeout(respawnTimer); // иначе отложенный перезапуск оставил бы PowerShell после выхода
  if (proc) proc.kill();
}

module.exports = {
  start,
  stop,
  foreground: () => call('fg'),
  clipSeq: () => call('clipseq'),
  clipInfo: () => call('clipinfo'),
  focus: (hwnd) => call('focus', { hwnd }),
  typeText: (text) => call('type', { text }, 15000),
  paste: () => call('paste'),
  pasteClean: () => call('pasteclean'),
  mediaKey: (vk) => call('mediakey', { vk }),
  // Громкость системы 0–100 и «без звука»: { level, muted }.
  volume: () => call('volget'),
  setVolume: ({ level, muted } = {}) => call('volset', { level, muted }),
  // Текст с экрана: доступные языки распознавания и распознавание PNG-файла.
  ocrLangs: () => call('ocrlangs', {}, 30000),
  ocr: (file, lang) => call('ocr', { path: file, lang }, 30000),
  // LocalSend: самоподписанный сертификат { pfx (base64), fingerprint }.
  localsendCert: (pass) => call('lscert', { pass }, 30000),
  // Агент Jarvis: координаты — физические пиксели экрана.
  click: (x, y, button = 'left', double = false) => call('click', { x, y, button, double }),
  moveMouse: (x, y, relative = false) => call(relative ? 'mousemoveby' : 'mousemove', { x, y }),
  mouseButton: (button = 'left', down = true) => call('mousebutton', { button, down }),
  scroll: (x, y, amount) => call('scroll', { x, y, amount }),
  wheel: (amount) => call('wheel', { amount }),
  keys: (keys) => call('keys', { keys }),
  windows: () => call('windows'),
  activate: (title) => call('activate', { title }),
  // UI Automation: дерево элементов окна и действия по нему — без снимков экрана.
  // o: { title, hwnd, depth, max } для дерева; для действий — { index } или селектор { title, name, role, id, nth }.
  uiTree: (o = {}) => call('uitree', o, 20000),
  uiClick: (o = {}) => call('uiclick', o, 15000),
  uiSetText: (o = {}) => call('uisettext', o, 15000),
  uiFocus: (o = {}) => call('uifocus', o, 10000),
  // Буфер обмена: картинка как PNG base64 ('' — картинки нет) и запись картинки из файла.
  clipImage: () => call('clipimage', {}, 15000),
  setClipImage: (file) => call('setclipimage', { path: file }, 15000),
  // VPN: системный прокси Windows. Возвращает адрес прокси, если он включён, иначе ''.
  sysProxy: (enable, server = '', bypass = '') => call('sysproxy', { enable, server, bypass }),
  sysProxyState: () => call('sysproxystate'),
  // Закрепить программу на панели задач ('pinned' | 'already' | 'unsupported').
  pinTaskbar: (path) => call('taskbarpin', { path }, 10000),
};
