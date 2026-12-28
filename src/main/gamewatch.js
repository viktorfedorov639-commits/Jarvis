// Слежение за играми: какой процесс сейчас игра, когда она запустилась и завершилась.
// Один опрос на всё приложение — игровой режим, монитор/сессии и журнал боёв подписываются на события.
// Список игр: известные exe (War Thunder) + библиотека Steam + игры, добавленные вручную в настройках.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const POLL_MS = 5000; // tasklist дешёвый; 5 с хватает, чтобы не пропустить старт игры
const GAMES = [{ exe: 'aces.exe', name: 'War Thunder' }];
// Служебные файлы игр: лаунчеры, краш-репорты, античиты, оверлеи — это не сама игра.
const SKIP = /(^|[-_. ])(launcher|launch|crash|crashreport|crashpad|report|updater|update|installer|setup|redist|vcredist|dxsetup|dxwebsetup|anticheat|easyanticheat|battleye|beservice|webhelper|cef|overlay|helper|service|unins|uninstall|prereq|steam|steamwebhelper|epicgameslauncher|socialclub)([-_. ]|$)|unitycrashhandler\d*|easyanticheat|battleye|start_protected_game/i;
const MAX_SCAN_DEPTH = 2;
const MAX_EXE_PER_GAME = 4;

let timer = null;
let running = null; // { exe, name, pid, since } | null
const subs = new Set();
let custom = []; // [{ exe, name }] из настроек
let steam = new Map(); // exe.toLowerCase() -> { exe, name }
let catalog = new Map(); // итоговый справочник
let steamStarted = false;
let polling = false;

function normalizeExe(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  // В настройках можно указать путь — берём только имя файла.
  const base = s.split(/[\\/]/).pop();
  return /\.exe$/i.test(base) ? base : '';
}

function rebuild() {
  const m = new Map();
  for (const g of GAMES) m.set(g.exe.toLowerCase(), g);
  for (const [k, v] of steam) if (!m.has(k)) m.set(k, v);
  for (const g of custom) {
    const exe = normalizeExe(g.exe);
    if (exe) m.set(exe.toLowerCase(), { exe, name: String(g.name || exe).slice(0, 80) });
  }
  catalog = m;
}

function setCustom(list) {
  custom = (Array.isArray(list) ? list : []).filter((g) => g && normalizeExe(g.exe)).slice(0, 200);
  rebuild();
}

function tasklist() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000, maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return resolve(null);
      resolve(String(out).split(/\r?\n/).map((l) => l.split('","').map((x) => x.replace(/^"|"$/g, ''))).filter((c) => c.length > 1));
    });
  });
}

// rows: [[имя, pid, …]] → запущенная игра или null. Точная форма ответа важна для старых тестов.
function findGame(rows, map = catalog) {
  for (const g of GAMES) {
    const row = rows.find((r) => String(r[0]).toLowerCase() === g.exe);
    if (row) return { exe: g.exe, name: g.name, pid: Number(row[1]) || 0 };
  }
  for (const r of rows) {
    const hit = map.get(String(r[0]).toLowerCase());
    if (hit) return { exe: String(r[0]), name: hit.name, pid: Number(r[1]) || 0 };
  }
  return null;
}

function emit(type, game) {
  for (const fn of subs) {
    try { fn(type, game); } catch (e) { console.error('gamewatch', e); }
  }
}

async function poll() {
  if (polling) return; // tasklist не успел за 5 с — не запускаем второй
  polling = true;
  try {
    const rows = await tasklist();
    if (!rows) return;
    const g = findGame(rows);
    if (g && !running) {
      running = { ...g, since: Date.now() };
      emit('start', running);
    } else if (!g && running) {
      const was = { ...running, until: Date.now() };
      running = null;
      emit('stop', was);
    }
  } finally {
    polling = false;
  }
}

// ───────────────────────── Библиотека Steam ─────────────────────────

function ps(command, timeout = 8000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout }, (err, out) => {
      resolve(err ? '' : String(out || '').trim());
    });
  });
}

function vdfPaths(text) {
  const out = [];
  const re = /"path"\s+"([^"]+)"/gi;
  let m;
  while ((m = re.exec(text))) out.push(m[1].replace(/\\\\/g, '\\'));
  return out;
}

function acfValue(text, key) {
  const m = new RegExp(`"${key}"\\s+"([^"]*)"`, 'i').exec(text);
  return m ? m[1] : '';
}

// Ищем exe в папке игры не глубже двух уровней: лаунчеры и античиты отсекаем.
function findExes(dir, depth = 0) {
  const out = [];
  if (depth > MAX_SCAN_DEPTH) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (out.length >= MAX_EXE_PER_GAME) break;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (/^(bin|binaries|win64|win32|x64|game|client)$/i.test(e.name) || depth === 0) out.push(...findExes(full, depth + 1));
    } else if (/\.exe$/i.test(e.name) && !SKIP.test(e.name)) {
      try {
        const size = fs.statSync(full).size;
        if (size > 200 * 1024) out.push({ exe: e.name, size });
      } catch { /* файл занят или исчез */ }
    }
    if (out.length >= MAX_EXE_PER_GAME) break;
  }
  return out.sort((a, b) => b.size - a.size).slice(0, MAX_EXE_PER_GAME);
}

async function loadSteamCatalog() {
  if (steamStarted) return;
  steamStarted = true;
  try {
    const root = await ps("$p=(Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue).SteamPath; if($p){$p}");
    if (!root) return;
    const libraries = new Set([root]);
    try {
      for (const p of vdfPaths(fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8'))) libraries.add(p);
    } catch { /* один Steam без дополнительных библиотек */ }
    const map = new Map();
    for (const lib of libraries) {
      const apps = path.join(lib, 'steamapps');
      let manifests;
      try { manifests = fs.readdirSync(apps).filter((f) => /^appmanifest_\d+\.acf$/i.test(f)); } catch { continue; }
      for (const file of manifests) {
        let text;
        try { text = fs.readFileSync(path.join(apps, file), 'utf8'); } catch { continue; }
        const name = acfValue(text, 'name');
        const dir = acfValue(text, 'installdir');
        if (!name || !dir) continue;
        for (const exe of findExes(path.join(apps, 'common', dir))) map.set(exe.exe.toLowerCase(), { exe: exe.exe, name });
      }
    }
    steam = map;
    rebuild();
  } catch (e) {
    console.error('gamewatch: библиотека Steam', e.message);
  }
}

function subscribe(fn) {
  subs.add(fn);
  if (!timer) {
    timer = setInterval(() => poll().catch(() => {}), POLL_MS);
    timer.unref?.();
    poll().catch(() => {});
    // Скан Steam не блокирует старт приложения: начинаем через несколько секунд.
    setTimeout(() => loadSteamCatalog().catch(() => {}), 5000).unref?.();
  } else if (running) {
    try { fn('start', running); } catch { /* подписчик сам разберётся */ }
  }
  return () => {
    subs.delete(fn);
    if (!subs.size) { clearInterval(timer); timer = null; running = null; }
  };
}

module.exports = {
  subscribe,
  current: () => running,
  findGame,
  GAMES,
  setCustom,
  refreshCatalog: () => { steamStarted = false; return loadSteamCatalog(); },
  catalog: () => catalog,
  _poll: poll,
  _test: { normalizeExe, vdfPaths, acfValue, findExes },
};
