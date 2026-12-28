// Текст с экрана: горячая клавиша → снимок экрана → выделение области мышью → распознавание
// (Windows.Media.Ocr, офлайн) → текст в буфер обмена. Изображение никуда не отправляется.
const { BrowserWindow, desktopCapturer, screen, clipboard, globalShortcut, Notification, app } = require('electron');
const fs = require('fs');
const path = require('path');
const { cropRect } = require('./logic');

const HISTORY_MAX = 20;
const UPSCALE_BELOW = 1200; // мелкую область увеличиваем вдвое — Windows OCR лучше читает мелкий шрифт

let ctx = null;
let hotkey = null;
let trHotkey = null;
let mode = 'text'; // text | translate — что сделать с распознанным
let overlay = null;
let frame = null; // { image: NativeImage, dataUrl }
let busy = false;
let history = []; // { ts, text, lang, ms }
let langs = null;
let hiddenMain = false;

const cfg = () => ctx.settings.get().screentext;
const histFile = () => ctx.store.dataPath('screentext', 'history.json');

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body: String(body).slice(0, 200), silent: true }).show();
}

// Язык распознавания: из настроек, иначе русский (он читает и латиницу), иначе первый доступный.
async function pickLang() {
  if (!langs) langs = await ctx.winhelper.ocrLangs().catch(() => []);
  const want = cfg().lang;
  const has = (l) => langs.find((x) => x.toLowerCase().startsWith(l));
  if (want && want !== 'auto' && has(want)) return has(want);
  return has('ru') || has('en') || langs[0] || 'en-US';
}

function closeOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.destroy();
  overlay = null;
  frame = null;
  if (hiddenMain) {
    hiddenMain = false;
    const w = ctx.mainWindow();
    if (w && !w.isDestroyed()) w.show();
  }
}

async function capture(m = 'text') {
  if (busy || overlay) return;
  busy = true;
  mode = m;
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error('Не удалось сделать снимок экрана');
    frame = { image: src.thumbnail, dataUrl: src.thumbnail.toDataURL() };
    overlay = new BrowserWindow({
      x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height,
      frame: false, transparent: false, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true,
      fullscreenable: false, show: false, backgroundColor: '#000000', enableLargerThanScreen: true,
      webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setBounds(display.bounds);
    overlay.loadURL('app://local/renderer/ocr-overlay.html');
    overlay.once('ready-to-show', () => { if (overlay) { overlay.show(); overlay.focus(); } });
    overlay.on('closed', () => { overlay = null; });
  } catch (e) {
    closeOverlay();
    notify('Текст с экрана', e.message || String(e));
  } finally {
    busy = false;
  }
}

async function recognize(sel) {
  const f = frame;
  closeOverlay();
  if (!f) throw new Error('Снимок экрана устарел — нажмите клавишу ещё раз');
  const rect = cropRect(sel, f.image.getSize());
  if (rect.width < 4 || rect.height < 4) return null;
  let img = f.image.crop(rect);
  if (rect.width < UPSCALE_BELOW && rect.height < UPSCALE_BELOW) img = img.resize({ width: rect.width * 2, height: rect.height * 2, quality: 'best' });
  const tmp = path.join(app.getPath('temp'), `deskpilot-ocr-${Date.now()}.png`);
  fs.writeFileSync(tmp, img.toPNG());
  const t0 = Date.now();
  try {
    const lang = await pickLang();
    const r = await ctx.winhelper.ocr(tmp, lang);
    const text = String(r.text || '').trim();
    const item = { ts: Date.now(), text, lang, ms: Date.now() - t0 };
    if (text && mode === 'translate') {
      // Перевод — нейросетью, выбранной в Jarvis (или локальной/OmniRoute, если выбраны там).
      try {
        item.translation = await translate(text);
      } catch (e) {
        item.error = e.message || String(e);
      }
      item.ms = Date.now() - t0;
    }
    if (text) {
      const out = item.translation || text;
      if (cfg().copy !== false) await clipboard.writeText(out);
      history.unshift(item);
      history = history.slice(0, HISTORY_MAX);
      ctx.store.writeJSON(histFile(), { history });
      if (mode === 'translate') notify(item.translation ? '🌐 Перевод скопирован' : 'Перевод не удался', item.translation || item.error);
      else notify(cfg().copy !== false ? '📋 Текст скопирован' : 'Текст распознан', text);
    } else {
      notify('Текст с экрана', 'В выделенной области текст не найден');
    }
    ctx.emit('screentext', 'result', item);
    return item;
  } catch (e) {
    notify('Текст с экрана', 'Не удалось распознать: ' + (e.message || e));
    throw e;
  } finally {
    fs.rm(tmp, { force: true }, () => {});
  }
}

async function translate(text) {
  const jarvis = ctx.module('jarvis');
  if (!jarvis || !jarvis.api.translate) throw new Error('Для перевода включите модуль Jarvis и выберите в нём нейросеть');
  return jarvis.api.translate(text, cfg().translateTo || 'ru');
}

function registerTranslateHotkey() {
  const next = cfg().translateHotkey;
  if (next === trHotkey) return;
  try {
    if (next && !globalShortcut.register(next, () => capture('translate'))) throw new Error('занята');
    if (trHotkey) globalShortcut.unregister(trHotkey);
    trHotkey = next;
  } catch (e) {
    ctx.emit('app', 'error', `Не удалось назначить ${next} для перевода с экрана: ${e.message}`);
  }
}

function registerHotkey() {
  const next = cfg().hotkey;
  if (next === hotkey) return;
  try {
    if (next && !globalShortcut.register(next, capture)) throw new Error('занята');
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = next;
  } catch (e) {
    ctx.emit('app', 'error', `Не удалось назначить ${next} для «Текста с экрана»: ${e.message}`);
  }
}

const api = {
  async overview() {
    if (!langs) langs = await ctx.winhelper.ocrLangs().catch(() => []);
    return { hotkey: cfg().hotkey, translateHotkey: cfg().translateHotkey, translateTo: cfg().translateTo || 'ru', lang: cfg().lang, copy: cfg().copy !== false, langs, history };
  },
  // Кнопка в разделе: прячем окно DeskPilot, чтобы оно не попало в снимок.
  async start(m = 'text') {
    const w = ctx.mainWindow();
    if (w && w.isVisible()) {
      hiddenMain = true;
      w.hide();
      await new Promise((r) => setTimeout(r, 300));
    }
    await capture(m === 'translate' ? 'translate' : 'text');
    return true;
  },
  frame: () => (frame ? frame.dataUrl : ''),
  select: (sel) => recognize(sel),
  cancel() {
    closeOverlay();
    return true;
  },
  copy(i) {
    const it = history[i];
    if (it) clipboard.writeText(it.translation || it.text);
    return !!it;
  },
  clear() {
    history = [];
    ctx.store.writeJSON(histFile(), { history });
    return true;
  },
};

module.exports = {
  id: 'screentext',
  api,
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('screentext');
    history = ctx.store.readJSON(histFile(), { history: [] }).history || [];
    registerHotkey();
    registerTranslateHotkey();
  },
  async stop() {
    if (hotkey) globalShortcut.unregister(hotkey);
    if (trHotkey) globalShortcut.unregister(trHotkey);
    hotkey = null;
    trHotkey = null;
    closeOverlay();
  },
  onSettings(now, prev) {
    if (now.screentext.hotkey !== prev.screentext.hotkey) registerHotkey();
    if (now.screentext.translateHotkey !== prev.screentext.translateHotkey) registerTranslateHotkey();
  },
};
