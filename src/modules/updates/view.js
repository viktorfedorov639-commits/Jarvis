// Раздел «Обновления»: список программ с новыми версиями (winget), обновить одну или все.
import { h, call, toast, fmtTime } from '../../renderer/util.js';

let root = null;

async function act(method, ...args) {
  try {
    const r = await call('updates', method, ...args);
    if (r && r.text) toast(r.text, r.ok ? undefined : 'error');
  } catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, ''), 'error');
  }
  render();
}

async function render() {
  if (!root) return;
  const o = await call('updates', 'overview');
  if (!root) return;
  const busy = o.busy;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Обновления'),
      o.checkedAt ? h('span.sub', `проверено ${fmtTime(o.checkedAt)}`) : null,
      h('button.btn', { disabled: !!busy, onclick: () => act('check') }, busy === 'check' ? 'Проверяю…' : 'Проверить'),
      o.list && o.list.length ? h('button.btn.primary', { disabled: !!busy, onclick: () => { if (confirm(`Обновить все программы (${o.list.length})? Некоторые попросят разрешение администратора.`)) act('upgradeAll'); } }, 'Обновить всё') : null),
    h('div.card',
      !o.list ? h('div.empty', 'Нажмите «Проверить» — winget сверит установленные программы с каталогом (около минуты).')
        : !o.list.length ? h('div.empty', 'Все программы актуальны 👍')
          : h('table.table',
            h('thead', h('tr', ...['Программа', 'Сейчас', 'Новая', ''].map((x) => h('th', x)))),
            h('tbody', ...o.list.map((p) => {
              const r = o.results[p.id];
              return h('tr',
                h('td', h('div', p.name), h('div.sub', { style: { fontSize: '12px' } }, p.id), r && !r.ok ? h('div', { style: { color: 'var(--danger)', fontSize: '12px' } }, r.text) : null),
                h('td', p.version), h('td', h('b', p.available)),
                h('td', { style: { textAlign: 'right' } }, h('button.btn.small', { disabled: !!busy, onclick: () => act('upgrade', p.id) }, busy === p.id ? 'Обновляю…' : 'Обновить')));
            }))),
      h('div.sub', { style: { fontSize: '12px', marginTop: '10px' } },
        'Обновляет встроенный в Windows winget, тихо и без лишних окон. Программам, установленным для всех пользователей, Windows покажет запрос администратора. Отката у winget нет: если обновление не удалось, остаётся прежняя версия. Перед обновлением закройте программу.')));
}

export default {
  async mount(el) { root = el; await render(); },
  onEvent(type) { if (type === 'state') render(); },
  unmount() { root = null; },
};
