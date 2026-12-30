// Заряд мыши, клавиатуры, наушников и геймпада: Bluetooth Windows + вендорские HID-протоколы,
// окно в правом нижнем углу, напоминание о зарядке (уведомление Windows + голос Jarvis).
const { app, BrowserWindow, Notification, screen } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const logic = require('./logic');

const SHOW_MS = 8000;
const MIN_SEC = 30;
const MAX_SEC = 3600;

let ctx = null;
let timer = null;
let bt = []; // реальные показания Bluetooth/HID
let overlay = null;
let hideTimer = null;
let lastPoll = 0;
let lastError = '';
let polling = false;

const cfg = () => ctx.settings.get().battery;
const patch = (p) => ctx.settings.update({ battery: p });
// wireless.ps1 живёт в modules/battery, исполняется из распакованной копии (asar.unpacked) при собранном приложении.
const script = () => {
  const cands = [
    path.join(__dirname, '..', '..', 'modules', 'battery', 'wireless.ps1'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'modules', 'battery', 'wireless.ps1'),
    path.join(app.getAppPath ? app.getAppPath() : '', 'src', 'modules', 'battery', 'wireless.ps1'),
  ].map((p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
  return cands.find((p) => fs.existsSync(p)) || cands[0];
};
const pollMs = () => Math.max(MIN_SEC, Math.min(MAX_SEC, Number(cfg().refreshSec) || 120)) * 1000;

function readDevices() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script()], { windowsHide: true, timeout: 90000, maxBuffer: 4 << 20 }, (err, out) => {
      if (err) {
        lastError = `Не удалось опросить устройства: ${err.message}`;
        return resolve([]);
      }
      try {
        const text = String(out || '').replace(/^\uFEFF/, '').trim();
        const parsed = JSON.parse(text || '[]');
        lastError = '';
        resolve((Array.isArray(parsed) ? parsed : [parsed]).filter((d) => d && d.key));
      } catch {
        lastError = 'Опросчик вернул некорректный ответ';
        resolve([]);
      }
    });
  });
}

function devices() {
  return logic.merge(bt, cfg().manual || [], Date.now(), cfg().lastKnown || {});
}

function overview() {
  return { devices: devices(), settings: cfg(), lastPoll, error: lastError };
}

function emit() {
  ctx.emit('battery', 'state', overview());
  if (overlay && overlay.isVisible()) overlay.webContents.send('battery:overlay', devices());
}

// Напоминание о зарядке: уведомление Windows + голос основного ассистента.
function alertLow(dev, level) {
  const jarvis = ctx.module?.('jarvis');
  const address = ctx.settings.get().jarvis?.address || 'сэр';
  const text = logic.alertText(dev, level, address);
  if (Notification.isSupported()) new Notification({ title: '🔋 Пора зарядить', body: `${dev.name}: ${level}%` }).show();
  if (jarvis && cfg().voice) jarvis.api.announce?.(text);
}

async function poll() {
  if (polling) return; // предыдущий опрос ещё идёт (PowerShell + C#)
  polling = true;
  try {
    bt = await readDevices();
    lastPoll = Date.now();
    const c = cfg();
    const list = devices();
    // Запоминаем последние реальные значения: спящее устройство не должно исчезать из списка.
    // Призрачные записи старого формата ключа и HID-устройства, которых нет на шине дольше
    // ABSENT_KEEP_MS, удаляем — иначе один приёмник рисуется двумя строками с разными ключами.
    const btKeys = new Set(bt.map((d) => logic.deviceKey(d)).filter(Boolean));
    const known = { ...(c.lastKnown || {}) };
    for (const [key, value] of Object.entries(logic.remember(bt, lastPoll))) known[key] = value;
    for (const [key, value] of Object.entries(known)) {
      if (!value) { delete known[key]; continue; }
      const age = lastPoll - Number(value.at || 0);
      if (age > logic.LAST_KEEP_MS || logic.isLegacyKey(key)) { delete known[key]; continue; }
      if (logic.isHidSource(value.source, key) && !btKeys.has(key) && age > logic.ABSENT_KEEP_MS) delete known[key];
    }
    const warned = { ...(c.warned || {}) };
    const mute = { ...(c.mute || {}) };
    const thresholds = { ...(c.thresholds || {}) };
    let legacyKeys = false;
    for (const map of [warned, mute, thresholds]) {
      for (const key of Object.keys(map)) {
        if (logic.isLegacyKey(key)) { delete map[key]; legacyKeys = true; }
      }
    }
    let changed = false;
    for (const d of list) {
      const thr = thresholds[d.key] ?? c.threshold;
      const r = logic.checkAlert({ notify: mute[d.key] !== true, warned: warned[d.key], charging: d.charging, full: d.full, asleep: d.asleep, connected: d.connected }, d.level, thr);
      if (r.alert) alertLow(d, d.level);
      if (!!warned[d.key] !== r.warned) { warned[d.key] = r.warned; changed = true; }
    }
    const lastChanged = JSON.stringify(known) !== JSON.stringify(c.lastKnown || {});
    // replace(), а не patch(): глубокое слияние не умеет удалять ключи из lastKnown/mute/warned.
    if (changed || legacyKeys || lastChanged) ctx.settings.replace({ battery: { ...c, lastKnown: known, warned, mute, thresholds } });
    emit();
  } finally {
    polling = false;
  }
}

// Окно с процентами в правом нижнем углу: полупрозрачное, исчезает само.
async function showOverlay() {
  if (Date.now() - lastPoll > 60000) await poll();
  const area = screen.getPrimaryDisplay().workArea;
  const list = devices();
  const w = 320;
  const h = 64 + Math.max(1, list.length) * 46;
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({
      width: w, height: h, show: false, frame: false, transparent: true, resizable: false, focusable: false,
      skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
      webPreferences: { preload: path.join(__dirname, '..', '..', 'main', 'preload.js'), contextIsolation: true, sandbox: true },
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true);
    overlay.loadURL('app://local/renderer/battery-overlay.html');
    overlay.on('closed', () => { overlay = null; });
  }
  overlay.setBounds({ x: area.x + area.width - w - 16, y: area.y + area.height - h - 16, width: w, height: h });
  const send = () => overlay && overlay.webContents.send('battery:overlay', list);
  if (overlay.webContents.isLoading()) overlay.webContents.once('did-finish-load', send);
  else send();
  overlay.showInactive();
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => overlay && overlay.hide(), SHOW_MS);
  return list;
}

function schedule() {
  clearInterval(timer);
  timer = setInterval(() => poll().catch(() => {}), pollMs());
}

const api = {
  overview,
  async refresh() {
    await poll();
    return overview();
  },
  showOverlay,
  // Устройство без поддержки HID (просто USB-приёмник): заряд оценивается по времени.
  addManual({ name, kind = 'mouse', lifeDays = 30 }) {
    const n = String(name || '').trim().slice(0, 40);
    if (!n) throw new Error('Укажите название');
    const manual = [...(cfg().manual || []), { id: Date.now().toString(36), name: n, kind, lifeDays: Math.max(1, Math.min(365, Number(lifeDays) || 30)), chargedAt: Date.now() }];
    patch({ manual });
    emit();
    return overview();
  },
  charged(id) {
    patch({ manual: (cfg().manual || []).map((m) => (m.id === id ? { ...m, chargedAt: Date.now() } : m)) });
    poll();
    return overview();
  },
  removeManual(id) {
    patch({ manual: (cfg().manual || []).filter((m) => m.id !== id) });
    emit();
    return overview();
  },
  setManual(id, p) {
    patch({ manual: (cfg().manual || []).map((m) => (m.id === id ? { ...m, ...('lifeDays' in p ? { lifeDays: Math.max(1, Math.min(365, Number(p.lifeDays) || 30)) } : {}) } : m)) });
    emit();
    return overview();
  },
  setThreshold(key, value) {
    const v = Math.max(5, Math.min(80, Number(value) || 20));
    if (key) patch({ thresholds: { ...(cfg().thresholds || {}), [key]: v } });
    else patch({ threshold: v });
    return overview();
  },
  setMute(key, mute) {
    patch({ mute: { ...(cfg().mute || {}), [key]: !!mute } });
    return overview();
  },
  setVoice(on) {
    patch({ voice: !!on });
    return overview();
  },
  setRefresh(sec) {
    const v = Math.max(MIN_SEC, Math.min(MAX_SEC, Number(sec) || 120));
    patch({ refreshSec: v });
    schedule();
    return overview();
  },
  // Забыть последнее значение (например, устройство больше не используется).
  forget(key) {
    const c = cfg();
    const known = { ...(c.lastKnown || {}) };
    delete known[key];
    ctx.settings.replace({ battery: { ...c, lastKnown: known } });
    return overview();
  },
  // Для Jarvis: «какой заряд у мыши?» и показать окно.
  async jarvis({ show = true } = {}) {
    const list = show ? await showOverlay() : (await poll(), devices());
    if (!list.length) return 'Устройств с известным зарядом нет. Bluetooth-устройства появятся, когда подключатся; для USB-приёмника без поддержки можно добавить оценку по времени в разделе «Заряд».';
    return list.map((d) => {
      const extra = d.charging ? ' (заряжается)' : d.full ? ' (заряжено)' : d.source === 'manual' ? ' (примерно)'
        : d.level == null
          ? (d.lastLevel != null ? `${d.connected === false ? ' (не в сети' : ' (спит'}, последнее значение ${d.lastLevel}%)`
            : d.asleep ? ' (спит, заряд неизвестен)' : d.connected === false ? ' (не в сети)' : '')
          : d.asleep || d.connected === false ? ` (${d.asleep ? 'спит' : 'не в сети'}, последнее значение ${d.level}%)` : '';
      return `${d.name}: ${d.level == null ? 'неизвестно' : d.level + '%'}${extra}`;
    }).join('; ');
  },
};

module.exports = {
  id: 'battery',
  api,
  async start(c) {
    ctx = c;
    // Чистим настройки сразу при запуске, не дожидаясь первого опроса: старые ключи
    // прошлых версий не должны рисоваться отдельными строками даже первые полминуты.
    const cur = cfg();
    const known = { ...(cur.lastKnown || {}) };
    const warned = { ...(cur.warned || {}) };
    const mute = { ...(cur.mute || {}) };
    const thresholds = { ...(cur.thresholds || {}) };
    const now = Date.now();
    let dirty = false;
    for (const [key, value] of Object.entries(known)) {
      if (!value || now - Number(value.at || 0) > logic.LAST_KEEP_MS || logic.isLegacyKey(key)) { delete known[key]; dirty = true; }
    }
    for (const map of [warned, mute, thresholds]) {
      for (const key of Object.keys(map)) if (logic.isLegacyKey(key)) { delete map[key]; dirty = true; }
    }
    if (dirty) ctx.settings.replace({ battery: { ...cur, lastKnown: known, warned, mute, thresholds } });
    schedule();
    setTimeout(() => poll().catch(() => {}), 15000).unref();
  },
  async stop() {
    clearInterval(timer);
    timer = null;
    clearTimeout(hideTimer);
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    overlay = null;
  },
  onSettings(now, prev) {
    if (now.battery.refreshSec !== prev.battery.refreshSec) schedule();
  },
};
