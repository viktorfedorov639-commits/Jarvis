// Окно лаунчера: поиск по мере набора, выбор стрелками, предпросмотр файлов.
import { h, fmtBytes } from './util.js';

const q = document.getElementById('q');
const box = document.getElementById('items');
const pv = document.getElementById('pv');
const ICON = { app: '🚀', file: '📄', folder: '📁', section: '🧭', action: '⚡', calc: '🧮', clip: '📋', web: '🌐' };
let items = [];
let sel = 0;
let seq = 0;
let pvTimer = null;

async function applyTheme() {
  const s = await window.api.invoke('settings:get');
  const dark = s.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : s.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

function draw() {
  box.replaceChildren(...items.map((it, i) => h('div.it' + (i === sel ? '.sel' : ''), {
    onclick: () => run(i),
    onmousemove: () => { if (sel !== i) { sel = i; draw(); } },
  }, h('span.ic', ICON[it.kind] || '•'), h('div', { style: { minWidth: 0 } }, h('div.t', it.title), it.subtitle && h('div.s', it.subtitle)))));
  if (!items.length && q.value.trim()) box.replaceChildren(h('div.empty', 'Ничего не найдено'));
  box.children[sel]?.scrollIntoView({ block: 'nearest' });
  schedulePreview();
}

function schedulePreview() {
  clearTimeout(pvTimer);
  const it = items[sel];
  if (!it || (it.kind !== 'file' && it.kind !== 'folder')) { pv.className = 'pv'; return; }
  pvTimer = setTimeout(async () => {
    const p = await window.api.mod('launcher', 'preview', it.path);
    if (items[sel] !== it) return;
    const when = p.mtime ? new Date(p.mtime).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    pv.replaceChildren(...[
      p.image ? h('img', { src: p.image, alt: '' }) : null,
      h('div', { style: { fontWeight: 600, wordBreak: 'break-all', marginBottom: '4px' } }, it.title),
      h('div.sub', p.error || `${p.dir ? 'Папка' : fmtBytes(p.size)} · ${when}`),
      p.text ? h('pre', { style: { marginTop: '8px' } }, p.text) : null,
      p.list ? h('pre', { style: { marginTop: '8px' } }, p.list.join('\n')) : null].filter(Boolean));
    pv.className = 'pv on';
  }, 120);
}

async function load() {
  const my = ++seq;
  const res = await window.api.mod('launcher', 'search', q.value);
  if (my !== seq) return; // пришёл ответ на старый запрос
  items = res;
  sel = 0;
  draw();
}

function run(i, mode = 'open') {
  const it = items[i];
  if (it) window.api.mod('launcher', 'run', it, mode);
}

let t;
q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 60); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return window.api.mod('launcher', 'hide');
  if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
  if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
  if (e.key === 'Enter') run(sel, e.ctrlKey ? 'reveal' : 'open');
  if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') { e.preventDefault(); run(sel, 'copy'); }
});

window.api.on('popup:data', (d) => {
  if (d.open) {
    q.value = '';
    sel = 0;
    applyTheme();
    q.focus();
    load();
  }
});

applyTheme();
load();
