// «Уборка» после сканирования: забытые большие файлы и дубликаты. Удаление — только в Корзину с подтверждением.
import { h, call, toast, fmtBytes, icon } from '../../renderer/util.js';

let tab = 'forgotten';
let days = 180;
let cardEl = null;
let progEl = null;
let rootPath = '';
let onTrashed = () => {};
let progResult = null;
let progLoading = false;

const rel = (p) => (p.startsWith(rootPath) ? p.slice(rootPath.length).replace(/^\\/, '') || p : p);
const fmtDay = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });

function ago(d) {
  if (d >= 730) return `${Math.floor(d / 365)} г. назад`;
  if (d >= 60) return `${Math.floor(d / 30)} мес. назад`;
  return `${d} дн. назад`;
}

async function trash(p) {
  try {
    if (await call('disk', 'trash', p)) {
      toast('Перемещено в корзину');
      onTrashed();
    }
  } catch (e) {
    toast(e.message || String(e), 'error');
  }
}

const fileBtns = (p) => h('div.row', { style: { gap: '2px', flex: 'none' } },
  h('button.icon-btn', { title: 'Показать в проводнике', onclick: () => call('disk', 'reveal', p) }, icon('folder')),
  h('button.icon-btn', { title: 'В корзину…', onclick: () => trash(p) }, icon('trash')));

async function forgottenBody() {
  const r = await call('disk', 'forgotten', { days });
  const pick = h('select.input', {
    style: { padding: '4px 8px' },
    onchange: (e) => { days = Number(e.target.value); draw(); },
  }, [[90, '3 месяцев'], [180, 'полугода'], [365, 'года'], [730, '2 лет']].map(([v, l]) => h('option', { value: v, selected: v === days }, l)));
  const head = h('div.row', { style: { flexWrap: 'wrap', marginBottom: '8px' } },
    h('span', 'Файлы от 50 МБ, которые не открывали и не меняли дольше'), pick,
    r.files.length ? h('span.sub', `· ${r.files.length} шт., ${fmtBytes(r.total)}`) : null);
  if (!r.files.length) return [head, h('div.empty', 'Таких файлов нет')];
  const rows = r.files.map((f) => h('div.list-item',
    h('div.grow', { style: { minWidth: 0 } },
      h('div.row.between', h('span.ellipsis', { title: f.path }, rel(f.path)), h('b', fmtBytes(f.size))),
      h('div.sub', { style: { fontSize: '12px' } }, `Последнее использование: ${fmtDay(f.used)} (${ago(f.idleDays)})`,
        f.app ? ' · в папке программы или игры — удаляйте через «Установку и удаление программ»' : '')),
    fileBtns(f.path)));
  return [head, h('div.list', { style: { maxHeight: '460px', overflow: 'auto' } }, rows),
    h('div.sub', { style: { fontSize: '12px', marginTop: '8px' } },
      'Windows не всегда записывает дату открытия файла, поэтому «последнее использование» может быть раньше настоящего. Проверьте файл перед удалением.')];
}

function progressText(p) {
  if (!p) return 'Готовлюсь…';
  if (p.stage === 'quick') return `Быстрая проверка: ${p.checked.toLocaleString('ru-RU')} файлов одинакового размера`;
  const pct = p.bytesTotal ? Math.round((p.bytesDone / p.bytesTotal) * 100) : 0;
  return `Сравниваю содержимое: ${fmtBytes(p.bytesDone)} из ${fmtBytes(p.bytesTotal)} (${pct}%)`;
}

async function dupsBody() {
  const d = await call('disk', 'dups');
  if (d.running) {
    progEl = h('div.sub', progressText(null));
    return [h('div.card', { style: { background: 'var(--panel-2)' } }, h('b', 'Ищу дубликаты…'), progEl,
      h('button.btn', { style: { marginTop: '10px' }, onclick: async () => { await call('disk', 'cancelDups'); draw(); } }, 'Остановить'))];
  }
  const start = h('button.btn.primary', { onclick: async () => { await call('disk', 'findDups'); draw(); } }, d.result ? 'Искать заново' : 'Найти дубликаты');
  if (!d.result) {
    return [h('div.sub', { style: { marginBottom: '10px' } },
      'Сравниваются файлы от 1 МБ: сначала по размеру, потом по началу и концу, в конце — по всему содержимому. Совпадение — только при полностью одинаковых файлах. На большом диске это может занять несколько минут.'), start];
  }
  const r = d.result;
  const head = h('div.row.between', { style: { flexWrap: 'wrap', marginBottom: '8px' } },
    h('span', r.groups.length ? `Групп: ${r.total.toLocaleString('ru-RU')} · лишние копии занимают ${fmtBytes(r.wasted)}` : 'Дубликатов не найдено'), start);
  const notes = [
    r.total > r.groups.length && h('div.sub', { style: { fontSize: '12px' } }, `Показаны ${r.groups.length} групп с наибольшей экономией.`),
    r.capped && h('div.sub', { style: { fontSize: '12px' } }, 'Файлов очень много — проверена только часть. Просканируйте папку поменьше, чтобы найти остальное.'),
  ];
  const groups = r.groups.map((g) => h('div.card', { style: { padding: '10px 12px', background: 'var(--panel-2)' } },
    h('div.row.between', { style: { marginBottom: '4px' } },
      h('b', `${g.files.length} копии по ${fmtBytes(g.size)}`), h('span.sub', `можно освободить ${fmtBytes(g.wasted)}`)),
    g.files.map((f, i) => h('div.row', { style: { gap: '8px', padding: '3px 0' } },
      h('span.chip', { style: { flex: 'none', fontSize: '11px', opacity: i ? 0.6 : 1 } }, i ? 'копия' : 'старейший'),
      h('span.grow.ellipsis', { title: f.path }, rel(f.path)),
      h('span.sub', { style: { flex: 'none', fontSize: '12px' } }, fmtDay(f.mtime)),
      fileBtns(f.path)))));
  return [head, ...notes, h('div.grid', { style: { gap: '8px', maxHeight: '520px', overflow: 'auto' } }, groups)];
}

async function programsBody() {
  if (progLoading) return [h('div.sub', 'Читаю реестр и проверяю папки установки…')];
  if (!progResult) {
    return [h('div.sub', { style: { marginBottom: '10px' } },
      'Проверю установленные программы: размер, дату установки, когда последний раз запускались (данные Windows UserAssist, где доступны) и типовой предустановленный софт. Удаление — через «Установку и удаление программ» Windows.'),
      h('button.btn.primary', {
        onclick: async () => {
          progLoading = true;
          draw();
          try { progResult = await call('disk', 'programs'); } catch (e) { toast(e.message || String(e), 'error'); }
          progLoading = false;
          draw();
        },
      }, 'Просканировать')];
  }
  const r = progResult;
  const fmtDate = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
  const head = h('div.row', { style: { flexWrap: 'wrap', gap: '8px', marginBottom: '8px' } },
    h('span', r.programs.length
      ? `Кандидаты: ${r.programs.length} из ${r.scanned} · суммарно ${fmtBytes(r.programs.reduce((s, p) => s + (p.size || 0), 0))}`
      : 'Претензий нет: либо всё используется, либо слишком мало данных'),
    h('button.btn.small', { onclick: async () => { progLoading = true; progResult = null; draw(); try { progResult = await call('disk', 'programs', { force: true }); } catch (e) { toast(e.message || String(e), 'error'); } progLoading = false; draw(); } }, 'Сканировать снова'),
    h('button.btn.small', { onclick: () => call('disk', 'programsPanel') }, 'Установка и удаление программ'));
  if (!r.programs.length) return [head, h('div.empty', 'Неиспользуемых и лишних программ не нашёл')];
  const rows = r.programs.map((p) => h('div.list-item',
    h('div.grow', { style: { minWidth: 0 } },
      h('div.row.between', h('span.ellipsis', { title: p.name + (p.version ? ' ' + p.version : '') }, p.name, p.version ? h('span.sub', ' ' + p.version) : ''), h('b', { style: { flex: 'none' } }, p.size ? fmtBytes(p.size) : '—')),
      h('div.sub', { style: { fontSize: '12px' } },
        [p.publisher, p.installed ? 'установлена ' + fmtDate(p.installed) : null,
          p.used ? 'запускалась ' + fmtDate(p.used) : 'запусков не найдено'].filter(Boolean).join(' · ')),
      h('div.row', { style: { flexWrap: 'wrap', gap: '4px', marginTop: '3px' } },
        p.reasons.map((x) => h('span.chip', { style: { fontSize: '11px', color: p.caution ? 'var(--warn)' : '' } }, x)))),
    p.location ? h('button.icon-btn', { title: 'Открыть папку установки', onclick: () => call('disk', 'revealLocation', p.location) }, icon('folder')) : ''));
  return [head,
    h('div.list', { style: { maxHeight: '460px', overflow: 'auto' } }, rows),
    h('div.sub', { style: { fontSize: '12px', marginTop: '8px' } },
      '«Запусков не найдено» — Windows вела статистику не для всех программ; свежая дата в папке (обновления, кэши) тоже считается активностью. Удаляйте через «Установку и удаление программ», а не папками вручную.')];
}

async function draw() {
  if (!cardEl) return;
  const el = cardEl;
  progEl = null;
  const tabs = h('div.tabs', [['forgotten', 'Забытые большие'], ['dups', 'Дубликаты'], ['programs', 'Программы']].map(([id, label]) =>
    h('button', { className: tab === id ? 'active' : '', onclick: () => { tab = id; draw(); } }, label)));
  let body;
  try {
    body = tab === 'forgotten' ? await forgottenBody() : tab === 'dups' ? await dupsBody() : await programsBody();
  } catch (e) {
    body = [h('div.empty', e.message || String(e))];
  }
  if (el !== cardEl) return; // карточку уже перерисовали
  el.replaceChildren(h('div.row.between', { style: { marginBottom: '10px' } }, h('h2', { style: { margin: 0 } }, '🧹 Уборка'), tabs), ...body.filter(Boolean));
}

export function cleanCard(opts) {
  rootPath = opts.rootPath;
  onTrashed = opts.onTrashed;
  cardEl = h('div.card', { style: { marginTop: '16px' } }, h('div.sub', 'Загружаю…'));
  draw();
  return cardEl;
}

export function cleanEvent(type, data) {
  if (type === 'dupProgress' && progEl) progEl.textContent = progressText(data);
  if (type === 'dupDone') {
    if (tab === 'dups') draw();
    toast(data.total ? `Дубликатов: ${data.total} групп, лишнее — ${fmtBytes(data.wasted)}` : 'Дубликатов не найдено');
  }
  if (type === 'dupCancelled' && tab === 'dups') draw();
  if (type === 'dupError') { toast('Поиск дубликатов: ' + data, 'error'); draw(); }
}

export function cleanReset() {
  cardEl = null;
  progEl = null;
  progResult = null;
  progLoading = false;
}
