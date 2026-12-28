// Интерфейс визуализатора диска: выбор диска/папки, прогресс, treemap, топ тяжёлых, корзина.
import { h, call, toast, fmtBytes, icon } from '../../renderer/util.js';
import { squarify } from './view-treemap.js';
import { cleanCard, cleanEvent, cleanReset } from './view-clean.js';

const PALETTE = ['#4f8cff', '#22c39a', '#b46cff', '#ffb547', '#ff6fa8', '#ff7a59', '#3fc1d9', '#9bd14a', '#e2483d', '#8f7bff'];
let root = null;
let current = null; // путь, который показываем
let rootPath = null;
let selected = null;
let topTab = 'folders';
let progressEl = null;
let resizeObs = null;

function colorFor(i) {
  return PALETTE[i % PALETTE.length];
}

function pathParts(p) {
  const rel = p.slice(rootPath.length).split('\\').filter(Boolean);
  const crumbs = [{ name: rootPath, path: rootPath }];
  let acc = rootPath;
  for (const part of rel) {
    acc = acc.endsWith('\\') ? acc + part : acc + '\\' + part;
    crumbs.push({ name: part, path: acc });
  }
  return crumbs;
}

function actions(item) {
  if (!item || !item.path) return h('div.sub', 'Выберите блок на карте или строку в списке');
  return h('div',
    h('div', { style: { fontWeight: 600, wordBreak: 'break-all' } }, item.path),
    h('div.sub', `${fmtBytes(item.size)}${item.files ? ` · файлов: ${item.files.toLocaleString('ru-RU')}` : ''}`),
    h('div.row', { style: { marginTop: '10px', flexWrap: 'wrap' } },
      item.dir && h('button.btn', { onclick: () => open(item.path) }, 'Открыть на карте'),
      h('button.btn', { onclick: () => call('disk', 'reveal', item.path) }, icon('folder'), ' Показать в проводнике'),
      h('button.btn.danger', {
        onclick: async () => {
          const ok = await call('disk', 'trash', item.path);
          if (ok) {
            toast('Перемещено в корзину');
            selected = null;
            renderResult();
          }
        },
      }, icon('trash'), ' В корзину…')));
}

function drawMap(box, node) {
  const W = box.clientWidth;
  const H = box.clientHeight;
  box.replaceChildren();
  const rects = squarify(node.children, 0, 0, W, H);
  rects.forEach((r, i) => {
    const it = r.item;
    const color = it.group ? '#5d6577' : colorFor(i);
    const el = h('div', {
      title: `${it.name}\n${fmtBytes(it.size)}`,
      style: { position: 'absolute', left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', padding: '1px' },
      onclick: (e) => {
        e.stopPropagation();
        selected = it;
        renderSide();
      },
      ondblclick: () => it.dir && open(it.path),
    });
    const inner = h('div', {
      style: { position: 'relative', width: '100%', height: '100%', borderRadius: '6px', overflow: 'hidden', cursor: 'pointer',
        background: `color-mix(in srgb, ${color} ${it.dir ? 55 : 80}%, var(--panel))`,
        outline: selected && selected.path === it.path ? '2px solid var(--text)' : 'none' },
    });
    // Вложенные блоки второго уровня для папок.
    if (it.dir && it.children && r.w > 60 && r.h > 50) {
      const sub = squarify(it.children, 0, 18, r.w - 2, r.h - 20);
      for (const s of sub) {
        inner.append(h('div', {
          title: `${s.item.name}\n${fmtBytes(s.item.size)}`,
          style: { position: 'absolute', left: s.x + 'px', top: s.y + 'px', width: Math.max(0, s.w - 1) + 'px', height: Math.max(0, s.h - 1) + 'px',
            background: `color-mix(in srgb, ${color} 85%, #000 ${s.item.dir ? 0 : 15}%)`, borderRadius: '3px' },
        }));
      }
    }
    if (r.w > 50 && r.h > 18) {
      inner.append(h('div', {
        style: { position: 'absolute', left: '5px', top: '2px', right: '5px', fontSize: '11px', color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,.6)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none' },
      }, `${it.name} · ${fmtBytes(it.size)}`));
    }
    el.append(inner);
    box.append(el);
  });
}

let sideEl = null;
function renderSide() {
  if (sideEl) sideEl.replaceChildren(h('h2', 'Выбрано'), actions(selected));
  const map = root.querySelector('#map');
  if (map && map._node) drawMap(map, map._node);
}

async function topCard() {
  const top = await call('disk', 'top');
  const list = topTab === 'folders' ? top.folders : top.files;
  const max = list[0]?.size || 1;
  const tabs = h('div.tabs', [['folders', 'Папки'], ['files', 'Файлы']].map(([id, label]) =>
    h('button', { className: topTab === id ? 'active' : '', onclick: () => { topTab = id; renderResult(); } }, label)));
  return h('div.card',
    h('div.row.between', { style: { marginBottom: '8px' } }, h('h2', { style: { margin: 0 } }, 'Самые тяжёлые'), tabs),
    h('div.list', { style: { maxHeight: '420px', overflow: 'auto' } }, list.map((it) => h('div.list-item', {
      style: { cursor: 'pointer' },
      onclick: () => { selected = { ...it, dir: topTab === 'folders' }; renderSide(); },
    },
    h('div.grow',
      h('div.row.between', h('span.ellipsis', { title: it.path }, it.path.slice(rootPath.length).replace(/^\\/, '') || it.path), h('span.sub', fmtBytes(it.size))),
      h('div.bar', h('i', { style: { width: (it.size / max) * 100 + '%' } })))))));
}

async function open(p) {
  current = p;
  selected = null;
  renderResult();
}

async function renderResult() {
  const node = await call('disk', 'node', current, 2);
  const crumbs = h('div.row', { style: { flexWrap: 'wrap', gap: '4px', marginBottom: '10px' } },
    pathParts(current).map((c, i, arr) => [
      h('button.btn.small', {
        disabled: i === arr.length - 1, title: c.path, onclick: () => open(c.path),
        style: { maxWidth: '360px', overflow: 'hidden', textOverflow: 'ellipsis', direction: i === 0 ? 'rtl' : 'ltr' },
      }, c.name),
      i < arr.length - 1 ? h('span.sub', '›') : null,
    ]));
  const map = h('div', { id: 'map', style: { position: 'relative', height: '460px', background: 'var(--panel-2)', borderRadius: '10px', overflow: 'hidden' } });
  map._node = node;
  sideEl = h('div.card', h('h2', 'Выбрано'), actions(selected));
  const body = root.querySelector('#result');
  body.replaceChildren(
    h('div.card', { style: { marginBottom: '16px' } },
      h('div.row.between', h('h2', { style: { margin: 0 } }, `Карта: ${fmtBytes(node.size)}`), h('span.sub', 'Клик — выбрать, двойной клик — открыть папку')),
      h('div', { style: { height: '10px' } }), crumbs, map),
    h('div.grid.cols-2', sideEl, await topCard()),
    cleanCard({ rootPath, onTrashed: () => { selected = null; renderResult(); } }));
  requestAnimationFrame(() => drawMap(map, node));
  if (resizeObs) resizeObs.disconnect();
  resizeObs = new ResizeObserver(() => drawMap(map, node));
  resizeObs.observe(map);
}

function progressView(p) {
  return h('div',
    h('div.row', h('div.stat', fmtBytes(p.bytes)), h('span.sub', `файлов: ${p.files.toLocaleString('ru-RU')} · папок: ${p.dirs.toLocaleString('ru-RU')}`)),
    h('div.sub.ellipsis', { style: { marginTop: '6px' } }, p.current || ''),
    h('button.btn', { style: { marginTop: '10px' }, onclick: () => call('disk', 'cancel') }, 'Остановить'));
}

async function startScan(path) {
  if (!path) return;
  await call('disk', 'scan', path);
  rootPath = path;
  root.querySelector('#result').replaceChildren(
    progressEl = h('div.card', h('h2', `Сканирование ${path}`), progressView({ bytes: 0, files: 0, dirs: 0 })));
}

// Строка прогноза под диском: когда заполнится при нынешнем темпе.
function forecastLine(f) {
  if (!f) return null;
  const style = { fontSize: '12px', marginTop: '4px' };
  if (f.status === 'collecting') return h('div.sub', { style }, `📈 Прогноз: собираю данные (${f.points} из 4 дней)`);
  if (f.status === 'stable') return h('div.sub', { style }, '📈 Место почти не меняется');
  if (f.status === 'growing') return h('div.sub', { style }, `📈 Свободного места прибавляется: +${fmtBytes(f.perDay)} в день`);
  const soon = f.days <= 30;
  const when = new Date(f.date + 'T00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  return h('div', { style: { ...style, color: soon ? 'var(--danger)' : 'var(--muted)' } },
    `📉 Тратится ~${fmtBytes(-f.perDay)} в день — заполнится ${f.days > 3650 ? 'не скоро' : `примерно через ${f.days} дн. (${when})`}`);
}

function driveCards(drives, forecasts = []) {
  return drives.map((d) => {
    const used = d.size - d.free;
    const f = forecasts.find((x) => x.root === d.root);
    return h('div.card', { style: { cursor: 'pointer' }, onclick: () => startScan(d.root) },
      h('div.row.between', h('b.ellipsis', `${d.root} ${d.label}`), h('span.sub', `${fmtBytes(d.free)} свободно`)),
      h('div.bar', { style: { margin: '10px 0 6px' } }, h('i', { style: { width: (used / d.size) * 100 + '%', background: used / d.size > 0.9 ? 'var(--danger)' : 'var(--accent)' } })),
      h('div.sub', `Занято ${fmtBytes(used)} из ${fmtBytes(d.size)} · нажмите, чтобы просканировать`),
      forecastLine(f));
  });
}

let tempEl = null;

// Карточка временных файлов: размер %TEMP% и кнопка очистки.
function tempCard() {
  const info = h('div.sub', 'Считаю размер…');
  const btn = h('button.btn.danger', { disabled: true }, icon('trash'), ' Очистить временные файлы');
  tempEl = h('div.sub', { style: { marginTop: '6px' } });
  const load = () => call('disk', 'tempInfo').then((t) => {
    info.textContent = `${t.dir} · можно удалить ${fmtBytes(t.bytes)} (${t.files.toLocaleString('ru-RU')} файлов)` +
      (t.recentFiles ? ` · ещё ${fmtBytes(t.recentBytes)} — свежие, их не трогаем` : '');
    btn.disabled = !t.files;
  }).catch(() => { info.textContent = 'Не удалось посчитать размер'; });
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const r = await call('disk', 'cleanTemp');
      if (r) {
        toast(`Освобождено ${fmtBytes(r.freed)} · удалено файлов: ${r.deleted.toLocaleString('ru-RU')}` +
          (r.failed ? ` · пропущено занятых: ${r.failed}` : ''));
        render();
        return;
      }
    } catch { /* ошибка уже показана */ }
    load();
  };
  load();
  return h('div.card', { style: { marginBottom: '16px' } },
    h('div.row.between', { style: { flexWrap: 'wrap' } },
      h('div.grow', h('h2', { style: { margin: '0 0 4px' } }, 'Временные файлы'), info, tempEl),
      btn));
}

async function render() {
  const status = await call('disk', 'status');
  const drivesEl = h('div.grid.cols-3', { style: { marginBottom: '16px' } }, h('div.sub', 'Список дисков…'));
  root.replaceChildren(
    h('div.page-head', h('h1', 'Диск'),
      h('button.btn.primary', { onclick: async () => startScan(await call('disk', 'pickFolder')) }, 'Выбрать папку…')),
    drivesEl,
    tempCard(),
    h('div', { id: 'result' }, h('div.empty', 'Выберите диск или папку для анализа. Сканирование только читает файлы — ничего не изменяется.')));
  // Список дисков подгружается отдельно, чтобы не задерживать раздел.
  call('disk', 'drives').then((drives) => {
    drivesEl.replaceChildren(...driveCards(drives));
    // Прогноз — вторым шагом: он пишет точку свободного места и может занять пару секунд.
    call('disk', 'forecast').then((fc) => drivesEl.replaceChildren(...driveCards(drives, fc))).catch(() => {});
  });
  if (status.scanning) {
    root.querySelector('#result').replaceChildren(progressEl = h('div.card', h('h2', 'Идёт сканирование…'), progressView({ bytes: 0, files: 0, dirs: 0 })));
  } else if (status.rootPath) {
    rootPath = status.rootPath;
    current = current && current.startsWith(rootPath) ? current : rootPath;
    renderResult();
  }
}

export default {
  async mount(el) {
    root = el;
    await render();
  },
  onEvent(type, data) {
    if (type === 'progress' && progressEl) progressEl.replaceChildren(h('h2', 'Сканирование…'), progressView(data));
    if (type === 'done') {
      progressEl = null;
      rootPath = data.rootPath;
      current = rootPath;
      selected = null;
      toast(`Готово за ${(data.took / 1000).toFixed(1)} с${data.stats.errors ? ` · недоступно: ${data.stats.errors}` : ''}`);
      renderResult();
    }
    if (type === 'cancelled') render();
    if (type === 'cleanProgress' && tempEl) tempEl.textContent = `Удаляю… освобождено ${fmtBytes(data.freed)}, файлов: ${data.deleted.toLocaleString('ru-RU')}`;
    if (type === 'error') toast('Ошибка сканирования: ' + data, 'error');
    if (type.startsWith('dup')) cleanEvent(type, data);
  },
  unmount() {
    if (resizeObs) resizeObs.disconnect();
    progressEl = null;
    cleanReset();
  },
};
