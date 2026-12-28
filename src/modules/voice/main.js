// Голосовой ввод: горячая клавиша → диктовка → текст печатается в активное окно.
// Распознавание полностью офлайн (Vosk/WASM в скрытом окне), звук никуда не отправляется.
const { BrowserWindow, globalShortcut, ipcMain, screen } = require('electron');
const path = require('path');

let ctx = null;
let win = null;
let state = { listening: false, loading: false, lang: 'ru', error: null, partial: '' };
let keys = [];
let hideTimer = null;
let typing = Promise.resolve();

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const w = 420;
  const h = 92;
  win = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(area.x + (area.width - w) / 2),
    y: area.y + area.height - h - 24,
    show: false,
    frame: false,
    resizable: false,
    focusable: false, // индикатор не отнимает фокус у окна, куда печатаем
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    webPreferences: {
      preload: path.join(__dirname, '..', '..', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.loadURL('app://local/renderer/voice.html');
  win.on('closed', () => { win = null; });
}

function setState(patch) {
  state = { ...state, ...patch };
  ctx.emit('voice', 'state', state);
  clearTimeout(hideTimer);
  if (!win) return;
  if (state.listening || state.loading) {
    win.showInactive();
  } else {
    hideTimer = setTimeout(() => win && win.hide(), state.error ? 4000 : 800);
  }
}

function send(cmd) {
  if (!win) createWindow();
  const go = () => win.webContents.send('voice:cmd', cmd);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
  else go();
}

function onResult(_e, text) {
  const t = String(text || '').trim();
  if (!t) return;
  const out = t + (ctx.settings.get().voice.addSpace ? ' ' : '');
  // Печатаем по очереди, чтобы фразы не перемешались.
  typing = typing.then(() => ctx.winhelper.typeText(out)).catch(() => {});
  ctx.emit('voice', 'text', t);
}

function onState(_e, s) {
  setState(s || {});
}

function registerKeys() {
  for (const k of keys) globalShortcut.unregister(k);
  keys = [];
  const cfg = ctx.settings.get().voice;
  const bind = (acc, fn) => {
    try {
      if (globalShortcut.register(acc, fn)) keys.push(acc);
      else throw new Error('занята');
    } catch (e) {
      ctx.emit('app', 'error', `Не удалось назначить горячую клавишу ${acc}: ${e.message}`);
    }
  };
  bind(cfg.hotkey, () => api.toggle());
  if (cfg.langHotkey) bind(cfg.langHotkey, () => api.setLang(ctx.settings.get().voice.lang === 'ru' ? 'en' : 'ru'));
}

const api = {
  toggle() {
    if (state.listening || state.loading) send({ cmd: 'stop' });
    else send({ cmd: 'start', lang: ctx.settings.get().voice.lang });
    return true;
  },
  status() {
    return state;
  },
  preload(lang) {
    send({ cmd: 'preload', lang: lang || ctx.settings.get().voice.lang });
    return true;
  },
  setLang(lang) {
    if (!['ru', 'en'].includes(lang)) throw new Error('Поддерживаются ru и en');
    const cfg = ctx.settings.get().voice;
    ctx.settings.update({ voice: { ...cfg, lang } });
    setState({ lang });
    if (state.listening) send({ cmd: 'start', lang }); // перезапуск на новом языке
    return lang;
  },
};

module.exports = {
  id: 'voice',
  api,
  async start(c) {
    ctx = c;
    state.lang = ctx.settings.get().voice.lang;
    ipcMain.on('voice:result', onResult);
    ipcMain.on('voice:state', onState);
    createWindow();
    registerKeys();
  },
  async stop() {
    for (const k of keys) globalShortcut.unregister(k);
    keys = [];
    ipcMain.removeListener('voice:result', onResult);
    ipcMain.removeListener('voice:state', onState);
    if (win) win.destroy();
    state = { ...state, listening: false, loading: false };
  },
  onSettings(now, prev) {
    if (now.voice.hotkey !== prev.voice.hotkey || now.voice.langHotkey !== prev.voice.langHotkey) registerKeys();
  },
};
