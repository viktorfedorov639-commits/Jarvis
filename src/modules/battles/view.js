// Раздел «Журнал боёв»: текущий бой, итоги за сегодня/неделю/всё время, статистика по технике, список боёв.
import { h, call, toast, fmtTime, fmtDur } from '../../renderer/util.js';

let root = null;
let period = 'week';

function stats(s) {
  const t = s.total;
  const kd = t.deaths ? (t.kills / t.deaths).toFixed(2) : t.kills ? '∞' : '—';
  return h('div',
    h('div.row', { style: { gap: '18px', flexWrap: 'wrap', marginBottom: '10px' } },
      ...[['Боёв', t.battles], ['Уничтожено', t.kills], ['Погиб', t.deaths], ['У/С', kd], ['В боях', fmtDur(t.ms)]].map(([k, v]) =>
        h('div', h('div.sub', { style: { fontSize: '12px' } }, k), h('div', { style: { fontSize: '22px', fontWeight: 700 } }, String(v))))),
    s.vehicles.length ? h('table.table', { style: { width: '100%' } },
      h('thead', h('tr', ...['Техника', 'Боёв', 'Уничтожено', 'Погиб', 'Время'].map((x) => h('th', { style: { textAlign: 'left' } }, x)))),
      h('tbody', ...s.vehicles.slice(0, 30).map((v) => h('tr', h('td', v.vehicle), h('td', v.battles), h('td', v.kills), h('td', v.deaths), h('td', fmtDur(v.ms))))))
      : h('div.empty', 'Боёв за этот период нет'));
}

async function render() {
  if (!root) return;
  const o = await call('battles', 'overview');
  if (!root) return;
  const nick = h('input.input', { value: o.nick || '', placeholder: 'ваш ник в игре', style: { width: '200px' } });
  const cur = o.current;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Журнал боёв'), h('span.chip', o.game ? '🎮 War Thunder запущен' : 'игра не запущена')),
    o.nick ? null : h('div.card', { style: { marginBottom: '16px', borderColor: 'var(--warn)' } },
      h('b', 'Укажите ник'), h('div.sub', 'Уничтожения и гибели считаются по сообщениям боя с вашим ником. Без ника журнал записывает только бои, технику и время.')),
    cur ? h('div.card', { style: { marginBottom: '16px', borderColor: 'var(--accent)' } },
      h('h2', `Идёт бой · ${fmtDur(Date.now() - cur.start)} · ${cur.vehicles.join(', ') || 'техника определяется'}`),
      h('div', `Уничтожено: ${cur.kills} · погиб: ${cur.deaths}`),
      cur.log.length ? h('div.sub', { style: { fontSize: '12px', marginTop: '6px' } }, cur.log.slice(-5).join(' · ')) : null) : null,
    h('div.card', { style: { marginBottom: '16px' } },
      h('div.row.between', { style: { flexWrap: 'wrap', gap: '8px' } },
        h('h2', { style: { margin: 0 } }, 'Итоги'),
        h('div.row', ...[['today', 'Сегодня'], ['week', 'Неделя'], ['all', 'Всё время']].map(([k, t]) => h('button.btn.small' + (period === k ? '.primary' : ''), { onclick: () => { period = k; render(); } }, t)))),
      h('div', { style: { marginTop: '10px' } }, stats(o[period]))),
    h('div.grid.cols-2',
      h('div.card',
        h('h2', 'Настройки'),
        h('div.setting', h('div', h('div.label', 'Ник в игре'), h('div.sub', 'Как он виден в сообщениях боя')),
          h('div.row', nick, h('button.btn', { onclick: async () => { await window.api.invoke('settings:update', { battles: { nick: nick.value.trim() } }); toast('Сохранено'); render(); } }, 'Сохранить'))),
        h('div.sub', { style: { fontSize: '12px', marginTop: '8px' } }, 'Данные берутся из встроенной телеметрии игры (127.0.0.1:8111) — только на этом компьютере. Спросите Jarvis: «как я сыграл сегодня на Су-27?».')),
      h('div.card',
        h('h2', 'Последние бои'),
        o.battles.length ? h('div.list', o.battles.slice(0, 40).map((b) => h('div.list-item',
          h('div.grow', h('b', b.vehicles.join(', ') || '?'), h('div.sub', { style: { fontSize: '12px' } }, `${fmtTime(b.start)} · ${fmtDur(b.end - b.start)} · уничтожено ${b.kills}, погиб ${b.deaths}`)),
          h('button.icon-btn', { title: 'Удалить', onclick: async () => { await call('battles', 'remove', b.id); render(); } }, '✕'))))
          : h('div.empty', 'Боёв ещё не было'))));
}

export default {
  async mount(el) { root = el; await render(); },
  onEvent(type) { if (type === 'state') render(); },
  unmount() { root = null; },
};
