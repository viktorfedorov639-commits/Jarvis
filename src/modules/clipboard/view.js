// Интерфейс буфера обмена: избранное (свои фрагменты, порядок, Ctrl+Alt+1…9), история, поиск, фильтры.
import { h, icon, call, toast, debounce } from '../../renderer/util.js';
import { preview, meta } from './view-item.js';

let root = null;
let listEl = null;
let query = '';
let filter = 'all';
let settings = null;
let editing = null; // id записи в режиме правки или 'new' — новый фрагмент

const btn = (title, name, onclick, extra = {}) => h('button.icon-btn', { title, onclick, ...extra }, icon(name));

async function run(fn) {
  try {
    await fn();
  } catch (e) {
    toast(e.message || String(e), 'error');
  }
  refresh();
}

// Форма правки: название + текст. Для картинки — только название.
function editor(it) {
  const title = h('input.input', { placeholder: 'Название (необязательно), например «Реквизиты»', value: it ? it.title || '' : '', maxLength: 80 });
  const isImg = it && it.type === 'image';
  const text = isImg ? null : h('textarea.input', {
    rows: 5, placeholder: 'Текст фрагмента', value: it ? it.text : '',
    style: { width: '100%', resize: 'vertical', fontFamily: 'inherit', marginTop: '8px' },
  });
  const save = () => run(async () => {
    if (!it) {
      await call('clipboard', 'addSnippet', { title: title.value, text: text.value });
      toast('Добавлено в избранное');
    } else {
      if (text && text.value !== it.text) await call('clipboard', 'edit', it.id, text.value);
      if (title.value.trim() !== (it.title || '')) await call('clipboard', 'rename', it.id, title.value);
    }
    editing = null;
  });
  const form = h('div.card', { style: { padding: '12px 14px', boxShadow: 'inset 3px 0 0 var(--accent)' } },
    title, text,
    h('div.row', { style: { marginTop: '10px', gap: '8px' } },
      h('button.btn.primary', { onclick: save }, 'Сохранить'),
      h('button.btn', { onclick: () => { editing = null; refresh(); } }, 'Отмена'),
      h('span.sub', { style: { fontSize: '12px' } }, 'Ctrl+Enter — сохранить')));
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') { editing = null; refresh(); }
  });
  setTimeout(() => (text || title).focus(), 0);
  return form;
}

function card(it, favIndex, favCount) {
  if (editing === it.id) return editor(it);
  const fav = favIndex >= 0;
  const head = fav && h('div.row', { style: { gap: '8px', marginBottom: '6px' } },
    favIndex < 9 && h('span.chip', { title: `Ctrl+Alt+${favIndex + 1} — вставить в текущее окно` }, `Ctrl+Alt+${favIndex + 1}`),
    it.title && h('b', it.title));
  return h('div.card', { style: { padding: '12px 14px' } },
    h('div.row', { style: { alignItems: 'flex-start' } },
      h('div.grow', head, preview(it, fav ? 3 : 4), h('div', { style: { marginTop: '6px' } }, meta(it))),
      h('div.row', { style: { gap: '2px' } },
        fav && btn('Выше', 'up', () => run(() => call('clipboard', 'move', it.id, -1)), { disabled: favIndex === 0 }),
        fav && btn('Ниже', 'down', () => run(() => call('clipboard', 'move', it.id, 1)), { disabled: favIndex === favCount - 1 }),
        btn('Копировать', 'copy', async () => { await call('clipboard', 'copy', it.id); toast('Скопировано'); }),
        fav && btn('Изменить', 'edit', () => { editing = it.id; refresh(); }),
        btn(it.pinned ? 'Убрать из избранного' : 'В избранное', 'pin',
          () => run(() => call('clipboard', 'pin', it.id, !it.pinned)), { style: { color: it.pinned ? 'var(--warn)' : '' } }),
        btn('Удалить запись', 'trash', () => run(async () => {
          if (it.pinned && !confirm('Удалить запись из избранного?')) return;
          await call('clipboard', 'remove', it.id);
        })))));
}

async function refresh() {
  if (!listEl) return;
  let items = await call('clipboard', 'list', { query, limit: 500 });
  if (filter === 'pinned') items = items.filter((i) => i.pinned);
  else if (filter !== 'all') items = items.filter((i) => i.type === filter);
  const favs = items.filter((i) => i.pinned);
  const rest = items.filter((i) => !i.pinned);
  // Номер Ctrl+Alt+N — позиция во всём избранном, а не в отфильтрованном списке.
  const allFav = (query || filter !== 'all' && filter !== 'pinned') ? await call('clipboard', 'favorites') : favs;
  const pos = new Map(allFav.map((it, i) => [it.id, i]));

  const out = [];
  if (editing === 'new') out.push(editor(null));
  if (favs.length) {
    out.push(h('div.sub', { style: { margin: '4px 0 -2px', fontWeight: 600 } }, `Избранное · ${allFav.length}`));
    out.push(...favs.map((it) => card(it, pos.get(it.id) ?? -1, allFav.length)));
  }
  if (rest.length) {
    if (favs.length) out.push(h('div.sub', { style: { margin: '10px 0 -2px', fontWeight: 600 } }, 'История'));
    out.push(...rest.map((it) => card(it, -1, 0)));
  }
  if (!out.length) {
    out.push(h('div.empty', query ? 'Ничего не найдено'
      : filter === 'pinned' ? 'Избранное пусто — нажмите «Добавить фрагмент» или булавку у записи' : 'История пуста — скопируйте что-нибудь'));
  }
  listEl.replaceChildren(...out);
}

export default {
  async mount(el, ctx) {
    root = el;
    settings = ctx.settings;
    editing = null;
    const search = h('input.input', { placeholder: 'Поиск по истории и избранному…', style: { width: '280px' }, value: query });
    search.addEventListener('input', debounce(() => { query = search.value; refresh(); }, 150));
    const tabs = h('div.tabs', [['all', 'Все'], ['pinned', 'Избранное'], ['text', 'Текст'], ['link', 'Ссылки'], ['image', 'Картинки']]
      .map(([id, label]) => h('button', {
        className: filter === id ? 'active' : '',
        onclick: (e) => {
          filter = id;
          for (const b of tabs.children) b.classList.remove('active');
          e.currentTarget.classList.add('active');
          refresh();
        },
      }, label)));
    listEl = h('div.grid', { style: { gap: '10px' } });
    const favHint = settings.clipboard.favHotkeys !== false
      ? 'Первые 9 записей избранного вставляются сразу в любое окно: Ctrl+Alt+1…9. '
      : '';
    root.append(
      h('div.page-head',
        h('h1', 'Буфер обмена'),
        h('span.chip', `Вызов: ${settings.clipboard.hotkey}`),
        h('button.btn', { onclick: () => { editing = 'new'; refresh(); } }, icon('plus'), ' Добавить фрагмент'),
        h('button.btn.danger', {
          onclick: async () => {
            if (!confirm('Очистить историю? Избранное останется.')) return;
            const n = await call('clipboard', 'clear', { keepPinned: true });
            toast(`Удалено записей: ${n}`);
            refresh();
          },
        }, 'Очистить историю')),
      h('div.row', { style: { marginBottom: '14px', flexWrap: 'wrap' } }, search, tabs),
      h('div.sub', { style: { marginBottom: '12px' } },
        favHint + 'Избранное не удаляется автоочисткой. Дубли поднимаются наверх, старые записи истории удаляются по настройкам.'),
      listEl);
    await refresh();
  },
  onEvent(type) {
    // Пока открыта форма правки, не перерисовываем — иначе потеряется набранный текст.
    if (type === 'changed' && listEl && !editing) refresh();
  },
  unmount() {
    listEl = null;
    editing = null;
  },
};
