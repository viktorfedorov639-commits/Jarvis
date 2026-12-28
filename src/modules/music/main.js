// Музыка: интеграция с плеером Riff (github.com/rootscripts/riff).
// Riff управляется через плагин «DeskPilot Bridge»: он забирает команды с 127.0.0.1:47831 и сообщает,
// что сейчас играет. Без плагина работают системные медиакнопки (пауза/дальше/назад).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell } = require('electron');
const { execFile, spawn } = require('child_process');

const PORT = Number(process.env.DP_RIFF_PORT) || 47831; // плагин Riff стучится на 47831; переменная — для тестов
const RELEASES = 'https://api.github.com/repos/rootscripts/riff/releases?per_page=5';
const STALE_MS = 5000; // плагин опрашивает раз в 0,7 с — молчание дольше 5 с значит «Riff закрыт»

let ctx = null;
let server = null;
let queue = []; // команды для плагина
let nowPlaying = null;
let lastSeen = 0;
let nextId = 1;
const waiters = new Map(); // id команды → resolve
let installing = null;

const pluginSrc = () => path.join(__dirname, 'riff-plugin.js');
const coreSrc = () => path.join(__dirname, 'riff-core.js');
// Плагин, уже добавленный в Riff (Riff копирует файл к себе в %LOCALAPPDATA%\Riff\plugins).
const riffPluginsDir = () => process.env.DP_RIFF_PLUGINS_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Riff', 'plugins');
const connected = () => Date.now() - lastSeen < STALE_MS;

function riffExe() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cands = [
    path.join(local, 'Programs', 'riff', 'Riff.exe'),
    path.join(local, 'Programs', 'Riff', 'Riff.exe'),
    path.join(local, 'Programs', 'riff', 'riff.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Riff', 'Riff.exe'),
  ];
  return cands.find((c) => fs.existsSync(c)) || '';
}

function emit() {
  ctx.emit('music', 'state', overview());
}

function overview() {
  return { exe: riffExe(), connected: connected(), nowPlaying, installing, pluginPath: exportPath(), bridge: !!server, pluginUpdated };
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 100000) req.destroy(); });
    req.on('end', () => resolve(b));
  });
}

// Кто может обращаться к мосту: Host — только наш локальный адрес (защита от DNS rebinding);
// Origin — не веб-страница из интернета (у Riff это file://, свой протокол или локальный адрес).
function allowedCaller(h) {
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
  if (!local.test(String(h.host || '').toLowerCase())) return false;
  const m = String(h.origin || '').toLowerCase().match(/^https?:\/\/(.+)$/);
  return !m || local.test(m[1]);
}

// Локальный мост: принимает только 127.0.0.1, отвечает плагину Riff.
function startServer() {
  server = http.createServer(async (req, res) => {
    // Мост — только для плагина внутри Riff. Сайт, открытый в браузере на этом ПК, не должен
    // читать очередь команд или подделывать состояние: веб-источники и чужой Host отклоняем.
    if (!allowedCaller(req.headers)) { res.statusCode = 403; return res.end(); }
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.end();
    const url = req.url.split('?')[0];
    if (url === '/riff/poll') {
      lastSeen = Date.now();
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(queue.shift() || {}));
    }
    if (url === '/riff/state' && req.method === 'POST') {
      lastSeen = Date.now();
      try {
        const s = JSON.parse(await readBody(req));
        const prev = JSON.stringify(nowPlaying);
        nowPlaying = { track: s.track, playing: s.playing, volume: s.volume, position: s.position, duration: s.duration };
        if (s.done && waiters.has(s.done)) {
          waiters.get(s.done)(s.error ? { ok: false, error: s.error } : { ok: true });
          waiters.delete(s.done);
        }
        if (JSON.stringify(nowPlaying) !== prev) emit();
      } catch { /* битый запрос */ }
      return res.end('ok');
    }
    if (url === '/riff/core.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(fs.readFileSync(coreSrc()));
    }
    if (url === '/riff/plugin.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      return res.end(fs.readFileSync(pluginSrc()));
    }
    res.statusCode = 404;
    res.end();
  });
  server.on('error', () => { server = null; }); // порт занят — работаем только медиакнопками
  server.listen(PORT, '127.0.0.1');
}

// Команда плагину; ждём подтверждения до 15 с (поиск трека занимает пару секунд).
function send(cmd) {
  if (!connected()) return Promise.resolve({ ok: false, error: 'Riff не подключён' });
  const c = { ...cmd, id: nextId++ };
  queue.push(c);
  return new Promise((resolve) => {
    waiters.set(c.id, resolve);
    setTimeout(() => {
      if (!waiters.delete(c.id)) return;
      queue = queue.filter((q) => q.id !== c.id); // не выполнять «опоздавшую» команду через минуты
      resolve({ ok: false, error: 'Riff не ответил' });
    }, 15000).unref();
  });
}

// Без плагина — системные медиаклавиши (Riff их понимает).
function mediaKey(key) {
  const code = { toggle: 179, next: 176, prev: 177 }[key];
  if (!code) return Promise.resolve();
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-Command', `(New-Object -ComObject WScript.Shell).SendKeys([char]${code})`], { windowsHide: true }, () => resolve()));
}

// Если старая версия плагина уже стоит в Riff — заменяем её загрузчиком (Riff подхватит при перезапуске).
let pluginUpdated = false;
function syncInstalledPlugin(dir = riffPluginsDir()) {
  try {
    const fresh = fs.readFileSync(pluginSrc());
    for (const f of fs.readdirSync(dir)) {
      if (!/\.js$/i.test(f)) continue;
      const full = path.join(dir, f);
      const cur = fs.readFileSync(full);
      if (!/@name\s+DeskPilot Bridge/.test(cur.toString('utf8')) || cur.equals(fresh)) continue;
      fs.writeFileSync(full, fresh);
      pluginUpdated = true;
    }
  } catch { /* Riff не установлен или плагин не добавлен */ }
  return pluginUpdated;
}

function exportPath() {
  return path.join(os.homedir(), 'Documents', 'DeskPilot', 'deskpilot-riff-bridge.js');
}

const api = {
  overview,
  // cmd: play (query — найти и включить), pause, toggle, next, prev, volume (value 0–100)
  async control(cmd, arg) {
    if (cmd === 'play' && !arg && !connected()) return mediaKey('toggle').then(() => ({ ok: true }));
    if (connected()) return send({ cmd, query: cmd === 'play' ? arg : undefined, value: cmd === 'volume' ? arg : undefined });
    if (['toggle', 'pause', 'next', 'prev'].includes(cmd)) {
      await mediaKey(cmd === 'pause' ? 'toggle' : cmd);
      return { ok: true, via: 'media-keys' };
    }
    throw new Error(riffExe() ? 'Riff не подключён: запустите Riff и добавьте плагин DeskPilot Bridge' : 'Riff не установлен');
  },
  // Копия плагина в «Документы\DeskPilot» — оттуда его удобно добавить в Riff.
  exportPlugin() {
    const dest = exportPath();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(pluginSrc(), dest);
    shell.showItemInFolder(dest);
    return dest;
  },
  launch() {
    const exe = riffExe();
    if (!exe) throw new Error('Riff не установлен');
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  },
  // Скачивает официальный установщик Riff с GitHub и запускает его (установка — в окне установщика).
  async install() {
    if (installing) throw new Error('Уже скачиваю');
    installing = { got: 0, total: 0 };
    emit();
    try {
      const rel = await (await fetch(RELEASES, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' } })).json();
      const asset = rel.filter((r) => !r.draft).flatMap((r) => r.assets).find((a) => /^riff-[\d.]+-win-x64\.exe$/i.test(a.name));
      if (!asset) throw new Error('Не нашёл установщик Riff для Windows');
      const dest = path.join(os.tmpdir(), asset.name);
      const res = await fetch(asset.browser_download_url, { redirect: 'follow', headers: { 'user-agent': 'DeskPilot' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      installing.total = Number(res.headers.get('content-length') || 0);
      const out = fs.createWriteStream(dest);
      for await (const chunk of res.body) {
        out.write(chunk);
        installing.got += chunk.length;
      }
      await new Promise((r) => out.end(r));
      spawn(dest, [], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, file: dest };
    } finally {
      installing = null;
      emit();
    }
  },
  // Для Jarvis: строка-отчёт.
  async jarvis({ cmd = 'now', query, value }) {
    if (cmd === 'now') {
      if (!connected()) return riffExe() ? 'Riff не подключён к DeskPilot (не запущен или нет плагина).' : 'Riff не установлен.';
      const t = nowPlaying?.track;
      return t ? `${nowPlaying.playing ? 'Играет' : 'На паузе'}: ${t.artist} — ${t.title}` : 'Сейчас ничего не играет';
    }
    if (cmd === 'launch') return api.launch() && 'Riff запущен';
    const r = await api.control(cmd, cmd === 'volume' ? value : query);
    return r.ok ? `Готово${cmd === 'play' && query ? ': ищу и включаю «' + query + '»' : ''}` : 'Не получилось: ' + r.error;
  },
};

module.exports = {
  id: 'music',
  api,
  _test: { syncInstalledPlugin, coreSrc, allowedCaller },
  async start(c) {
    ctx = c;
    startServer();
    syncInstalledPlugin();
  },
  async stop() {
    if (server) server.close();
    server = null;
  },
};
