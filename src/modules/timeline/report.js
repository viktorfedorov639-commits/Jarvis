// Недельный отчёт таймлайна: статистика за неделю (пн–вс) со сравнением с прошлой,
// быстрые выводы по правилам и подсказка для локального ИИ. Без Electron — легко тестировать.
const HOUR = 3600000;
const MIN = 60000;
const SESSION_GAP = 5 * MIN; // перерыв дольше — новая сессия за компьютером
const LATE_FROM = 0; // ночь: 00:00–05:00
const LATE_TO = 5;

function pad(n) { return String(n).padStart(2, '0'); }

function dayKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(key, n) {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

// Понедельник недели, в которую входит дата.
function weekStart(key) {
  const d = parseKey(key);
  const shift = (d.getDay() + 6) % 7; // пн = 0
  d.setDate(d.getDate() - shift);
  return dayKey(d);
}

function weekDays(start) {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function fmtDur(ms) {
  const m = Math.round(ms / MIN);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} ч ${m % 60} мин` : `${h} ч`;
}

function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Заголовок вкладки браузера без хвоста « - Google Chrome» и счётчиков вида «(3)».
function cleanTitle(title) {
  let t = String(title || '').replace(/^\(\d+\)\s*/, '').trim();
  const parts = t.split(/\s+[-—–|]\s+/);
  if (parts.length > 1) t = parts.slice(0, -1).join(' — ');
  return t.slice(0, 80);
}

// Время в ночные часы (00–05) внутри отрезка.
function lateMs(s, e) {
  let total = 0;
  const d = new Date(s);
  d.setHours(0, 0, 0, 0);
  for (let day = d.getTime(); day < e; day += 24 * HOUR) {
    const from = Math.max(s, day + LATE_FROM * HOUR);
    const to = Math.min(e, day + LATE_TO * HOUR);
    if (to > from) total += to - from;
  }
  return total;
}

// days: [{ date, segments: [{ s, e, exe, name, title, cat }] }] — ровно 7 дней недели.
function summarize(days) {
  const byCat = {};
  const apps = {};
  const sites = {};
  const perDay = [];
  let total = 0;
  let late = 0;
  let switches = 0;
  let longestSession = { ms: 0, start: 0 };
  let longestApp = { ms: 0, name: '', start: 0 };

  for (const d of days) {
    const segs = (d.segments || []).filter((s) => s.e > s.s).sort((a, b) => a.s - b.s);
    const dayCat = {};
    let dayTotal = 0;
    let sess = null;
    let run = null; // подряд в одной программе
    for (const s of segs) {
      const ms = s.e - s.s;
      dayTotal += ms;
      dayCat[s.cat] = (dayCat[s.cat] || 0) + ms;
      byCat[s.cat] = (byCat[s.cat] || 0) + ms;
      const a = apps[s.exe] || (apps[s.exe] = { exe: s.exe, name: s.name, cat: s.cat, ms: 0 });
      a.ms += ms;
      if (s.cat === 'browser' && s.title) {
        const t = cleanTitle(s.title);
        if (t) sites[t] = (sites[t] || 0) + ms;
      }
      late += lateMs(s.s, s.e);

      if (sess && s.s - sess.e <= SESSION_GAP) sess.e = Math.max(sess.e, s.e);
      else sess = { start: s.s, e: s.e };
      if (sess.e - sess.start > longestSession.ms) longestSession = { ms: sess.e - sess.start, start: sess.start };

      if (run && run.exe === s.exe && s.s - run.e <= SESSION_GAP) run.e = s.e;
      else { run = { exe: s.exe, name: s.name, start: s.s, e: s.e }; switches++; }
      if (run.e - run.start > longestApp.ms) longestApp = { ms: run.e - run.start, name: run.name, start: run.start };
    }
    total += dayTotal;
    perDay.push({
      date: d.date, total: dayTotal, byCat: dayCat,
      first: segs.length ? segs[0].s : 0, last: segs.length ? Math.max(...segs.map((s) => s.e)) : 0,
    });
  }

  const activeDays = perDay.filter((d) => d.total >= 10 * MIN).length;
  const busiest = perDay.reduce((m, d) => (d.total > m.total ? d : m), perDay[0] || { total: 0 });
  return {
    total, activeDays, avgPerDay: activeDays ? Math.round(total / activeDays) : 0,
    byCat, perDay, late, switches,
    switchesPerHour: total > 0 ? Math.round((switches / (total / HOUR)) * 10) / 10 : 0,
    busiest: busiest && busiest.total ? { date: busiest.date, total: busiest.total } : null,
    longestSession, longestApp,
    topApps: Object.values(apps).sort((a, b) => b.ms - a.ms).slice(0, 10),
    topSites: Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([title, ms]) => ({ title, ms })),
  };
}

// Неделя и прошлая неделя → полный отчёт для интерфейса.
function build(start, days, prevDays) {
  const cur = summarize(days);
  const prev = summarize(prevDays);
  const prevApps = new Map(prev.topApps.map((a) => [a.exe, a.ms]));
  cur.topApps = cur.topApps.map((a) => ({ ...a, prevMs: prevApps.get(a.exe) || 0 }));
  const cats = new Set([...Object.keys(cur.byCat), ...Object.keys(prev.byCat)]);
  const catDelta = [...cats].map((cat) => ({ cat, ms: cur.byCat[cat] || 0, prevMs: prev.byCat[cat] || 0 }))
    .sort((a, b) => b.ms - a.ms);
  return {
    start, end: addDays(start, 6), ...cur, catDelta,
    prev: { total: prev.total, activeDays: prev.activeDays, late: prev.late, avgPerDay: prev.avgPerDay, switchesPerHour: prev.switchesPerHour },
  };
}

const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const wd = (key) => WEEKDAY[parseKey(key).getDay()];

function pct(a, b) {
  if (!b) return null;
  return Math.round(((a - b) / b) * 100);
}

// Короткие выводы без нейросети: работают всегда, даже если локальный ИИ не запущен.
function quickInsights(r, categories) {
  const out = [];
  const name = (cat) => (categories[cat] || {}).name || cat;
  if (!r.total) return ['За эту неделю записей нет.'];
  out.push(`За компьютером ${fmtDur(r.total)} за ${r.activeDays} дн. — в среднем ${fmtDur(r.avgPerDay)} в день.`);
  const dt = pct(r.total, r.prev.total);
  if (dt !== null && Math.abs(dt) >= 10) out.push(`Это на ${Math.abs(dt)}% ${dt > 0 ? 'больше' : 'меньше'}, чем на прошлой неделе (${fmtDur(r.prev.total)}).`);
  const top = r.catDelta[0];
  if (top && top.ms) out.push(`Больше всего времени — «${name(top.cat)}»: ${fmtDur(top.ms)} (${Math.round((top.ms / r.total) * 100)}%).`);
  const grow = r.catDelta.filter((c) => c.prevMs >= 30 * MIN && c.ms - c.prevMs >= HOUR).sort((a, b) => (b.ms - b.prevMs) - (a.ms - a.prevMs))[0];
  if (grow) out.push(`Сильнее всего выросло «${name(grow.cat)}»: +${fmtDur(grow.ms - grow.prevMs)} к прошлой неделе.`);
  const drop = r.catDelta.filter((c) => c.prevMs - c.ms >= HOUR).sort((a, b) => (b.prevMs - b.ms) - (a.prevMs - a.ms))[0];
  if (drop) out.push(`Меньше стало «${name(drop.cat)}»: −${fmtDur(drop.prevMs - drop.ms)}.`);
  if (r.busiest) out.push(`Самый загруженный день — ${wd(r.busiest.date)} ${r.busiest.date.slice(8)}.${r.busiest.date.slice(5, 7)}: ${fmtDur(r.busiest.total)}.`);
  if (r.longestSession.ms >= HOUR) out.push(`Самая долгая сессия без перерыва больше 5 минут — ${fmtDur(r.longestSession.ms)} (${wd(dayKey(new Date(r.longestSession.start)))} с ${fmtClock(r.longestSession.start)}).`);
  if (r.late >= 30 * MIN) out.push(`Ночью (00:00–05:00) — ${fmtDur(r.late)}${r.prev.late ? `, на прошлой неделе ${fmtDur(r.prev.late)}` : ''}.`);
  if (r.switchesPerHour >= 30) out.push(`Частые переключения: ~${r.switchesPerHour} смен программы в час — внимание дробится.`);
  return out;
}

// Сообщения для локального ИИ. Данные — компактным текстом, чтобы влезть в небольшой контекст.
function prompt(r, categories) {
  const name = (cat) => (categories[cat] || {}).name || cat;
  const lines = [];
  lines.push(`Неделя ${r.start} — ${r.end}.`);
  lines.push(`Всего за компьютером: ${fmtDur(r.total)} (прошлая неделя: ${fmtDur(r.prev.total)}). Активных дней: ${r.activeDays} (было ${r.prev.activeDays}). В среднем в активный день: ${fmtDur(r.avgPerDay)}.`);
  lines.push('Категории (эта неделя / прошлая):');
  for (const c of r.catDelta.filter((x) => x.ms || x.prevMs).slice(0, 9)) lines.push(`- ${name(c.cat)}: ${fmtDur(c.ms)} / ${fmtDur(c.prevMs)}`);
  lines.push('По дням (активное время, первое и последнее действие):');
  for (const d of r.perDay) {
    lines.push(`- ${wd(d.date)} ${d.date}: ${d.total ? `${fmtDur(d.total)}, ${fmtClock(d.first)}–${fmtClock(d.last)}` : 'нет активности'}`);
  }
  lines.push('Топ программ (эта неделя / прошлая):');
  for (const a of r.topApps.slice(0, 8)) lines.push(`- ${a.name} [${name(a.cat)}]: ${fmtDur(a.ms)} / ${fmtDur(a.prevMs)}`);
  if (r.topSites.length) {
    lines.push('Чаще всего открытые вкладки браузера:');
    for (const s of r.topSites.slice(0, 6)) lines.push(`- ${s.title}: ${fmtDur(s.ms)}`);
  }
  lines.push(`Ночью (00–05): ${fmtDur(r.late)} (было ${fmtDur(r.prev.late)}). Смен программы в час: ${r.switchesPerHour} (было ${r.prev.switchesPerHour}).`);
  lines.push(`Самая долгая непрерывная сессия: ${fmtDur(r.longestSession.ms)}. Дольше всего подряд в одной программе: ${r.longestApp.name || '—'}, ${fmtDur(r.longestApp.ms)}.`);

  return [
    {
      role: 'system',
      content: 'Ты анализируешь, как человек провёл неделю за своим компьютером. Пиши по-русски, коротко и по делу, '
        + 'обращайся на «ты», без морализаторства и общих фраз. Опирайся только на цифры из данных и не выдумывай того, чего в них нет.',
    },
    {
      role: 'user',
      content: `${lines.join('\n')}\n\nСделай отчёт из трёх разделов с заголовками:\n`
        + '«Главное» — 3–5 выводов о неделе с конкретными цифрами;\n'
        + '«Что изменилось» — 2–3 пункта сравнения с прошлой неделей;\n'
        + '«Советы» — 2–3 конкретных практичных совета на следующую неделю.\n'
        + 'Каждый пункт — одна строка, начинается с «- ». Никакого текста до и после разделов.',
    },
  ];
}

// Ответ модели без блока размышлений <think>…</think>.
function cleanAnswer(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

module.exports = { weekStart, weekDays, addDays, dayKey, summarize, build, quickInsights, prompt, cleanAnswer, cleanTitle, lateMs, fmtDur };
