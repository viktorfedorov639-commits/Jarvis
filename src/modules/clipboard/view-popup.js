// Всплывающее окно истории (горячая клавиша): поиск и вставка в предыдущее окно.
import { h, debounce } from '../../renderer/util.js';
import { preview, meta } from './view-item.js';

const q = document.getElementById('q');
const box = document.getElementById('items');
let items = [];
let sel = 0;

async function applyTheme() {
  const s = await window.api.invoke('settings:get');
  const dark = s.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : s.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

function draw() {
  if (!items.length) {
    box.replaceChildren(h('div.empty', 'Пусто'));
    return;
  }
  box.replaceChildren(...items.map((it, i) => h('div.it' + (i === sel ? '.sel' : ''), {
    onclick: () => choose(i),
    onmousemove: () => { if (sel !== i) { sel = i; draw(); } },
  }, preview(it, 2), h('div', { style: { marginTop: '4px' } }, meta(it)))));
  box.children[sel]?.scrollIntoView({ block: 'nearest' });
}

async function load() {
  items = await window.api.mod('clipboard', 'list', { query: q.value, limit: 100 });
  sel = Math.min(sel, Math.max(0, items.length - 1));
  draw();
}

function choose(i) {
  const it = items[i];
  if (it) window.api.mod('clipboard', 'pasteItem', it.id);
}

q.addEventListener('input', debounce(() => { sel = 0; load(); }, 100));
document.addEventListener('keydown', async (e) => {
  if (e.key === 'Escape') return window.api.mod('clipboard', 'hidePopup');
  if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
  if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
  if (e.key === 'Enter') choose(sel);
  if (e.ctrlKey && e.code === 'KeyP' && items[sel]) {
    e.preventDefault();
    await window.api.mod('clipboard', 'pin', items[sel].id, !items[sel].pinned);
    load();
  }
});

window.api.on('popup:data', (d) => {
  if (d.focus) {
    q.value = '';
    sel = 0;
    applyTheme();
    q.focus();
  }
  load();
});

applyTheme();
load();
