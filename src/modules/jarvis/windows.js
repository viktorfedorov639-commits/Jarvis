// Окна Jarvis: скрытое «ухо» (микрофон, слово-активатор, запись, проигрывание голоса)
// и прозрачный оверлей поверх всего экрана (белая рамка по краям + текст справа сверху).
const { BrowserWindow, screen } = require('electron');
const path = require('path');

const PRELOAD = path.join(__dirname, '..', '..', 'main', 'preload.js');
let ear = null;
let overlay = null;
let hideTimer = null;

const prefs = {
  preload: PRELOAD,
  contextIsolation: true,
  sandbox: true,
  backgroundThrottling: false,
  autoplayPolicy: 'no-user-gesture-required',
};

function createEar() {
  if (ear && !ear.isDestroyed()) return ear;
  ear = new BrowserWindow({ show: false, width: 300, height: 200, skipTaskbar: true, webPreferences: prefs });
  ear.loadURL('app://local/renderer/jarvis-ear.html');
  ear.on('closed', () => { ear = null; });
  return ear;
}

function createOverlay() {
  const b = screen.getPrimaryDisplay().bounds;
  overlay = new BrowserWindow({
    ...b,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: prefs,
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true);
  // Рамка и карточка Jarvis не попадают в снимки экрана — агенту видно то, что под ними.
  overlay.setContentProtection(true);
  overlay.setVisibleOnAllWorkspaces(true);
  overlay.loadURL('app://local/renderer/jarvis-overlay.html');
  overlay.on('closed', () => { overlay = null; });
  return overlay;
}

function sendTo(win, channel, data) {
  if (!win || win.isDestroyed()) return;
  const go = () => win.webContents.send(channel, data);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
  else go();
}

// После выключения модуля опоздавшие ответы не должны заново создавать скрытые окна.
let disabled = false;
function toEar(cmd) {
  if (disabled) return;
  // Не поднимаем скрытый renderer ради команд, которым нечего делать без «уха»
  // (например, stopPlay при текстовом вопросе, когда звука ещё не было).
  if (!ear || ear.isDestroyed()) {
    const need = cmd && (cmd.cmd === 'play' || cmd.cmd === 'capture');
    if (!need) return;
    createEar();
  }
  sendTo(ear, 'jarvis:cmd', cmd);
}

// Оверлей переезжает на монитор, где сейчас курсор.
function placeOverlay() {
  if (!overlay) createOverlay();
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const cur = overlay.getBounds();
  const b = d.bounds;
  if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) overlay.setBounds(b);
}

function toOverlay(state, enabled) {
  if (disabled) return;
  const active = enabled && state.phase !== 'idle';
  // В простое оверлей не создаём: окно появится при первом реальном показе.
  if (!overlay) {
    if (!active) return;
    createOverlay();
  }
  sendTo(overlay, 'jarvis:overlay', state);
  clearTimeout(hideTimer);
  if (active) {
    if (!overlay.isVisible()) {
      placeOverlay();
      overlay.showInactive();
      overlay.setAlwaysOnTop(true, 'screen-saver');
    }
  } else if (overlay.isVisible()) {
    // Даём дочитать ответ и картинку, потом прячем.
    hideTimer = setTimeout(() => overlay && overlay.hide(), enabled ? (state.image ? 15000 : 7000) : 0);
  }
}

// Окно подробностей слева посередине экрана: развёрнутый ответ, таблица сравнения, картинка.
// Не забирает фокус (игра/программа остаются активными), но прокручивается мышью.
let detail = null;

function showDetail(data) {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(620, Math.round(d.width * 0.4));
  const h = Math.min(Math.round(d.height * 0.72), 760);
  const bounds = { x: d.x + 16, y: d.y + Math.round((d.height - h) / 2), width: w, height: h };
  if (!detail || detail.isDestroyed()) {
    detail = new BrowserWindow({
      ...bounds, show: false, frame: false, transparent: true, resizable: false, focusable: false,
      skipTaskbar: true, alwaysOnTop: true, hasShadow: false, webPreferences: prefs,
    });
    detail.setAlwaysOnTop(true, 'screen-saver');
    detail.loadURL('app://local/renderer/jarvis-detail.html');
    detail.on('closed', () => { detail = null; });
  } else detail.setBounds(bounds);
  sendTo(detail, 'jarvis:detail', data);
  detail.showInactive();
}

function hideDetail() {
  if (detail && !detail.isDestroyed()) detail.hide();
}

const detailVisible = () => !!(detail && !detail.isDestroyed() && detail.isVisible());

function destroy() {
  disabled = true;
  if (detail && !detail.isDestroyed()) detail.destroy();
  detail = null;
  clearTimeout(hideTimer);
  if (ear) ear.destroy();
  if (overlay) overlay.destroy();
  ear = null;
  overlay = null;
}

const enable = () => { disabled = false; };
module.exports = { enable, createEar, createOverlay, toEar, toOverlay, destroy, showDetail, hideDetail, detailVisible };
