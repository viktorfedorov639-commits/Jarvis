// Движок локального ИИ: llama.cpp (llama-server) — тот же, что внутри Bionic / LM Studio.
// Поиск моделей .gguf на диске, скачивание движка, запуск/остановка, запросы к модели.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { Readable } = require('stream');

const RELEASES = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=5';
// vulkan — работает на любой видеокарте без лишних библиотек; cuda — NVIDIA, чуть быстрее, но тяжелее.
const BUILDS = {
  vulkan: { title: 'Видеокарта (Vulkan)', mb: 36, assets: [/^llama-b\d+-bin-win-vulkan-x64\.zip$/] },
  cuda: { title: 'Видеокарта NVIDIA (CUDA)', mb: 650, assets: [/^llama-b\d+-bin-win-cuda-12\.4-x64\.zip$/, /^cudart-llama-bin-win-cuda-12\.4-x64\.zip$/] },
  cpu: { title: 'Только процессор', mb: 24, assets: [/^llama-b\d+-bin-win-cpu-x64\.zip$/] },
};

let dir = '';
let proc = null;
let port = 0;
let tail = [];
let current = null; // { model, build }

function init(d) {
  dir = d;
  fs.mkdirSync(dir, { recursive: true });
}

const exe = (build) => path.join(dir, 'llama-' + build, 'llama-server.exe');
const installed = (build) => fs.existsSync(exe(build));

// Папки, где обычно лежат модели: LM Studio / Bionic (в т.ч. папка из их настроек) + свои.
function modelDirs(extra = []) {
  const home = os.homedir();
  const dirs = [path.join(home, '.lmstudio', 'models'), path.join(home, '.cache', 'lm-studio', 'models')];
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, '.lmstudio', 'settings.json'), 'utf8'));
    if (s.downloadsFolder) dirs.push(s.downloadsFolder, path.dirname(s.downloadsFolder));
  } catch { /* LM Studio / Bionic не установлены */ }
  return [...new Set([...dirs, ...extra].filter(Boolean).map((d) => path.normalize(d)))];
}

// Все модели .gguf (без проекторов mmproj и недокачанных .part), глубина до 4 папок.
function scan(extra = []) {
  const found = new Map();
  const walk = (d, depth) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    const mmproj = items.find((i) => i.isFile() && /^mmproj.*\.gguf$/i.test(i.name));
    for (const i of items) {
      const full = path.join(d, i.name);
      if (i.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (i.isFile() && /\.gguf$/i.test(i.name) && !/^mmproj/i.test(i.name)) {
        let size = 0;
        try { size = fs.statSync(full).size; } catch { /* нет доступа */ }
        if (size < 50 * 1024 * 1024) continue; // не модель
        found.set(full.toLowerCase(), { path: full, name: i.name.replace(/\.gguf$/i, ''), size, mmproj: mmproj ? path.join(d, mmproj.name) : '' });
      }
    }
  };
  for (const d of modelDirs(extra)) walk(d, 0);
  return [...found.values()].sort((a, b) => a.size - b.size);
}

async function download(url, dest, onProgress) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'DeskPilot' } });
  if (!res.ok) throw new Error('Не удалось скачать: HTTP ' + res.status);
  const total = Number(res.headers.get('content-length') || 0);
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest + '.part');
    const src = Readable.fromWeb(res.body);
    src.on('data', (c) => { got += c.length; onProgress({ got, total }); });
    src.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    src.pipe(out);
  });
  fs.renameSync(dest + '.part', dest);
}

// Свежий релиз, в котором есть все файлы нужной сборки. llama.cpp помечает каждую сборку
// как prerelease — это нормально, пропускаем только черновики.
function pickRelease(releases, build) {
  const b = BUILDS[build];
  return (releases || []).find((r) => !r.draft && b.assets.every((re) => (r.assets || []).some((a) => re.test(a.name))));
}

async function install(build, onProgress = () => {}) {
  const b = BUILDS[build];
  if (!b) throw new Error('Неизвестная сборка: ' + build);
  const res = await fetch(RELEASES, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error('GitHub недоступен: HTTP ' + res.status);
  const rel = pickRelease(await res.json(), build);
  if (!rel) throw new Error('Не нашёл сборку llama.cpp для Windows');
  const target = path.join(dir, 'llama-' + build);
  fs.mkdirSync(target, { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  for (const re of b.assets) {
    const a = rel.assets.find((x) => re.test(x.name));
    const zip = path.join(dir, a.name);
    await download(a.browser_download_url, zip, (p) => onProgress({ ...p, label: a.name }));
    await new Promise((resolve, reject) => execFile(tar, ['-xf', zip, '-C', target], { windowsHide: true }, (e) => (e ? reject(e) : resolve())));
    fs.rmSync(zip, { force: true });
  }
  // В некоторых архивах файлы лежат во вложенной папке — поднимаем их наверх.
  if (!installed(build)) {
    const nested = fs.readdirSync(target, { withFileTypes: true }).find((d) => d.isDirectory() && fs.existsSync(path.join(target, d.name, 'llama-server.exe')));
    if (nested) for (const f of fs.readdirSync(path.join(target, nested.name))) fs.renameSync(path.join(target, nested.name, f), path.join(target, f));
  }
  if (!installed(build)) throw new Error('В архиве нет llama-server.exe');
  return rel.tag_name;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

// Аргументы запуска: модель, контекст, без «размышлений» (быстрее), проектор картинок, если есть.
function args({ model, mmproj, ctx, think, port: p, extra = [] }) {
  const a = ['-m', model, '--host', '127.0.0.1', '--port', String(p), '-c', String(ctx || 8192), ...extra];
  if (mmproj) a.push('--mmproj', mmproj);
  if (!think) a.push('--reasoning-budget', '0');
  return a;
}

// Видеопамять NVIDIA (байт) через nvidia-smi; 0 — не определена (другая видеокарта или нет драйвера).
let vramCache = null;
function vram() {
  if (vramCache !== null) return Promise.resolve(vramCache);
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 10000 }, (err, out) => {
      const mib = err ? 0 : Math.max(0, ...String(out).split(/\s+/).map((l) => parseInt(l, 10)).filter(Number.isFinite));
      vramCache = mib > 0 ? mib * 1024 * 1024 : 0;
      resolve(vramCache);
    });
  });
}

// opts: { model, mmproj, ctx, think, build, extra }; onState({ status, error })
async function start(opts, onState = () => {}) {
  stop();
  if (!installed(opts.build)) throw new Error('Движок не скачан — нажмите «Скачать движок»');
  if (!fs.existsSync(opts.model)) throw new Error('Файл модели не найден: ' + opts.model);
  port = await freePort();
  tail = [];
  current = { model: opts.model, build: opts.build };
  const me = spawn(exe(opts.build), args({ ...opts, port }), { cwd: path.dirname(exe(opts.build)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  proc = me;
  const keep = (d) => {
    tail.push(String(d));
    if (tail.length > 60) tail.shift();
  };
  me.stdout.on('data', keep);
  me.stderr.on('data', keep);
  me.on('exit', (code) => {
    if (proc === me) {
      proc = null;
      current = null;
      if (!me.stoppedByUs) onState({ status: 'error', error: `Движок остановился (код ${code}). ${log().slice(-400)}` });
    }
  });
  // Большая модель грузится до нескольких минут: /health отвечает 503, пока идёт загрузка.
  const until = Date.now() + 10 * 60000;
  while (Date.now() < until) {
    if (proc !== me) throw new Error(`Движок не запустился. ${log().slice(-400)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return port;
    } catch { /* ещё не слушает */ }
    await new Promise((r) => setTimeout(r, 700));
  }
  stop();
  throw new Error('Модель не загрузилась за 10 минут');
}

function stop() {
  const p = proc;
  proc = null;
  current = null;
  if (p) {
    p.stoppedByUs = true;
    try { p.kill(); } catch { /* уже остановлен */ }
  }
}

const running = () => !!proc;
const log = () => tail.join('').slice(-3000);
const endpoint = () => (proc ? `http://127.0.0.1:${port}/v1` : '');

// Ответ модели на диалог [{role, content}] + скорость генерации.
async function chat(messages, { maxTokens = 1024, signal } = {}) {
  if (!proc) throw new Error('Локальный ИИ не запущен');
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local', messages, max_tokens: maxTokens }),
    signal: signal || AbortSignal.timeout(10 * 60000),
  });
  if (!res.ok) throw new Error('Локальный ИИ: HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const body = await res.json();
  const msg = body.choices?.[0]?.message || {};
  return {
    text: String(msg.content || '').trim(),
    tps: body.timings?.predicted_per_second ? Math.round(body.timings.predicted_per_second * 10) / 10 : null,
    ms: Date.now() - t0,
  };
}

module.exports = { BUILDS, vram, pickRelease, init, installed, install, modelDirs, scan, args, start, stop, running, log, endpoint, chat, current: () => current };
