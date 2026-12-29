// Лаунчер (как PowerToys Run / Raycast): горячая клавиша → строка поиска поверх всех окон.
// Ищет программы из меню «Пуск», файлы (Everything, если установлен, иначе свой индекс папок
// пользователя), разделы и действия DeskPilot, избранное буфера; считает выражения; ищет в интернете.
const { BrowserWindow, globalShortcut, screen, shell, clipboard, nativeImage, app, dialog } = require('electron');
const { Worker } = require('worker_threads');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rank, calc, fmtNum, best } = require('./search');

const REINDEX_MS = 30 * 60000;
const TEXT_EXT = /\.(txt|md|log|json|js|ts|css|html?|xml|ya?ml|ini|cfg|conf|csv|ps1|bat|cmd|py|lua|blk|blkx)$/i;

let ctx = null;
let win = null;
let hotkey = null;
let prevHwnd = null;
let apps = []; // { name, id }
let files = []; // [path, isDir]
let indexedAt = 0;
let indexing = false;
let reindexTimer = null;
let usage = {};
let es = null; // путь к es.exe (Everything CLI) или ''

const cfg = () => ctx.settings.get().launcher;
const usageFile = () => ctx.store.dataPath('launcher', 'usage.json');

function workerPath() {
  return path.join(__dirname, 'index-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

function ps(script, timeout = 30000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script],
      { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err ? '' : String(out)));
  });
}

// Программы: Get-StartApps — всё, что есть в меню «Пуск» (обычные и из Microsoft Store).
async function loadApps() {
  const out = await ps('Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress');
  try {
    const list = [].concat(JSON.parse(out || '[]'));
    const skip = /^(uninstall|удал|readme|справка|help|документация|website|веб-сайт)/i;
    apps = list.filter((a) => a && a.Name && !skip.test(a.Name)).map((a) => ({ name: a.Name, id: a.AppID }));
  } catch { /* оставляем прежний список */ }
}

function findEs() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'es.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Everything', 'es.exe'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  for (const dir of String(process.env.PATH || '').split(';')) {
    const p = path.join(dir, 'es.exe');
    if (dir && fs.existsSync(p)) return p;
  }
  return '';
}

function userRoots() {
  const home = os.homedir();
  const roots = ['desktop', 'documents', 'downloads', 'pictures', 'videos', 'music'].map((k) => { try { return app.getPath(k); } catch { return ''; } });
  const one = path.join(home, 'OneDrive');
  if (fs.existsSync(one)) roots.push(one);
  for (const extra of cfg().folders || []) roots.push(extra);
  return [...new Set(roots.filter((r) => r && fs.existsSync(r)))];
}

function reindex() {
  if (indexing) return;
  indexing = true;
  let acc = [];
  const w = new Worker(workerPath(), { workerData: { roots: userRoots(), max: 200000, depth: 7 } });
  w.on('message', (msg) => {
    if (!msg || !msg.t) return;
    if (msg.t === 'chunk') { acc = acc.concat(msg.items); return; }
    if (msg.t === 'done') { files = acc; indexedAt = Date.now(); indexing = false; w.terminate(); }
  });
  w.on('error', () => { indexing = false; });
  w.on('exit', () => { if (indexing) { indexing = false; } });
}

// Everything: поиск по всем дискам за миллисекунды (нужны запущенный Everything и es.exe).
function everything(query, n = 15) {
  return new Promise((resolve) => {
    if (!es) return resolve(null);
    execFile(es, ['-n', String(n), '-utf8-bom', query], { windowsHide: true, timeout: 1500, encoding: 'utf8' }, (err, out) => {
      if (err) return resolve(null);
      resolve(String(out).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map((p) => [p, 0]));
    });
  });
}

// Разделы и действия самого DeskPilot.
function builtins() {
  const sec = (id, title, kw) => ({ key: 'sec:' + id, kind: 'section', title, subtitle: 'Раздел DeskPilot', id, keywords: kw });
  const act = (id, title, sub, kw) => ({ key: 'act:' + id, kind: 'action', title, subtitle: sub, id, keywords: kw });
  return [
    sec('timeline', 'Таймлайн', 'timeline время активность неделя отчёт'),
    sec('clipboard', 'Буфер обмена', 'clipboard история избранное'),
    sec('disk', 'Диск', 'disk место дубликаты'),
    sec('network', 'Сеть', 'network пинг ping задержка'),
    sec('phone', 'Телефон', 'phone localsend'),
    sec('localai', 'Локальный ИИ', 'ai нейросеть модель'),
    sec('jarvis', 'Jarvis', 'jarvis голос ассистент'),
    sec('vpn', 'VPN', 'vpn'),
    sec('settings', 'Настройки DeskPilot', 'settings'),
    act('ocr', 'Текст с экрана', 'Выделить область и скопировать текст', 'ocr распознать текст скриншот'),
    act('clippopup', 'История буфера', 'Окно истории буфера обмена', 'clipboard вставить'),
    act('lock', 'Заблокировать компьютер', 'Win+L', 'lock блокировка'),
    act('emptybin', 'Очистить корзину', 'Спросит подтверждение', 'recycle корзина'),
  ];
}

async function runAction(id) {
  const mod = (m) => (ctx.module ? ctx.module(m) : null);
  if (id === 'ocr') return mod('screentext') ? mod('screentext').api.start() : null;
  if (id === 'clippopup') return mod('clipboard') ? mod('clipboard').api.showPopup() : null;
  if (id === 'lock') return execFile('rundll32.exe', ['user32.dll,LockWorkStation']);
  if (id === 'emptybin') {
    const r = await dialog.showMessageBox({ type: 'warning', buttons: ['Очистить', 'Отмена'], defaultId: 1, cancelId: 1, message: 'Очистить корзину?', detail: 'Файлы из корзины будут удалены насовсем.' });
    if (r.response === 0) await ps('Clear-RecycleBin -Force -ErrorAction SilentlyContinue');
  }
  return null;
}

async function search(query) {
  const q = String(query || '').trim();
  const out = [];
  const v = calc(q);
  if (v !== null) out.push({ key: 'calc', kind: 'calc', title: `= ${fmtNum(v)}`, subtitle: 'Enter — скопировать результат', value: String(v), score: 1000 });

  const pool = [
    ...builtins(),
    ...apps.map((a) => ({ key: 'app:' + a.id, kind: 'app', title: a.name, subtitle: 'Программа', id: a.id })),
  ];
  // Избранное буфера: по названию и тексту.
  const clip = ctx.module && ctx.module('clipboard');
  if (clip) {
    for (const f of clip.api.favorites().filter((x) => x.type !== 'image')) {
      pool.push({ key: 'clip:' + f.id, kind: 'clip', title: f.title || f.text.slice(0, 80), subtitle: 'Избранное буфера · Enter — вставить', id: f.id, keywords: f.text.slice(0, 300) });
    }
  }
  if (!q) {
    // Пустой запрос: самое используемое.
    const top = Object.entries(usage).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
    return pool.filter((p) => top.includes(p.key)).sort((a, b) => top.indexOf(a.key) - top.indexOf(b.key));
  }
  out.push(...rank(q, pool, usage, 12));

  // Файлы: Everything или свой индекс (только при запросе от 2 символов).
  if (q.length >= 2) {
    let found = await everything(q);
    let source = 'Everything';
    if (!found) {
      source = '';
      const scored = [];
      for (const f of files) {
        const p = f[0], dir = f[1], base = f[2] || path.basename(p);
        const s = best(q, base);
        if (s >= 60) scored.push([p, dir, s]);
        if (scored.length > 2000) break;
      }
      found = scored.sort((a, b) => b[2] - a[2]).slice(0, 15);
    }
    for (const [p, dir, s] of found) {
      const key = 'file:' + p.toLowerCase();
      out.push({ key, kind: dir ? 'folder' : 'file', title: path.basename(p), subtitle: path.dirname(p) + (source ? ` · ${source}` : ''), path: p, score: (s || 55) - 5 + Math.min(25, (usage[key] || 0) * 5) });
    }
  }
  out.sort((a, b) => b.score - a.score);
  const url = (cfg().searchUrl || 'https://yandex.ru/search/?text=') + encodeURIComponent(q);
  out.push({ key: 'web', kind: 'web', title: `Найти в интернете: ${q}`, subtitle: url.replace(/^https?:\/\//, '').split('/')[0], url, score: -1 });
  return out.slice(0, 40);
}

function hide() {
  if (win && win.isVisible()) win.hide();
}

async function show() {
  try {
    const fg = await ctx.winhelper.foreground();
    prevHwnd = fg && fg.hwnd;
  } catch { prevHwnd = null; }
  if (!win) createWindow();
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [w] = win.getSize();
  win.setPosition(Math.round(area.x + (area.width - w) / 2), Math.round(area.y + area.height * 0.18));
  win.webContents.send('popup:data', { open: true });
  win.show();
  win.focus();
  if (!indexedAt || Date.now() - indexedAt > REINDEX_MS) reindex();
}

function createWindow() {
  win = new BrowserWindow({
    width: 680, height: 470, show: false, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true,
    backgroundColor: '#1b1e25', webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadURL('app://local/renderer/launcher.html');
  win.on('blur', () => hide());
  win.on('closed', () => { win = null; });
}

function registerHotkey() {
  const next = cfg().hotkey;
  if (next === hotkey) return;
  try {
    if (next && !globalShortcut.register(next, () => (win && win.isVisible() ? hide() : show()))) throw new Error('занята');
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = next;
  } catch (e) {
    ctx.emit('app', 'error', `Не удалось назначить ${next} для лаунчера: ${e.message}`);
  }
}

function used(key) {
  usage[key] = (usage[key] || 0) + 1;
  ctx.store.writeJSON(usageFile(), usage);
}

const api = {
  search,
  hide,
  show,
  // Выбор результата. mode: 'open' | 'reveal' (показать в папке) | 'copy' (скопировать путь/текст).
  async run(item, mode = 'open') {
    hide();
    if (item.key) used(item.key);
    switch (item.kind) {
      case 'calc': await clipboard.writeText(item.value); return true;
      case 'app': execFile('explorer.exe', [`shell:AppsFolder\\${item.id}`]); return true;
      case 'file':
      case 'folder':
        if (mode === 'copy') { await clipboard.writeText(item.path); return true; }
        if (mode === 'reveal') { shell.showItemInFolder(item.path); return true; }
        return !(await shell.openPath(item.path));
      case 'section': ctx.showMain(item.id); return true;
      case 'action': await runAction(item.id); return true;
      case 'web': await shell.openExternal(item.url); return true;
      case 'clip': {
        const clip = ctx.module('clipboard');
        await clip.api.copy(item.id);
        if (mode !== 'copy' && prevHwnd) {
          await ctx.winhelper.focus(prevHwnd).catch(() => {});
          await new Promise((r) => setTimeout(r, 120));
          await ctx.winhelper.paste().catch(() => {});
        }
        return true;
      }
      default: return false;
    }
  },
  // Предпросмотр файла: миниатюра Windows (картинки, видео, PDF) или начало текстового файла.
  async preview(p) {
    let st;
    try { st = fs.statSync(p); } catch { return { error: 'Файл не найден' }; }
    const out = { path: p, size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() };
    if (out.dir) {
      try { out.list = fs.readdirSync(p).slice(0, 40); } catch { out.list = []; }
      return out;
    }
    if (TEXT_EXT.test(p) && st.size < 20 * 1024 * 1024) {
      const fd = fs.openSync(p, 'r');
      const buf = Buffer.alloc(Math.min(st.size, 6000));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      out.text = buf.toString('utf8');
      return out;
    }
    try {
      const img = await nativeImage.createThumbnailFromPath(p, { width: 520, height: 340 });
      if (!img.isEmpty()) out.image = img.toDataURL();
    } catch { /* у файла нет миниатюры */ }
    return out;
  },
  overview() {
    return { hotkey: cfg().hotkey, apps: apps.length, files: files.length, indexedAt, indexing, roots: userRoots(), everything: !!es, searchUrl: cfg().searchUrl };
  },
  reindex() {
    reindex();
    loadApps();
    es = findEs();
    return true;
  },
  // Установка Everything и его консольного поиска через winget (по кнопке и с подтверждением).
  async installEverything() {
    const r = await dialog.showMessageBox(ctx.mainWindow(), {
      type: 'question', buttons: ['Установить', 'Отмена'], defaultId: 0, cancelId: 1,
      message: 'Установить Everything через winget?',
      detail: 'Будут установлены voidtools.Everything (поиск файлов по всем дискам, бесплатно) и voidtools.Everything.Cli (es.exe — через него лаунчер спрашивает Everything). Windows может запросить права администратора.',
    });
    if (r.response !== 0) return false;
    for (const id of ['voidtools.Everything', 'voidtools.Everything.Cli']) {
      await new Promise((resolve) => execFile('winget', ['install', '--id', id, '-e', '--silent', '--accept-source-agreements', '--accept-package-agreements'],
        { windowsHide: true, timeout: 10 * 60000 }, () => resolve()));
    }
    es = findEs();
    return !!es;
  },
};

module.exports = {
  id: 'launcher',
  api,
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('launcher');
    usage = ctx.store.readJSON(usageFile(), {});
    es = findEs();
    registerHotkey();
    setTimeout(() => { loadApps(); reindex(); }, 15000); // не мешаем запуску приложения
    reindexTimer = setInterval(() => { if (Date.now() - indexedAt > REINDEX_MS) reindex(); }, REINDEX_MS);
  },
  async stop() {
    clearInterval(reindexTimer);
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = null;
    if (win) win.destroy();
    win = null;
  },
  onSettings(now, prev) {
    if (now.launcher.hotkey !== prev.launcher.hotkey) registerHotkey();
  },
};
