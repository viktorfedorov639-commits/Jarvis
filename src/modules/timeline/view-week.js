// Недельный отчёт таймлайна: итоги пн–вс, сравнение с прошлой неделей, быстрые выводы и выводы локального ИИ.
import { h, call, fmtDur, toast } from '../../renderer/util.js';

const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const HOUR = 3600000;

function fmtRange(start, end) {
  const o = { day: 'numeric', month: 'long' };
  const a = new Date(start + 'T00:00').toLocaleDateString('ru-RU', o);
  const b = new Date(end + 'T00:00').toLocaleDateString('ru-RU', o);
  return `${a} — ${b}`;
}

function delta(cur, prev, { invert = false } = {}) {
  if (!prev) return null;
  const p = Math.round(((cur - prev) / prev) * 100);
  if (Math.abs(p) < 3) return h('span.sub', { style: { fontSize: '12px' } }, ' ≈ как прошлая');
  const up = p > 0;
  const good = invert ? !up : up;
  return h('span', { style: { fontSize: '12px', color: good ? 'var(--ok)' : 'var(--warn)' } }, ` ${up ? '▲' : '▼'} ${Math.abs(p)}%`);
}

const stat = (label, value, extra) => h('div.card', h('div.sub', label), h('div.stat', value, extra));

// Ответ ИИ: «Заголовок» отдельной строкой и пункты «- …».
function aiText(text) {
  const out = [];
  let list = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/\*\*/g, '');
    if (!line) continue;
    const item = line.match(/^[-*•]\s+(.*)/) || line.match(/^\d+[.)]\s+(.*)/);
    if (item) {
      if (!list) { list = h('ul', { style: { margin: '4px 0 10px', paddingLeft: '20px', lineHeight: '1.5' } }); out.push(list); }
      list.append(h('li', item[1]));
    } else {
      list = null;
      out.push(h('div', { style: { fontWeight: 600, marginTop: out.length ? '6px' : 0 } }, line.replace(/^#+\s*/, '').replace(/[«»:]+$/g, '').replace(/^«/, '')));
    }
  }
  return out;
}

function daysCard(r, cats, onDay) {
  const max = Math.max(...r.perDay.map((d) => d.total), HOUR);
  const color = (cat) => (cats[cat] || cats.other).color;
  const cols = r.perDay.map((d, i) => {
    const col = h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column-reverse', height: '100%', gap: '1px' } });
    for (const [cat, ms] of Object.entries(d.byCat).sort((a, b) => b[1] - a[1])) {
      col.append(h('div', { style: { height: (ms / max) * 100 + '%', background: color(cat), borderRadius: '2px' } }));
    }
    return h('div', {
      title: `${d.date}: ${fmtDur(d.total)}`, onclick: () => onDay(d.date),
      style: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'stretch', cursor: 'pointer', gap: '4px' },
    },
    h('div', { style: { height: '130px', display: 'flex' } }, col),
    h('div.sub', { style: { textAlign: 'center', fontSize: '12px' } }, WD[i]),
    h('div', { style: { textAlign: 'center', fontSize: '12px' } }, d.total ? fmtDur(d.total) : '—'));
  });
  return h('div.card', h('h2', 'По дням'), h('div', { style: { display: 'flex', gap: '8px' } }, cols),
    h('div.sub', { style: { fontSize: '12px', marginTop: '6px' } }, 'Щелчок по дню — открыть его таймлайн'));
}

function catsCard(r, cats) {
  const max = Math.max(...r.catDelta.map((c) => Math.max(c.ms, c.prevMs)), 1);
  const rows = r.catDelta.filter((c) => c.ms || c.prevMs).map((c) => {
    const cc = cats[c.cat] || cats.other;
    return h('div.list-item',
      h('div', { style: { width: '10px', height: '10px', borderRadius: '50%', background: cc.color, flex: 'none' } }),
      h('div.grow',
        h('div.row.between', h('span', cc.name), h('span', fmtDur(c.ms), delta(c.ms, c.prevMs))),
        h('div.bar', h('i', { style: { width: (c.ms / max) * 100 + '%', background: cc.color } })),
        h('div.bar', { style: { opacity: 0.45, marginTop: '2px' } }, h('i', { style: { width: (c.prevMs / max) * 100 + '%', background: cc.color } }))));
  });
  return h('div.card', h('h2', 'Категории'), h('div.sub', { style: { fontSize: '12px', marginBottom: '6px' } }, 'Яркая полоса — эта неделя, бледная — прошлая'),
    rows.length ? h('div.list', rows) : h('div.empty', 'Нет данных'));
}

function appsCard(r, cats) {
  const max = r.topApps[0]?.ms || 1;
  const rows = r.topApps.map((a) => h('div.list-item',
    h('div', { style: { width: '10px', height: '10px', borderRadius: '3px', background: (cats[a.cat] || cats.other).color, flex: 'none' } }),
    h('div.grow',
      h('div.row.between', h('span.ellipsis', { title: a.exe }, a.name), h('span', fmtDur(a.ms), delta(a.ms, a.prevMs))),
      h('div.bar', h('i', { style: { width: (a.ms / max) * 100 + '%', background: (cats[a.cat] || cats.other).color } })))));
  const sites = r.topSites.length && h('div', { style: { marginTop: '14px' } },
    h('div.sub', { style: { marginBottom: '6px' } }, 'Вкладки браузера'),
    h('div.list', r.topSites.map((s) => h('div.list-item', h('span.grow.ellipsis', { title: s.title }, s.title), h('span.sub', fmtDur(s.ms))))));
  return h('div.card', h('h2', 'Программы'), rows.length ? h('div.list', rows) : h('div.empty', 'Нет данных'), sites);
}

function aiCard(w, rerender) {
  const ai = w.localai;
  const write = (autostart) => async () => {
    try {
      await call('timeline', 'writeWeekAi', w.report.start, { autostart });
      toast('Выводы готовы');
    } catch (e) {
      toast(e.message || String(e), 'error');
    }
    rerender();
  };
  let action;
  if (w.busy) action = h('span.sub', '⏳ Локальный ИИ пишет выводы… это может занять пару минут');
  else if (ai.status === 'missing') action = h('span.sub', 'Включите модуль «Локальный ИИ» в настройках, чтобы получить развёрнутые выводы.');
  else if (ai.status === 'ready') action = h('button.btn.primary', { onclick: write(false) }, w.ai ? 'Написать заново' : 'Написать выводы');
  else if (ai.status === 'loading') action = h('span.sub', 'Локальный ИИ загружается — подождите и нажмите ещё раз.');
  else if (ai.hasModel) action = h('button.btn.primary', { onclick: write(true) }, 'Запустить локальный ИИ и написать');
  else {
    action = h('button.btn', {
      onclick: async () => { const { go } = await import('../../renderer/app.js'); go('localai'); },
    }, 'Выбрать модель в «Локальный ИИ»');
  }
  const meta = w.ai && h('div.sub', { style: { fontSize: '12px', marginTop: '8px' } },
    `Написано ${new Date(w.aiTs).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`,
    w.aiModel ? ` · ${w.aiModel}` : '',
    w.aiStale ? ' · с тех пор добавились данные — можно написать заново' : '');
  return h('div.card', { style: { marginBottom: '16px' } },
    h('div.row.between', h('h2', { style: { margin: 0 } }, '🧠 Выводы локального ИИ'), action),
    h('div', { style: { marginTop: '10px' } },
      w.ai ? aiText(w.ai) : h('div.sub', 'Модель работает на этом компьютере: данные о вашей неделе никуда не отправляются.')),
    meta);
}

// container — куда рисовать; start — понедельник недели; onDay(date) — открыть день; onWeek(start) — сменить неделю.
export async function renderWeek(container, start, { onDay, onWeek, head }) {
  const w = await call('timeline', 'getWeek', start);
  const r = w.report;
  const cats = w.categories;
  const rerender = () => renderWeek(container, r.start, { onDay, onWeek, head });
  const prevStart = new Date(r.start + 'T00:00');
  prevStart.setDate(prevStart.getDate() - 7);
  const nextStart = new Date(r.start + 'T00:00');
  nextStart.setDate(nextStart.getDate() + 7);
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const nav = h('div.row',
    h('button.btn', { onclick: () => onWeek(key(prevStart)) }, '◀'),
    h('span', { style: { minWidth: '210px', textAlign: 'center' } }, fmtRange(r.start, r.end), w.isCurrent ? ' (идёт)' : ''),
    h('button.btn', { disabled: !w.hasNext, onclick: () => onWeek(key(nextStart)) }, '▶'),
    !w.isCurrent && h('button.btn', { onclick: () => onWeek(null) }, 'Эта неделя'));

  container.replaceChildren(
    head(nav),
    h('div.grid.cols-3', { style: { marginBottom: '16px' } },
      stat('За компьютером', fmtDur(r.total), delta(r.total, r.prev.total)),
      stat('В среднем в день', fmtDur(r.avgPerDay), delta(r.avgPerDay, r.prev.avgPerDay)),
      stat('Ночью (00–05)', fmtDur(r.late), delta(r.late, r.prev.late, { invert: true })),
      stat('Смен программы в час', String(r.switchesPerHour), delta(r.switchesPerHour, r.prev.switchesPerHour, { invert: true }))),
    h('div.card', { style: { marginBottom: '16px' } }, h('h2', '⚡ Коротко'),
      h('ul', { style: { margin: 0, paddingLeft: '20px', lineHeight: '1.6' } }, w.quick.map((t) => h('li', t)))),
    aiCard(w, rerender),
    daysCard(r, cats, onDay),
    h('div.grid.cols-2', { style: { marginTop: '16px' } }, catsCard(r, cats), appsCard(r, cats)));
  return w;
}
