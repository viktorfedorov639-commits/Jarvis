// Интерфейс привычек: список с отметками, цепочки, тепловая карта, достижения.
import { h, call, toast } from '../../renderer/util.js';

const COLORS = ['#4f8cff', '#22c39a', '#b46cff', '#ffb547', '#ff6fa8', '#ff7a59', '#e2483d', '#8a93a6'];
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
let root = null;
let data = null;
let editing = null;

// Дата 'ГГГГ-ММ-ДД' в локальном времени (new Date(строка) трактует её как UTC).
const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };

function habitForm(initial, onSubmit, submitLabel) {
  const name = h('input.input', { placeholder: 'Новая привычка, например «Зарядка»', value: initial.name || '', style: { flex: '1', minWidth: '200px' } });
  const emoji = h('input.input', { value: initial.emoji || '✅', maxLength: 4, style: { width: '56px', textAlign: 'center' }, title: 'Эмодзи' });
  const time = h('input.input', { type: 'time', value: initial.reminder || '', title: 'Напоминание (необязательно)' });
  let color = initial.color || COLORS[0];
  const swatches = h('div.row', { style: { gap: '4px' } }, COLORS.map((c) => {
    const b = h('button', {
      title: c,
      style: { width: '20px', height: '20px', borderRadius: '50%', border: c === color ? '2px solid var(--text)' : '2px solid transparent', background: c, cursor: 'pointer' },
      onclick: (e) => {
        e.preventDefault();
        color = c;
        for (const s of swatches.children) s.style.borderColor = 'transparent';
        b.style.borderColor = 'var(--text)';
      },
    });
    return b;
  }));
  const submit = async () => {
    await onSubmit({ name: name.value, emoji: emoji.value || '✅', reminder: time.value, color });
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  return h('div.row', { style: { flexWrap: 'wrap' } }, emoji, name, h('span.sub', '⏰'), time, swatches,
    h('button.btn.primary', { onclick: submit }, submitLabel));
}

function habitCard(hb) {
  if (editing === hb.id) {
    return h('div.card', habitForm(hb, async (v) => {
      data = await call('habits', 'update', hb.id, v);
      editing = null;
      render();
    }, 'Сохранить'), h('button.btn.small', { style: { marginTop: '8px' }, onclick: () => { editing = null; render(); } }, 'Отмена'));
  }
  const check = h('button', {
    title: hb.doneToday ? 'Снять отметку за сегодня' : 'Отметить выполнение сегодня',
    onclick: async () => { data = await call('habits', 'toggle', hb.id); render(); },
    style: { width: '44px', height: '44px', borderRadius: '12px', cursor: 'pointer', fontSize: '20px', flex: 'none',
      border: `2px solid ${hb.color}`, background: hb.doneToday ? hb.color : 'transparent', color: '#fff' },
  }, hb.doneToday ? '✓' : '');
  const days = h('div.row', { style: { gap: '4px' } }, hb.last7.map((d) => {
    const wd = WEEKDAYS[(parseDay(d.date).getDay() + 6) % 7];
    return h('button', {
      title: `${d.date} — нажмите, чтобы изменить`,
      onclick: async () => { data = await call('habits', 'toggle', hb.id, d.date); render(); },
      style: { width: '30px', height: '30px', borderRadius: '8px', border: '1px solid var(--border)', cursor: 'pointer', fontSize: '10px',
        background: d.done ? hb.color : 'var(--panel-2)', color: d.done ? '#fff' : 'var(--muted)' },
    }, wd);
  }));
  return h('div.card', { style: { borderLeft: `4px solid ${hb.color}` } },
    h('div.row', { style: { flexWrap: 'wrap' } },
      check,
      h('div.grow',
        h('div', { style: { fontWeight: 600, fontSize: '15px' } }, `${hb.emoji} ${hb.name}`),
        h('div.sub', `🔥 ${hb.streak} дн. подряд · рекорд ${hb.best} · всего ${hb.total}${hb.reminder ? ` · ⏰ ${hb.reminder}` : ''}`)),
      days,
      h('button.btn.small', { onclick: () => { editing = hb.id; render(); } }, 'Изменить'),
      h('button.btn.small', {
        onclick: async () => {
          if (!confirm(`Убрать «${hb.name}» в архив? Отметки сохранятся, привычку можно вернуть.`)) return;
          data = await call('habits', 'archive', hb.id, true);
          render();
        },
      }, 'В архив')));
}

function heatmap(map) {
  // Выравниваем начало по понедельнику, колонки — недели.
  const first = parseDay(map[0].date);
  const pad = (first.getDay() + 6) % 7;
  const cells = [...Array(pad).fill(null), ...map];
  const grid = h('div', { style: { display: 'grid', gridTemplateRows: 'repeat(7, 12px)', gridAutoFlow: 'column', gridAutoColumns: '12px', gap: '3px', overflowX: 'auto', paddingBottom: '4px' } });
  for (const c of cells) {
    if (!c) {
      grid.append(h('div'));
      continue;
    }
    const level = c.total ? Math.ceil(c.ratio * 4) : 0;
    grid.append(h('div', {
      title: `${c.date}: ${c.done}/${c.total}`,
      style: { borderRadius: '3px', background: level ? `color-mix(in srgb, var(--ok) ${25 + level * 18}%, transparent)` : 'var(--heat-0)' },
    }));
  }
  const legend = h('div.row.sub', { style: { fontSize: '11px', gap: '4px', marginTop: '6px', justifyContent: 'flex-end' } }, 'меньше',
    [0, 1, 2, 3, 4].map((l) => h('div', { style: { width: '12px', height: '12px', borderRadius: '3px', background: l ? `color-mix(in srgb, var(--ok) ${25 + l * 18}%, transparent)` : 'var(--heat-0)' } })), 'больше');
  return h('div.card', h('h2', 'Календарь за год'), grid, legend);
}

async function archivedCard() {
  const list = await call('habits', 'archived');
  if (!list.length) return null;
  return h('div.card', h('h2', 'Архив'), h('div.list', list.map((a) => h('div.list-item',
    h('div.grow', `${a.emoji} ${a.name}`),
    h('button.btn.small', { onclick: async () => { data = await call('habits', 'archive', a.id, false); render(); } }, 'Вернуть')))));
}

async function render() {
  const s = data.stats;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Привычки'), h('span.sub', new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }))),
    h('div.card', { style: { marginBottom: '16px' } }, habitForm({}, async (v) => {
      data = await call('habits', 'add', v);
      toast('Привычка добавлена');
      render();
    }, 'Добавить')),
    h('div.grid', { style: { marginBottom: '16px', gap: '10px' } },
      data.habits.length ? data.habits.map(habitCard) : h('div.empty', 'Добавьте первую привычку — отмечайте её каждый день и растите цепочку 🔥')),
    h('div.grid.cols-3', { style: { marginBottom: '16px' } },
      h('div.card', h('div.sub', 'Сегодня выполнено'), h('div.stat', `${data.habits.filter((x) => x.doneToday).length}/${data.habits.length}`)),
      h('div.card', h('div.sub', 'Лучшая цепочка'), h('div.stat', `${s.best} дн.`)),
      h('div.card', h('div.sub', 'Всего отметок'), h('div.stat', String(s.total))),
      h('div.card', h('div.sub', 'Идеальных дней'), h('div.stat', String(s.perfectDays)))),
    h('div.grid', { style: { gap: '16px' } },
      heatmap(data.heatmap),
      h('div.card', h('h2', 'Достижения'), h('div.grid.cols-3', { style: { gap: '10px' } }, data.achievements.map((a) =>
        h('div.row', { style: { opacity: a.unlocked ? 1 : 0.4, padding: '8px', borderRadius: '10px', background: 'var(--panel-2)' } },
          h('div', { style: { fontSize: '26px', filter: a.unlocked ? '' : 'grayscale(1)' } }, a.icon),
          h('div', h('div', { style: { fontWeight: 600 } }, a.name), h('div.sub', a.desc)))))),
      await archivedCard()),
  );
}

export default {
  async mount(el) {
    root = el;
    editing = null;
    data = await call('habits', 'overview');
    await render();
  },
};
