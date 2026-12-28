// Игровой режим: пока идёт War Thunder — освобождаем процессор и видеопамять (на i3-10100F это заметно):
// высокий приоритет игре, схема питания «Высокая производительность», остановка Локального ИИ,
// закрытие выбранных программ. После игры всё возвращается как было (кроме закрытых программ).
const { execFile } = require('child_process');
const { Notification } = require('electron');
const gamewatch = require('../../main/gamewatch');

const HIGH_PERF = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'; // стандартная схема Windows «Высокая производительность»

let ctx = null;
let unsub = null;
let active = null; // { game, since, prevScheme, stoppedLocalAi, closed: [] }
let log = []; // последние сессии

const cfg = () => ctx.settings.get().gamemode;
const emit = () => ctx.emit('gamemode', 'state', overview());
const logFile = () => ctx.store.dataPath('gamemode', 'log.json');

function run(file, args, timeout = 20000) {
  return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout }, (err, out) => resolve({ ok: !err, out: String(out || '') })));
}

async function activeScheme() {
  const r = await run('powercfg', ['/getactivescheme']);
  return (r.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0] || '';
}

async function setPriority(pid, level) {
  if (!pid) return false;
  const map = { high: 'High', abovenormal: 'AboveNormal', normal: 'Normal' };
  const ps = `try { (Get-Process -Id ${Number(pid)}).PriorityClass = '${map[level] || 'High'}'; 'ok' } catch { 'fail' }`;
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  return /ok/.test(r.out);
}

// Имена программ — только простые имена exe, чтобы в команду не попало ничего лишнего.
const safeExe = (s) => /^[\w .()-]{1,80}\.exe$/i.test(String(s || '').trim());

async function enter(game, { manual = false } = {}) {
  if (active) return overview();
  const c = cfg();
  const s = { game: game?.name || 'вручную', pid: game?.pid || 0, since: Date.now(), manual, prevScheme: '', stoppedLocalAi: false, closed: [], steps: [] };
  active = s;
  if (c.priority && s.pid) s.steps.push(await setPriority(s.pid, c.priority) ? `приоритет игры: ${c.priority === 'high' ? 'высокий' : 'выше среднего'}` : 'приоритет игры изменить не удалось');
  if (c.powerPlan) {
    s.prevScheme = await activeScheme();
    if (s.prevScheme.toLowerCase() !== HIGH_PERF) {
      const r = await run('powercfg', ['/setactive', HIGH_PERF]);
      s.steps.push(r.ok ? 'питание: высокая производительность' : 'схемы «Высокая производительность» нет в системе');
      if (!r.ok) s.prevScheme = '';
    } else s.prevScheme = '';
  }
  if (c.stopLocalAi) {
    const la = ctx.module('localai');
    if (la && la.api.overview().status !== 'off') {
      la.api.stop();
      s.stoppedLocalAi = true;
      s.steps.push('Локальный ИИ остановлен (освобождена видеопамять)');
    }
  }
  for (const exe of (c.closeApps || []).filter(safeExe)) {
    const r = await run('taskkill', ['/IM', exe.trim()]);
    if (r.ok) { s.closed.push(exe); s.steps.push('закрыта программа ' + exe); }
  }
  if (c.notify && Notification.isSupported()) new Notification({ title: '🎮 Игровой режим включён', body: s.steps.join('; ') || 'Готово', silent: true }).show();
  emit();
  return overview();
}

async function leave() {
  if (!active) return overview();
  const s = active;
  active = null;
  if (s.prevScheme) await run('powercfg', ['/setactive', s.prevScheme]);
  if (s.stoppedLocalAi && cfg().restartLocalAi) {
    const la = ctx.module('localai');
    if (la) la.api.start().catch(() => {});
  }
  log.unshift({ game: s.game, since: s.since, until: Date.now(), steps: s.steps });
  log = log.slice(0, 30);
  ctx.store.writeJSON(logFile(), { log });
  emit();
  return overview();
}

function overview() {
  return { active, game: gamewatch.current(), log, settings: cfg() };
}

const api = {
  overview,
  on: () => enter(gamewatch.current(), { manual: true }),
  off: () => leave(),
};

module.exports = {
  id: 'gamemode',
  api,
  _test: { safeExe, enter, leave },
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('gamemode');
    log = ctx.store.readJSON(logFile(), { log: [] }).log || [];
    unsub = gamewatch.subscribe((type, game) => {
      if (!cfg().auto) return emit();
      if (type === 'start') enter(game).catch((e) => console.error('gamemode', e));
      else if (active && !active.manual) leave().catch(() => {});
      else emit();
    });
  },
  async stop() {
    if (unsub) unsub();
    unsub = null;
    await leave();
  },
};
