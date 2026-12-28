// Раздел «Моменты»: ролики NVIDIA на отдельном диске, избранное, удаление, на телефон; страж места на дисках.
import { h, call, toast, icon, fmtTime } from '../../renderer/util.js';

let root = null;
let ov = null;
let caches = null;
let filter = 'all';
const picked = new Set();

const gb = (b) => `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} ГБ`;
const mb = (b) => (b >= 1024 ** 3 ? gb(b) : `${Math.max(1, Math.round(b / 1024 ** 2))} МБ`);
const save = async (p) => { await window.api.invoke('settings:update', { moments: p }); toast('Сохранено'); render(); };

function drivesCard() {
  const s = ov.settings;
  return h('div.card',
    h('h2', 'Место на дисках'),
    ...ov.drives.map((d) => {
      const used = 1 - d.free / d.total;
      const low = d.letter === 'C' && d.free < s.minFreeGB * 1024 ** 3;
      return h('div', { style: { margin: '8px 0' } },
        h('div.row.between', h('b', `${d.letter}:`), h('span', { style: { color: low ? 'var(--danger)' : '' } }, `свободно ${gb(d.free)} из ${gb(d.total)}`)),
        h('div.bar', h('i', { style: { width: `${Math.round(used * 100)}%`, background: used > 0.92 ? 'var(--danger)' : 'var(--accent)' } })));
    }),
    h('div.setting', h('div', h('div.label', 'Страж диска C:'), h('div.sub', `Предупредить, когда свободно меньше ${s.minFreeGB} ГБ, и сразу унести ролики`)),
      h('input.input', { type: 'number', min: 2, max: 200, value: s.minFreeGB, style: { width: '80px' }, onchange: (e) => save({ minFreeGB: Math.max(2, Math.min(200, Number(e.target.value) || 10)) }) })),
    h('div', { style: { marginTop: '10px' } },
      h('div.row.between', h('b', 'Безопасная очистка'), h('button.btn.small', { onclick: async () => { caches = await call('moments', 'caches'); render(); } }, caches ? 'Пересчитать' : 'Посчитать')),
      caches ? h('div.list', { style: { marginTop: '6px' } }, caches.map((c) => h('div.list-item',
        h('div.grow', c.title), h('span.sub', mb(c.bytes)),
        h('button.btn.small', {
          disabled: !c.bytes,
          onclick: async (e) => {
            e.target.disabled = true;
            const freed = await call('moments', 'cleanCaches', [c.id]);
            toast(`Освобождено ${mb(freed)}`);
            caches = await call('moments', 'caches');
            render();
          },
        }, 'Очистить')))) : h('div.sub', 'Временные файлы, кэш npm и сборщика — программы скачают их заново при необходимости. Ролики не трогаются.')));
}

function settingsCard() {
  const s = ov.settings;
  const last = ov.lastMove;
  return h('div.card',
    h('h2', 'Перенос роликов'),
    h('div.sub', 'NVIDIA сохраняет «Моменты» во временную папку на C:. DeskPilot каждые 2 минуты переносит готовые ролики сюда:'),
    h('div.row', { style: { margin: '8px 0' } },
      h('input.input.grow', { value: s.target, placeholder: 'Например, D:\\Highlights', onchange: (e) => save({ target: e.target.value.trim() }) }),
      h('button.btn', { disabled: !s.target, title: s.target ? '' : 'Сначала укажите папку', onclick: async () => { const r = await call('moments', 'moveNow'); toast(r.count ? `Перенесено: ${r.count}` : 'Новых готовых роликов нет'); render(); } }, 'Перенести сейчас')),
    h('div.setting', h('div', h('div.label', 'Переносить автоматически')), h('input', { type: 'checkbox', checked: s.autoMove, onchange: (e) => save({ autoMove: e.target.checked }) })),
    h('div.setting', h('div', h('div.label', 'Лимит папки, ГБ'), h('div.sub', 'Сверх лимита — подсказка удалить самые старые (избранное не трогается)')),
      h('input.input', { type: 'number', min: 5, max: 5000, value: s.limitGB, style: { width: '90px' }, onchange: (e) => save({ limitGB: Math.max(5, Number(e.target.value) || 150) }) })),
    h('div.sub', { style: { fontSize: '12px' } }, `Источники: ${ov.sources.join('; ') || 'папка NVIDIA пока не найдена'}`),
    last ? h('div.sub', { style: { fontSize: '12px', marginTop: '4px' } }, `Последний перенос: ${fmtTime(last.ts)} — ${last.count} шт., ${mb(last.bytes)}${last.errors.length ? `, ошибок ${last.errors.length}` : ''}`) : null,
    h('div.sub', { style: { fontSize: '12px', marginTop: '8px' } }, 'Совет: в NVIDIA App → Настройки → Запись укажите эту же папку — тогда ролики сразу будут писаться туда.'));
}

function clipsCard() {
  const list = ov.clips.filter((c) => filter === 'all' || (filter === 'fav' ? c.fav : c.video === (filter === 'video')));
  const sel = [...picked];
  const over = ov.total > ov.settings.limitGB * 1024 ** 3;
  return h('div.card', { style: { gridColumn: '1 / -1' } },
    h('div.row.between', { style: { flexWrap: 'wrap', gap: '8px' } },
      h('h2', { style: { margin: 0 } }, `Ролики: ${ov.count} · ${gb(ov.total)}`),
      h('div.row', { style: { flexWrap: 'wrap' } },
        ...[['all', 'Все'], ['video', 'Видео'], ['fav', '★ Избранное']].map(([k, t]) => h('button.btn.small' + (filter === k ? '.primary' : ''), { onclick: () => { filter = k; render(); } }, t)),
        sel.length ? h('button.btn.small', { onclick: async () => { await call('moments', 'sendToPhone', sel); toast('Добавлено на страницу телефона'); } }, `На телефон (${sel.length})`) : null,
        sel.length ? h('button.btn.small', { onclick: async () => { const n = await call('moments', 'trash', sel); picked.clear(); toast(`В корзину: ${n}`); render(); } }, `В корзину (${sel.length})`) : null,
        filter === 'all' && list.length ? h('button.btn.small.danger', {
          onclick: async () => {
            const favCount = list.filter((c) => c.fav).length;
            const bytes = list.reduce((s, c) => s + c.size, 0);
            const text = favCount
              ? `Отправить в корзину все ролики (${list.length} шт., ${gb(bytes)})? Избранное (${favCount}) не тронем.`
              : `Отправить в корзину все ролики (${list.length} шт., ${gb(bytes)})?`;
            if (!confirm(text)) return;
            const r = await call('moments', 'trashAll');
            picked.clear();
            toast(r.n ? `В корзину: ${r.n} (${gb(r.bytes)})` : 'Удалять нечего — всё в избранном');
            render();
          },
        }, 'Удалить все') : null,
        over ? h('button.btn.small', {
          onclick: async () => {
            const old = await call('moments', 'overLimit');
            if (!old.length) return toast('Всё лишнее — в избранном');
            if (!confirm(`Отправить в корзину ${old.length} самых старых роликов (${mb(old.reduce((s, c) => s + c.size, 0))}), чтобы уложиться в лимит?`)) return;
            await call('moments', 'trash', old.map((c) => c.rel));
            render();
          },
        }, 'Сверх лимита → в корзину') : null)),
    over ? h('div', { style: { color: 'var(--warn)', margin: '6px 0' } }, `Папка больше лимита ${ov.settings.limitGB} ГБ.`) : null,
    list.length ? h('div.list', { style: { marginTop: '8px' } }, list.map((c) => h('div.list-item',
      h('input', { type: 'checkbox', checked: picked.has(c.rel), onchange: (e) => { if (e.target.checked) picked.add(c.rel); else picked.delete(c.rel); render(); } }),
      h('button.icon-btn', { title: c.fav ? 'Убрать из избранного' : 'В избранное', style: { color: c.fav ? 'var(--warn)' : '' }, onclick: async () => { await call('moments', 'favorite', c.rel, !c.fav); render(); } }, c.fav ? '★' : '☆'),
      h('div.grow', { style: { minWidth: 0 } },
        h('div.ellipsis', c.name),
        h('div.sub', { style: { fontSize: '12px' } }, `${c.game ? c.game + ' · ' : ''}${fmtTime(c.mtime)} · ${mb(c.size)}`)),
      h('button.btn.small', { onclick: () => call('moments', 'open', c.rel) }, '▶ Открыть'),
      h('button.icon-btn', { title: 'Показать в папке', onclick: () => call('moments', 'reveal', c.rel) }, icon('folder')))))
      : h('div.empty', 'Роликов пока нет'));
}

async function render() {
  if (!root) return;
  ov = await call('moments', 'overview');
  if (!root) return;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Моменты'), h('span.sub', 'Ролики NVIDIA из игр и место на дисках')),
    h('div.grid.cols-2', { style: { marginBottom: '16px' } }, settingsCard(), drivesCard()),
    clipsCard());
}

export default {
  async mount(el) {
    root = el;
    await render();
  },
  onEvent(type) {
    if (type === 'state') render();
  },
  unmount() {
    root = null;
  },
};
