// Таймлайн дня: фоновая запись активного окна. Данные — только локальные JSON по дням.
const fs = require('fs');
const path = require('path');
const { Notification } = require('electron');
const { CATEGORIES, categorize } = require('./categories');
const report = require('./report');

const POLL_MS = 2000;
const GAP_MS = 10000; // если опрос прерывался дольше — начинаем новый отрезок

let ctx = null;
let timer = null;
let day = null; // { date, segments, dirty }
let current = null;
let flushTimer = null;
let busy = false;
let mode = 'recording'; // recording | idle | excluded | paused
let weekTimer = null;
let aiBusy = null; // неделя, для которой сейчас пишет локальный ИИ
let openWeek = null; // неделя, которую открыть по щелчку на уведомлении

function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayFile(date) {
  return path.join(ctx.store.ensureDir('timeline'), `${date}.json`);
}

function loadDay(date) {
  const data = ctx.store.readJSON(dayFile(date), { segments: [] });
  return { date, segments: data.segments || [], dirty: false };
}

// В разделе «История» обещаны последние 30 дней: старые дневные файлы удаляем, иначе папка
// timeline/ растёт бесконечно. Формат имени ГГГГ-ММ-ДД позволяет сравнивать даты строками.
const KEEP_DAYS = 30;
function pruneOld(days = KEEP_DAYS) {
  const dir = ctx.store.ensureDir('timeline');
  const keepFrom = dayKey(Date.now() - (days - 1) * 86400000);
  let removed = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(f) || f.slice(0, 10) >= keepFrom) continue;
      try {
        fs.rmSync(path.join(dir, f), { force: true });
        removed++;
      } catch { /* файл занят — удалим в следующий раз */ }
    }
  } catch (e) {
    console.error('timeline prune:', e.message);
  }
  return removed;
}

function flush() {
  if (day && day.dirty) {
    ctx.store.writeJSON(dayFile(day.date), { segments: day.segments });
    day.dirty = false;
  }
}

function closeCurrent() {
  current = null;
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const cfg = ctx.settings.get().timeline;
    const now = Date.now();
    const key = dayKey(now);
    if (!day || day.date !== key) {
      flush();
      day = loadDay(key);
      pruneOld();
      closeCurrent();
    }
    if (cfg.paused) { mode = 'paused'; return closeCurrent(); }

    const fg = await ctx.winhelper.foreground();
    if (!fg || !fg.hwnd) return closeCurrent();
    if (fg.idleMs > cfg.idleMinutes * 60000) { mode = 'idle'; return closeCurrent(); }

    const exe = (fg.path ? path.basename(fg.path) : 'unknown').toLowerCase();
    if (cfg.exclusions.includes(exe)) { mode = 'excluded'; return closeCurrent(); }
    mode = 'recording';

    const title = cfg.recordTitles ? String(fg.title || '').slice(0, 300) : '';
    const name = fg.desc || exe.replace(/\.exe$/, '');
    if (current && current.exe === exe && current.title === title && now - current.e < GAP_MS) {
      current.e = now;
    } else {
      current = { s: now, e: now, exe, name, title, path: fg.path || '' };
      day.segments.push(current);
    }
    day.dirty = true;
  } catch (e) {
    // Временная ошибка помощника — пропускаем такт.
    closeCurrent();
  } finally {
    busy = false;
  }
}

function withCategories(segments) {
  const userMap = ctx.settings.get().timeline.categories;
  return segments
    .filter((s) => s.e - s.s >= 1000)
    .map((s) => ({ ...s, cat: categorize(s.exe, s.path, userMap) }));
}

// ---- Недельный отчёт ----
const reportFile = (start) => path.join(ctx.store.ensureDir('timeline', 'reports'), `${start}.json`);
const readReport = (start) => ctx.store.readJSON(reportFile(start), {});
const saveReport = (start, patch) => ctx.store.writeJSON(reportFile(start), { ...readReport(start), ...patch });

function daySegments(key) {
  const d = day && day.date === key ? day : loadDay(key);
  return { date: key, segments: withCategories(d.segments) };
}

function weekData(start) {
  const days = report.weekDays(start).map(daySegments);
  const prev = report.weekDays(report.addDays(start, -7)).map(daySegments);
  return report.build(start, days, prev);
}

function localAi() {
  const m = ctx.module && ctx.module('localai');
  if (!m) return { status: 'missing', model: '' };
  const o = m.api.overview();
  return { status: o.status, model: o.model || '', hasModel: !!o.settings.model };
}

async function writeAi(start, { autostart = false } = {}) {
  if (aiBusy) throw new Error('Отчёт уже пишется — подождите');
  const m = ctx.module && ctx.module('localai');
  if (!m) throw new Error('Модуль «Локальный ИИ» выключен в настройках');
  let ai = localAi();
  if (ai.status !== 'ready') {
    if (!autostart) throw new Error('Локальный ИИ не запущен');
    if (!ai.hasModel) throw new Error('Выберите модель в разделе «Локальный ИИ»');
    await m.api.start();
    ai = localAi();
    if (ai.status !== 'ready') throw new Error('Не удалось запустить локальный ИИ — подробности в его разделе');
  }
  const data = weekData(start);
  if (!data.total) throw new Error('За эту неделю нет записей');
  aiBusy = start;
  ctx.emit('timeline', 'week', { start, busy: true });
  try {
    const res = await require('../localai/engine').chat(report.prompt(data, CATEGORIES), { maxTokens: 1200 });
    const text = report.cleanAnswer(res.text);
    if (!text) throw new Error('Модель вернула пустой ответ');
    saveReport(start, { ai: text, aiTs: Date.now(), model: ai.model, total: data.total });
    return text;
  } finally {
    aiBusy = null;
    ctx.emit('timeline', 'week', { start, busy: false });
  }
}

// Раз в час: если прошлая неделя закончилась, а уведомления о ней ещё не было — сообщаем,
// и, если локальный ИИ уже запущен, сразу пишем выводы.
async function weeklyCheck() {
  const last = report.addDays(report.weekStart(dayKey()), -7);
  const saved = readReport(last);
  if (saved.notified) return;
  const data = weekData(last);
  saveReport(last, { notified: Date.now(), total: data.total });
  if (data.total < 3600000) return; // меньше часа за неделю — сообщать не о чем
  if (localAi().status === 'ready' && !saved.ai) await writeAi(last).catch(() => {});
  if (Notification.isSupported()) {
    const n = new Notification({ title: '📊 Недельный отчёт готов', body: report.quickInsights(data, CATEGORIES)[0] });
    n.on('click', () => { openWeek = last; ctx.showMain('timeline'); });
    n.show();
  }
}

const api = {
  getDay(date) {
    const key = date || dayKey();
    const d = day && day.date === key ? day : loadDay(key);
    return { date: key, segments: withCategories(d.segments) };
  },
  // Итоги за последние N дней для истории.
  getHistory(days = 30) {
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const key = dayKey(Date.now() - i * 86400000);
      const d = day && day.date === key ? day : loadDay(key);
      const segs = withCategories(d.segments);
      const byCat = {};
      let total = 0;
      for (const s of segs) {
        const dur = s.e - s.s;
        total += dur;
        byCat[s.cat] = (byCat[s.cat] || 0) + dur;
      }
      out.push({ date: key, total, byCat });
    }
    return out;
  },
  listDays() {
    const dir = ctx.store.ensureDir('timeline');
    return fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse();
  },
  getStatus() {
    return { paused: ctx.settings.get().timeline.paused, mode, current, categories: CATEGORIES };
  },
  setPaused(paused) {
    const cfg = ctx.settings.get().timeline;
    ctx.settings.update({ timeline: { ...cfg, paused: !!paused } });
    if (paused) closeCurrent();
    require('../../main/tray').refresh();
    ctx.emit('timeline', 'status', api.getStatus());
    return !!paused;
  },
  getWeek(start) {
    const s = report.weekStart(start || dayKey());
    const data = weekData(s);
    const saved = readReport(s);
    const cur = report.weekStart(dayKey());
    return {
      report: data,
      quick: report.quickInsights(data, CATEGORIES),
      ai: saved.ai || '', aiTs: saved.aiTs || 0, aiModel: saved.model || '',
      // Отчёт ИИ написан по неполным данным (неделя шла) — подсказываем обновить.
      aiStale: !!saved.ai && saved.total !== undefined && Math.abs(saved.total - data.total) > 15 * 60000,
      busy: aiBusy === s,
      localai: localAi(),
      isCurrent: s === cur,
      hasNext: s < cur,
      categories: CATEGORIES,
    };
  },
  writeWeekAi(start, opts) {
    return writeAi(report.weekStart(start || dayKey()), opts || {});
  },
  // Неделя из уведомления: интерфейс забирает её один раз при открытии раздела.
  takeOpenWeek() {
    const w = openWeek;
    openWeek = null;
    return w;
  },
  setCategory(exe, cat) {
    if (!CATEGORIES[cat]) throw new Error('Неизвестная категория');
    const cfg = ctx.settings.get().timeline;
    ctx.settings.update({ timeline: { ...cfg, categories: { ...cfg.categories, [exe]: cat } } });
    return true;
  },
};
module.exports = {
  id: 'timeline',
  api,
  async start(c) {
    ctx = c;
    day = loadDay(dayKey());
    pruneOld();
    timer = setInterval(tick, POLL_MS);
    flushTimer = setInterval(flush, 30000);
    tick();
    // Первая проверка через минуту: локальный ИИ с автозапуском успеет подняться.
    weekTimer = setTimeout(function loop() {
      weeklyCheck().catch((e) => console.error('timeline weekly:', e));
      weekTimer = setTimeout(loop, 3600000);
    }, 60000);
  },
  async stop() {
    clearInterval(timer);
    clearInterval(flushTimer);
    clearTimeout(weekTimer);
    closeCurrent();
    flush();
  },
};
