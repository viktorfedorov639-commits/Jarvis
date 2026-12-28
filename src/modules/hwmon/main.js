// Игровой ПК: загрузка и температура видеокарты, процессор, ОЗУ, диски, FPS и разбор игровых сессий.
// Показатели собираются только когда открыт раздел, показано окно или запущена игра.
const path = require('path');
const { BrowserWindow, screen, globalShortcut, Notification } = require('electron');
const logic = require('./logic');
const collector = require('./collector');
const fps = require('./fps');
const sessions = require('./sessions');
const netstat = require('./netstat');
const probe = require('../network/probe');
const gamewatch = require('../../main/gamewatch');

const STEP_MS = 1500; // во время игры; вне игры таймера нет
const KEEP = 240; // 6 минут истории для графиков

let ctx = null;
let timer = null;
let samples = [];
let alerts = {};
let overlay = null;
let netWin = null;
let netTimer = null;
let netBusy = false;
let netPrev = null;
let netInfo = { down: 0, up: 0, ping: null };
let hotkey = null;
let unsub = null;
let viewers = 0;
let capture = null;
let meter = new fps.FpsMeter();
let fpsError = '';
let diskList = [];
let lastSession = null;
let sampling = false;

const cfg = () => ctx.settings.get().hwmon;
const emit = (type, data) => ctx.emit('hwmon', type, data);

function gpuName() {
  const last = [...samples].reverse().find((s) => s.gpu)?.gpu;
  return last?.name || '';
}

// Окно поверх игры: FPS, видеокарта, процессор, ОЗУ. Отдельное окно сети — скорость и пинг.
function sendOverlay(s) {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send('hwmon:overlay', { ...s, fps: meter.snapshot(), game: gamewatch.current(), fpsError });
}

function sendNet() {
  if (!netWin || netWin.isDestroyed()) return;
  netWin.webContents.send('hwmon:net', netInfo);
}

async function netSample() {
  if (netBusy) return;
  netBusy = true;
  try {
    const [list, ms] = await Promise.all([
      probe.netstat().catch(() => []),
      netstat.ping().catch(() => null),
    ]);
    const now = netstat.pickAdapter(list);
    const at = Date.now();
    if (now && netPrev) netInfo = { ...netstat.rate(now, netPrev.adapter, at - netPrev.at), ping: ms };
    else netInfo = { ...netInfo, ping: ms };
    netPrev = { at, adapter: now };
    sendNet();
  } finally {
    netBusy = false;
  }
}

// Счётчики сети опрашиваем только пока видно окно сети — в остальное время таймера нет.
function syncNet() {
  const need = !!netWin;
  if (need && !netTimer) {
    probe.restart();
    netTimer = setInterval(() => netSample().catch(() => {}), 2000);
    netSample().catch(() => {});
  }
  if (!need && netTimer) {
    clearInterval(netTimer);
    netTimer = null;
    netPrev = null;
  }
}

async function sample() {
  if (sampling) return samples[samples.length - 1] || null; // nvidia-smi/PowerShell не успели — не плодим процессы
  sampling = true;
  try {
    const s = await collector.sample();
    samples.push(s);
    if (samples.length > KEEP) samples.shift();
    if (sessions._current()) sessions.addSample(s);

    const c = cfg();
    for (const [key, value, limit, text] of [
      ['gpuTemp', s.gpu?.temp, c.gpuTempLimit, (v) => `Видеокарта нагрелась до ${v}°C`],
      ['ram', Math.round((s.ramUsed / s.ramTotal) * 100), c.ramLimit, (v) => `Оперативная память занята на ${v}%`],
    ]) {
      const r = logic.alertStep(alerts, key, value, limit);
      alerts = r.state;
      if (r.alert && Notification.isSupported()) new Notification({ title: '🌡 Игровой ПК', body: text(value), silent: false }).show();
    }
    sendOverlay(s);
    if (viewers) emit('sample', { ...s, fps: meter.snapshot(), game: gamewatch.current() });
    return s;
  } finally {
    sampling = false;
  }
}

// Опрос идёт только при необходимости: раздел открыт, окно показано или игра запущена.
function sync() {
  const need = viewers > 0 || overlaysVisible() || cfg().always || !!gamewatch.current();
  if (need && !timer) {
    timer = setInterval(() => sample().catch(() => {}), STEP_MS);
    setTimeout(() => sample().catch(() => {}), 250); // первый замер сразу
    collector.diskInfo().then((d) => { diskList = d; }).catch(() => {});
  }
  if (!need && timer) { clearInterval(timer); timer = null; }
}

function startFps(pid) {
  stopCapture();
  fpsError = '';
  meter = new fps.FpsMeter();
  if (!cfg().fps || !pid) return;
  capture = fps.startCapture(pid, (ms) => meter.add(ms), (err) => {
    fpsError = err;
    emit('fps', { error: err });
  });
}

function stopCapture() {
  if (capture) { try { capture.stop(); } catch { /* уже завершён */ } }
  capture = null;
}

function onGame(type, game) {
  if (type === 'start') {
    lastSession = null;
    if (cfg().sessions) sessions.begin(game);
    startFps(game.pid);
    // Окна поверх игры открываются только вручную (Ctrl+Alt+H / кнопка).
  } else if (type === 'stop') {
    const snap = meter.snapshot();
    if (snap && sessions._current()) sessions.setFps(snap);
    stopCapture();
    // Сессию закрываем всегда, если она начата: иначе после выключения записи
    // в настройках она осталась бы висеть и следующая игра её не начала бы.
    if (sessions._current()) {
      const done = sessions.finish(game?.until || Date.now());
      if (done) {
        lastSession = done;
        emit('session', sessions.payload(done));
        if (cfg().sessions && Notification.isSupported()) {
          const r = done.report.summary;
          new Notification({ title: `🎮 ${done.game.name}: сессия записана`, body: r.fpsAvg != null ? `Средний FPS ${r.fpsAvg}, просадок ${r.dips}` : `Просадок ${r.dips}` }).show();
        }
      }
    }
  }
  sync();
}

function cornerPos(corner, w, h) {
  const area = screen.getPrimaryDisplay().workArea;
  const x = corner.endsWith('right') ? area.x + area.width - w - 12 : area.x + 12;
  const y = corner.startsWith('bottom') ? area.y + area.height - h - 12 : area.y + 12;
  return { x, y, width: w, height: h };
}

const HW_W = 250;
const HW_H = 200;
const NET_W = 232;
const NET_H = 112;

function positionHw() {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.setBounds(cornerPos(cfg().corner || 'top-left', HW_W, HW_H));
}

// Окно сети ставим в свой угол; если угол совпал с окном железа — сразу под ним (или над ним снизу экрана).
function positionNet() {
  if (!netWin || netWin.isDestroyed()) return;
  const pos = cfg().netCorner || 'top-right';
  const b = cornerPos(pos, NET_W, NET_H);
  if (overlay && !overlay.isDestroyed() && pos === (cfg().corner || 'top-left')) {
    const hb = overlay.getBounds();
    b.y = pos.startsWith('bottom') ? hb.y - NET_H - 8 : hb.y + hb.height + 8;
  }
  netWin.setBounds(b);
}

function createHwWindow() {
  if (overlay && !overlay.isDestroyed()) return;
  overlay = new BrowserWindow({
    width: HW_W, height: HW_H, show: false, frame: false, transparent: true, resizable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true);
  positionHw();
  overlay.loadURL('app://local/renderer/hw-overlay.html');
  overlay.once('ready-to-show', () => {
    if (overlay) overlay.showInactive();
    const last = samples[samples.length - 1];
    if (last) sendOverlay(last);
  });
  overlay.on('closed', () => { overlay = null; sync(); });
}

function createNetWindow() {
  if (netWin && !netWin.isDestroyed()) return;
  if (!cfg().netOverlay) return;
  netWin = new BrowserWindow({
    width: NET_W, height: NET_H, show: false, frame: false, transparent: true, resizable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
  });
  netWin.setAlwaysOnTop(true, 'screen-saver');
  netWin.setIgnoreMouseEvents(true);
  positionNet();
  netWin.loadURL('app://local/renderer/net-overlay.html');
  netWin.once('ready-to-show', () => {
    if (netWin) netWin.showInactive();
    sendNet();
  });
  netWin.on('closed', () => { netWin = null; syncNet(); });
}

function destroyNet() {
  if (netWin && !netWin.isDestroyed()) netWin.destroy();
  netWin = null;
  netInfo = { down: 0, up: 0, ping: null };
  netPrev = null;
  syncNet();
}

function showOverlay() {
  createHwWindow();
  createNetWindow();
  sync();
  syncNet();
}

function hideOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.destroy();
  overlay = null;
  destroyNet();
  sync();
}

const overlaysVisible = () => !!((overlay && !overlay.isDestroyed()) || (netWin && !netWin.isDestroyed()));
const toggleOverlay = () => (overlaysVisible() ? hideOverlay() : showOverlay());

function registerHotkey() {
  const next = cfg().hotkey;
  if (next === hotkey) return;
  try {
    if (next && !globalShortcut.register(next, toggleOverlay)) throw new Error('занята');
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = next;
  } catch (e) {
    ctx.emit('app', 'error', `Не удалось назначить ${next} для игрового монитора: ${e.message}`);
  }
}

function overview() {
  const sessionState = sessions.overview();
  return {
    samples,
    overlay: overlaysVisible(),
    net: netInfo,
    settings: cfg(),
    game: gamewatch.current(),
    disks: diskList,
    fps: meter.snapshot(),
    fpsError,
    capture: !!capture,
    sessions: sessionState.sessions,
    current: sessionState.current,
    lastSession: lastSession ? sessions.payload(lastSession) : null,
  };
}

const api = {
  overview,
  watch(on) { viewers = Math.max(0, viewers + (on ? 1 : -1)); sync(); return true; },
  toggleOverlay() { toggleOverlay(); return !!overlay; },
  refresh: async () => { await sample(); return overview(); },
  session(id) {
    const s = sessions._list().find((x) => x.id === id);
    if (!s) return null;
    return { ...sessions.payload(s), text: sessions.reportText(s) };
  },
  removeSession(id) { const r = sessions.remove(id); emit('session', null); return { ...r, ...overview() }; },
  clearSessions() { const r = sessions.clear(); emit('session', null); return { ...r, ...overview() }; },
  // Игры вне Steam: { name, exe }. exe — имя файла, например "MyGame.exe".
  addGame({ name, exe }) {
    const e = String(exe || '').trim().split(/[\\/]/).pop();
    if (!/^.+\.exe$/i.test(e)) throw new Error('Укажите файл игры, например MyGame.exe');
    const list = [...(cfg().customGames || []), { name: String(name || e).trim().slice(0, 80), exe: e }].slice(0, 200);
    ctx.settings.update({ hwmon: { customGames: list } });
    gamewatch.setCustom(list);
    return overview();
  },
  removeGame(exe) {
    const list = (cfg().customGames || []).filter((g) => String(g.exe).toLowerCase() !== String(exe).toLowerCase());
    ctx.settings.update({ hwmon: { customGames: list } });
    gamewatch.setCustom(list);
    return overview();
  },
  // Для Jarvis: «что тормозит», «как прошла игра».
  async jarvis() {
    if (!timer) await sample();
    const s = samples[samples.length - 1];
    if (!s) return 'Нет данных';
    const g = s.gpu;
    const fpsNow = meter.snapshot();
    const lines = [
      `Процессор: ${s.cpu ?? '?'}%${s.cpuTemp ? `, ${s.cpuTemp}°C` : ''}`,
      `ОЗУ: ${(s.ramUsed / 1024 ** 3).toFixed(1)} из ${(s.ramTotal / 1024 ** 3).toFixed(1)} ГБ`,
      g ? `Видеокарта ${g.name}: загрузка ${g.util ?? '?'}%, ${g.temp ?? '?'}°C${g.clock ? `, ${g.clock} МГц` : ''}${g.power != null ? `, ${Math.round(g.power)} Вт` : ''}` : 'Видеокарта: нет данных',
    ];
    if (fpsNow) lines.push(`FPS: ${fpsNow.live ?? fpsNow.avg}, 1% low ${fpsNow.low1 ?? '—'}`);
    if (lastSession) {
      const r = lastSession.report.summary;
      lines.push(`Последняя игра ${lastSession.game.name}: ${Math.round(r.durationMs / 60000)} мин, средний FPS ${r.fpsAvg ?? '—'}, просадок ${r.dips}`);
      if (r.worst) lines.push(`Самая долгая просадка: ${r.worst.seconds} с, причина — ${r.worst.detail}`);
    }
    return lines.join('\n');
  },
};

module.exports = {
  id: 'hwmon',
  api,
  _test: { sessions, fps },
  async start(c) {
    ctx = c;
    sessions.init(ctx);
    gamewatch.setCustom(cfg().customGames || []);
    registerHotkey();
    unsub = gamewatch.subscribe(onGame);
    collector.diskInfo().then((d) => { diskList = d; }).catch(() => {});
    sync();
  },
  async stop() {
    if (unsub) unsub();
    unsub = null;
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = null;
    stopCapture();
    if (sessions._current()) sessions.finish();
    hideOverlay();
    clearInterval(netTimer);
    netTimer = null;
    clearInterval(timer);
    timer = null;
  },
  onSettings(now, prev) {
    if (now.hwmon.hotkey !== prev.hwmon.hotkey) registerHotkey();
    if (JSON.stringify(now.hwmon.customGames) !== JSON.stringify(prev.hwmon.customGames)) gamewatch.setCustom(now.hwmon.customGames || []);
    // Окна: угол или состав поменяли — переставляем на месте, не закрывая.
    if (now.hwmon.netOverlay !== prev.hwmon.netOverlay) {
      if (now.hwmon.netOverlay) { if (overlaysVisible()) { createNetWindow(); syncNet(); } }
      else destroyNet();
    }
    if (overlaysVisible()) { positionHw(); positionNet(); }
    // Настройки поменяли посреди игры: догоняем, чтобы запись и FPS включились сразу.
    const game = gamewatch.current();
    if (game) {
      if (now.hwmon.sessions && !prev.hwmon.sessions && !sessions._current()) sessions.begin(game);
      if (now.hwmon.fps && !prev.hwmon.fps) startFps(game.pid);
      if (!now.hwmon.fps && prev.hwmon.fps) stopCapture();
      if (!now.hwmon.sessions && prev.hwmon.sessions && sessions._current()) {
        const done = sessions.finish();
        if (done) { lastSession = done; emit('session', sessions.payload(done)); }
      }
    }
    sync();
  },
};
