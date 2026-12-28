// Умный буфер обмена: история, поиск, закрепление, автоочистка, всплывающее окно по горячей клавише.
const { clipboard, nativeImage, globalShortcut, BrowserWindow, screen, Notification } = require('electron');
const fs = require('fs');
const path = require('path');
const history = require('./history');

const POLL_MS = 600;
const MAX_TEXT = 100000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

let ctx = null;
let items = [];
let timer = null;
let lastSeq = null;
let busy = false;
let writer = null;
let popup = null;
let prevHwnd = null;
let hotkey = null;
let reported = false; // ошибку захвата показываем один раз за сеанс
let favKeys = []; // зарегистрированные Ctrl+Alt+1…9

const file = () => ctx.store.dataPath('clipboard', 'items.json');
const imgDir = () => ctx.store.ensureDir('clipboard', 'images');

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function removeFiles(list) {
  for (const it of list) {
    if (it.img) fs.rm(path.join(imgDir(), it.img), { force: true }, () => {});
  }
}

function applyCleanup() {
  const cfg = ctx.settings.get().clipboard;
  const res = history.cleanup(items, cfg);
  items = res.items;
  removeFiles(res.removed);
}

function changed() {
  writer.schedule();
  ctx.emit('clipboard', 'changed');
  if (popup && popup.isVisible()) popup.webContents.send('popup:data', { refresh: true });
}

// В Electron 45 буфер обмена асинхронный (readText → Promise), а readImage/availableFormats убраны.
// Текст читаем новым API, картинки — через помощник Windows (.NET Clipboard).
async function capture() {
  const cfg = ctx.settings.get().clipboard;
  const info = await ctx.winhelper.clipInfo();
  // Пометку «секрет» от менеджеров паролей уважаем только если пользователь это включил.
  if (info.excluded && cfg.respectPrivate) return;
  const owner = info.ownerPath ? path.basename(info.ownerPath).toLowerCase() : '';
  if (owner && (cfg.ignoreApps || []).includes(owner)) return;

  const text = String((await clipboard.readText()) || '');
  let item = null;

  if (text && !history.isJunk(text, cfg.minLength)) {
    const t = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
    item = { type: history.classifyText(t), text: t, hash: history.hashOf('t:' + t) };
  } else if (!text.trim() && cfg.saveImages) {
    const b64 = await ctx.winhelper.clipImage();
    if (!b64) return;
    const png = Buffer.from(b64, 'base64');
    if (png.length > MAX_IMAGE_BYTES) return;
    const img = nativeImage.createFromBuffer(png);
    const size = img.isEmpty() ? { width: 0, height: 0 } : img.getSize();
    item = { type: 'image', text: `Изображение ${size.width}×${size.height}`, hash: history.hashOf(png), w: size.width, h: size.height, png };
  }
  if (!item) return;

  const id = newId();
  const { added, item: stored } = history.addItem(items, {
    id, ts: Date.now(), pinned: false, app: owner.replace(/\.exe$/, ''), ...item, png: undefined,
  });
  if (added && item.png) {
    stored.img = `${id}.png`;
    fs.writeFileSync(path.join(imgDir(), stored.img), item.png);
  }
  applyCleanup();
  changed();
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const seq = await ctx.winhelper.clipSeq();
    if (lastSeq === null) lastSeq = seq; // не захватываем то, что было в буфере до запуска
    if (seq !== lastSeq) {
      lastSeq = seq;
      await capture();
    }
  } catch (e) {
    // Помощник мог перезапускаться — пропускаем такт. Но молча не глотаем: из-за этого история
    // буфера однажды перестала сохраняться без единой ошибки. Сообщаем один раз за сеанс.
    if (!reported) {
      reported = true;
      console.error('clipboard capture:', e);
      ctx.emit('app', 'error', 'Буфер обмена: не удалось сохранить запись — ' + (e.message || e));
    }
  } finally {
    busy = false;
  }
}

function createPopup() {
  popup = new BrowserWindow({
    width: 440,
    height: 540,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: false,
    backgroundColor: '#1b1e25',
    webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
  });
  popup.loadURL('app://local/renderer/clip-popup.html');
  popup.on('blur', () => popup && popup.hide());
  popup.on('closed', () => { popup = null; });
}

async function showPopup() {
  try {
    const fg = await ctx.winhelper.foreground();
    prevHwnd = fg && fg.hwnd;
  } catch {
    prevHwnd = null;
  }
  if (!popup) createPopup();
  const pt = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(pt).workArea;
  const [w, h] = popup.getSize();
  const x = Math.min(Math.max(area.x, pt.x - 40), area.x + area.width - w);
  const y = Math.min(Math.max(area.y, pt.y - 20), area.y + area.height - h);
  popup.setPosition(Math.round(x), Math.round(y));
  popup.webContents.send('popup:data', { refresh: true, focus: true });
  popup.show();
  popup.focus();
}

function registerHotkey() {
  const next = ctx.settings.get().clipboard.hotkey;
  if (next === hotkey) return;
  // Сначала новая, потом снимаем старую: при неудаче прежняя клавиша продолжает работать.
  try {
    if (!globalShortcut.register(next, showPopup)) throw new Error('занята');
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = next;
  } catch (e) {
    ctx.emit('app', 'error', `Не удалось назначить горячую клавишу ${next}: ${e.message}`);
  }
}

// Ctrl+Alt+N — вставить N-ю запись избранного прямо в окно, где сейчас курсор.
async function pasteFavorite(n) {
  const it = history.favorites(items)[n - 1];
  if (!it) {
    if (Notification.isSupported()) new Notification({ title: 'DeskPilot', body: `В избранном нет записи №${n}`, silent: true }).show();
    return;
  }
  try {
    await writeToClipboard(it);
    await new Promise((r) => setTimeout(r, 60));
    await ctx.winhelper.pasteClean();
  } catch (e) {
    ctx.emit('app', 'error', 'Не удалось вставить из избранного: ' + (e.message || e));
  }
}

function registerFavKeys() {
  for (const k of favKeys) globalShortcut.unregister(k);
  favKeys = [];
  if (!ctx.settings.get().clipboard.favHotkeys) return;
  const busy = [];
  for (let n = 1; n <= 9; n++) {
    const key = `Ctrl+Alt+${n}`;
    try {
      if (globalShortcut.register(key, () => pasteFavorite(n))) favKeys.push(key);
      else busy.push(key);
    } catch {
      busy.push(key);
    }
  }
  if (busy.length) ctx.emit('app', 'error', `Избранное: сочетания заняты другой программой — ${busy.join(', ')}`);
}

async function writeToClipboard(it) {
  if (it.type === 'image') {
    await ctx.winhelper.setClipImage(path.join(imgDir(), it.img));
    // Свою же запись картинки не захватываем заново: после перекодирования она считалась бы
    // новой, и каждая вставка из истории плодила копию (файл до 15 МБ).
    try { lastSeq = await ctx.winhelper.clipSeq(); } catch { /* захватится как обычно */ }
  } else await clipboard.writeText(it.text);
}

function find(id) {
  const it = items.find((i) => i.id === id);
  if (!it) throw new Error('Запись не найдена');
  return it;
}

const api = {
  list({ query = '', limit = 300 } = {}) {
    return history.search(items, query).slice(0, limit);
  },
  pin(id, pinned) {
    history.setPinned(items, find(id), pinned);
    history.renumber(items);
    changed();
    return true;
  },
  favorites() {
    return history.favorites(items);
  },
  // Свой фрагмент без копирования: шаблон ответа, адрес, реквизиты.
  addSnippet({ title = '', text = '' } = {}) {
    const t = String(text);
    if (!t.trim()) throw new Error('Текст пустой');
    if (t.length > MAX_TEXT) throw new Error('Слишком длинный текст');
    const hash = history.hashOf('t:' + t);
    let it = items.find((i) => i.hash === hash);
    if (!it) {
      it = { id: newId(), ts: Date.now(), pinned: false, app: '', type: history.classifyText(t), text: t, hash };
      items.unshift(it);
    }
    history.setPinned(items, it, true);
    if (title.trim()) it.title = title.trim().slice(0, 80);
    history.renumber(items);
    changed();
    return it;
  },
  rename(id, title) {
    const it = find(id);
    const t = String(title || '').trim().slice(0, 80);
    if (t) it.title = t;
    else delete it.title;
    changed();
    return true;
  },
  edit(id, text) {
    const it = find(id);
    if (it.type === 'image') throw new Error('Картинку нельзя править как текст');
    const { conflict } = history.editText(items, it, text);
    if (conflict) throw new Error('Такой текст уже есть в истории');
    changed();
    return true;
  },
  move(id, dir) {
    const ok = history.move(items, id, dir);
    if (ok) changed();
    return ok;
  },
  remove(id) {
    const it = find(id);
    items = items.filter((i) => i !== it);
    removeFiles([it]);
    changed();
    return true;
  },
  clear({ keepPinned = true } = {}) {
    const removed = items.filter((i) => !(keepPinned && i.pinned));
    items = items.filter((i) => keepPinned && i.pinned);
    removeFiles(removed);
    changed();
    return removed.length;
  },
  async copy(id) {
    await writeToClipboard(find(id));
    return true;
  },
  async pasteItem(id) {
    await writeToClipboard(find(id));
    if (popup) popup.hide();
    if (prevHwnd) {
      await ctx.winhelper.focus(prevHwnd).catch(() => {});
      await new Promise((r) => setTimeout(r, 120));
      await ctx.winhelper.paste().catch(() => {});
    }
    return true;
  },
  showPopup,
  hidePopup() {
    if (popup) popup.hide();
  },
};

module.exports = {
  id: 'clipboard',
  api,
  async start(c) {
    ctx = c;
    items = ctx.store.readJSON(file(), { items: [] }).items;
    writer = ctx.store.debouncedWriter(file(), () => ({ items }), 800);
    applyCleanup();
    lastSeq = null;
    timer = setInterval(tick, POLL_MS);
    registerHotkey();
    registerFavKeys();
  },
  async stop() {
    clearInterval(timer);
    for (const k of favKeys) globalShortcut.unregister(k);
    favKeys = [];
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = null;
    if (popup) popup.destroy();
    writer.flush();
  },
  onSettings(now, prev) {
    if (now.clipboard.hotkey !== prev.clipboard.hotkey) registerHotkey();
    if (now.clipboard.favHotkeys !== prev.clipboard.favHotkeys) registerFavKeys();
    if (now.clipboard.maxItems !== prev.clipboard.maxItems || now.clipboard.keepDays !== prev.clipboard.keepDays) {
      applyCleanup();
      changed();
    }
  },
};
