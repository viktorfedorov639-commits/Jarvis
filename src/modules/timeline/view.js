// Интерфейс таймлайна: шкала дня, разбивка по часам, программы, категории, история.
import { h, call, fmtDur, fmtTime, dayKey } from '../../renderer/util.js';
import { renderWeek } from './view-week.js';

const HOUR = 3600000;
let root = null;
let date = dayKey();
let status = null;
let timer = null;
let tab = 'day'; // day | week
let week = null; // понедельник выбранной недели, null — текущая

const MODE = {
  recording: ['Запись идёт', 'var(--ok)'],
  idle: ['Простой — нет активности', 'var(--muted)'],
  excluded: ['Окно в исключениях', 'var(--muted)'],
  paused: ['Пауза', 'var(--warn)'],
};

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}

function dayStart(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

function catColor(cat) {
  return (status.categories[cat] || status.categories.other).color;
}

function ribbon(segments, start) {
  const bar = h('div', { style: { position: 'relative', height: '42px', background: 'var(--panel-2)', borderRadius: '10px', overflow: 'hidden' } });
  for (const s of segments) {
    const left = ((s.s - start) / (24 * HOUR)) * 100;
    const width = Math.max(((s.e - s.s) / (24 * HOUR)) * 100, 0.08);
    bar.append(h('div', {
      title: `${fmtTime(s.s)}–${fmtTime(s.e)} · ${s.name}${s.title ? '\n' + s.title : ''}`,
      style: { position: 'absolute', top: 0, bottom: 0, left: left + '%', width: width + '%', background: catColor(s.cat) },
    }));
  }
  const ticks = h('div', { style: { position: 'relative', height: '18px', marginTop: '4px' } });
  for (let i = 0; i <= 24; i += 2) {
    ticks.append(h('span.sub', { style: { position: 'absolute', left: `calc(${(i / 24) * 100}% - 8px)`, fontSize: '11px' } }, String(i).padStart(2, '0')));
  }
  return h('div', bar, ticks);
}

// Минуты по часам с разбивкой на категории.
function hourly(segments, start) {
  const hours = Array.from({ length: 24 }, () => ({}));
  for (const s of segments) {
    let t = s.s;
    while (t < s.e) {
      const hIdx = Math.floor((t - start) / HOUR);
      const end = Math.min(s.e, start + (hIdx + 1) * HOUR);
      if (hIdx >= 0 && hIdx < 24) hours[hIdx][s.cat] = (hours[hIdx][s.cat] || 0) + (end - t);
      t = end;
    }
  }
  const cols = hours.map((byCat, i) => {
    const total = Object.values(byCat).reduce((a, b) => a + b, 0);
    const col = h('div', {
      title: `${String(i).padStart(2, '0')}:00 — ${fmtDur(total)}`,
      style: { flex: 1, display: 'flex', flexDirection: 'column-reverse', height: '100%', gap: '1px' },
    });
    for (const [cat, ms] of Object.entries(byCat)) {
      col.append(h('div', { style: { height: (ms / HOUR) * 100 + '%', background: catColor(cat), borderRadius: '2px' } }));
    }
    return col;
  });
  return h('div', { style: { display: 'flex', gap: '3px', height: '120px', alignItems: 'stretch' } }, cols);
}

function aggregate(segments) {
  const apps = {};
  const cats = {};
  let total = 0;
  for (const s of segments) {
    const d = s.e - s.s;
    total += d;
    const a = apps[s.exe] || (apps[s.exe] = { exe: s.exe, name: s.name, cat: s.cat, ms: 0 });
    a.ms += d;
    cats[s.cat] = (cats[s.cat] || 0) + d;
  }
  return {
    total,
    apps: Object.values(apps).sort((a, b) => b.ms - a.ms),
    cats: Object.entries(cats).sort((a, b) => b[1] - a[1]),
  };
}

function appsCard(agg) {
  const max = agg.apps[0]?.ms || 1;
  const list = agg.apps.slice(0, 15).map((a) => {
    const select = h('select.input', {
      style: { padding: '2px 6px', fontSize: '12px' },
      title: 'Категория программы',
      onchange: async (e) => { await call('timeline', 'setCategory', a.exe, e.target.value); render(); },
    }, Object.entries(status.categories).map(([id, c]) => h('option', { value: id, selected: id === a.cat }, c.name)));
    return h('div.list-item',
      h('div', { style: { width: '10px', height: '10px', borderRadius: '3px', background: catColor(a.cat), flex: 'none' } }),
      h('div.grow',
        h('div.row.between', h('span.ellipsis', { title: a.exe }, a.name), h('span.sub', fmtDur(a.ms))),
        h('div.bar', h('i', { style: { width: (a.ms / max) * 100 + '%', background: catColor(a.cat) } }))),
      select);
  });
  return h('div.card', h('h2', 'По программам'), list.length ? h('div.list', list) : h('div.empty', 'Нет данных'));
}

function catsCard(agg) {
  const stacked = h('div', { style: { display: 'flex', height: '14px', borderRadius: '8px', overflow: 'hidden', marginBottom: '12px' } },
    agg.cats.map(([cat, ms]) => h('div', { title: status.categories[cat]?.name, style: { width: (ms / (agg.total || 1)) * 100 + '%', background: catColor(cat) } })));
  const list = agg.cats.map(([cat, ms]) => h('div.list-item',
    h('div', { style: { width: '10px', height: '10px', borderRadius: '50%', background: catColor(cat) } }),
    h('div.grow', status.categories[cat]?.name || cat),
    h('span.sub', `${Math.round((ms / (agg.total || 1)) * 100)}%`),
    h('span', { style: { width: '90px', textAlign: 'right' } }, fmtDur(ms))));
  return h('div.card', h('h2', 'По категориям'), agg.total ? [stacked, h('div.list', list)] : h('div.empty', 'Нет данных'));
}

function historyCard(history) {
  const max = Math.max(...history.map((d) => d.total), HOUR);
  const cols = history.map((d) => {
    const col = h('div', {
      title: `${d.date}: ${fmtDur(d.total)}`,
      onclick: () => { date = d.date; render(); },
      style: { flex: 1, display: 'flex', flexDirection: 'column-reverse', height: '100%', cursor: 'pointer', gap: '1px',
        outline: d.date === date ? '2px solid var(--accent)' : 'none', borderRadius: '3px' },
    });
    for (const [cat, ms] of Object.entries(d.byCat)) {
      col.append(h('div', { style: { height: (ms / max) * 100 + '%', background: catColor(cat), borderRadius: '2px' } }));
    }
    return col;
  });
  return h('div.card',
    h('h2', 'История за 30 дней'),
    h('div', { style: { display: 'flex', gap: '3px', height: '110px' } }, cols),
    h('div.row.between.sub', { style: { marginTop: '6px', fontSize: '11px' } }, h('span', history[0].date), h('span', 'сегодня')));
}

function tabs() {
  const b = (id, label) => h('button', { className: tab === id ? 'active' : '', onclick: () => { tab = id; render(); } }, label);
  return h('div.tabs', b('day', 'День'), b('week', 'Неделя'));
}

async function render() {
  status = await call('timeline', 'getStatus');
  if (tab === 'week') {
    await renderWeek(root, week, {
      onDay: (d) => { tab = 'day'; date = d; render(); },
      onWeek: (s) => { week = s; render(); },
      head: (nav) => h('div.page-head', h('h1', 'Таймлайн'), tabs(), nav),
    });
    return;
  }
  const [day, history] = await Promise.all([call('timeline', 'getDay', date), call('timeline', 'getHistory', 30)]);
  const start = dayStart(date);
  const agg = aggregate(day.segments);
  const isToday = date === dayKey();
  const label = new Date(start).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });

  const pauseBtn = h('button.btn' + (status.paused ? '.primary' : ''), {
    onclick: async () => { await call('timeline', 'setPaused', !status.paused); render(); },
  }, status.paused ? '▶ Продолжить запись' : '⏸ Пауза');

  root.replaceChildren(
    h('div.page-head',
      h('h1', 'Таймлайн'),
      tabs(),
      h('span.chip', { style: { color: MODE[status.mode][1] } }, '● ' + MODE[status.mode][0]),
      pauseBtn,
      h('div.row',
        h('button.btn', { onclick: () => { date = addDays(date, -1); render(); } }, '◀'),
        h('span', { style: { minWidth: '170px', textAlign: 'center' } }, label),
        h('button.btn', { disabled: isToday, onclick: () => { date = addDays(date, 1); render(); } }, '▶'),
        !isToday && h('button.btn', { onclick: () => { date = dayKey(); render(); } }, 'Сегодня'))),
    h('div.grid.cols-3', { style: { marginBottom: '16px' } },
      h('div.card', h('div.sub', 'Активное время'), h('div.stat', fmtDur(agg.total))),
      h('div.card', h('div.sub', 'Главная программа'), h('div.stat.ellipsis', agg.apps[0]?.name || '—')),
      h('div.card', h('div.sub', 'Переключений окон'), h('div.stat', String(day.segments.length)))),
    h('div.card', { style: { marginBottom: '16px' } }, h('h2', 'Шкала дня'), ribbon(day.segments, start),
      h('h2', { style: { marginTop: '16px' } }, 'По часам'), hourly(day.segments, start)),
    h('div.grid.cols-2', appsCard(agg), catsCard(agg), historyCard(history)),
  );
}

export default {
  async mount(el) {
    root = el;
    date = dayKey();
    // Таймер — до первого await: если уйти со страницы во время загрузки, unmount его снимет.
    clearInterval(timer);
    timer = setInterval(() => { if (tab === 'day' && date === dayKey()) render(); }, 30000);
    // Открыли по уведомлению «Недельный отчёт готов» — сразу показываем ту неделю.
    const open = await call('timeline', 'takeOpenWeek').catch(() => null);
    if (open) { tab = 'week'; week = open; }
    await render();
  },
  onEvent(type) {
    if (type === 'week' && tab === 'week' && root) render();
  },
  unmount() {
    clearInterval(timer);
  },
};
