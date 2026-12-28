// Карточка «War Thunder»: локальная база вики, поиск техники, новости и события Gaijin, телеметрия боя.
import { h, call, toast } from '../../renderer/util.js';

let el = {};
let stats = null;
let patches = null;

// Журнал патчей: когда проверял, что вышло и сколько техники обновил.
function renderPatches() {
  if (!el.patches || !patches) return;
  const p = patches;
  const head = p.baseline
    ? `Патчи: последняя проверка ${when(p.checked)}${p.pending ? ` · ждут повторной проверки на вики: ${p.pending}` : ''}`
    : 'Патчи начнут отслеживаться после изучения техники.';
  el.patches.replaceChildren(h('div.sub', head), p.log.length ? h('div.list', p.log.map((x) => h('div.list-item',
    h('div.grow', h('a', { href: x.url, target: '_blank' }, x.title), h('div.sub', `${x.date} · обновлено техники: ${x.units.length}${x.units.length ? ' — ' + x.units.slice(0, 12).join(', ') + (x.units.length > 12 ? '…' : '') : ''}`))))) : '');
}

function renderDatamine(s) {
  if (!el.dm || !s) return;
  const date = s.date ? new Date(s.date).toLocaleDateString('ru-RU') : '';
  el.dm.textContent = `Данные игры (датамайн): ${s.version ? 'версия ' + s.version : 'ещё не загружались'}${date ? ' от ' + date : ''}, в кэше файлов: ${s.files}. Обновляются сами после патча.`;
}

function when(ts) {
  return ts ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'никогда';
}

function statusText() {
  const s = stats;
  if (!s) return '…';
  const all = s.all || 3257;
  return `Изучено техники: ${s.cached} из ${s.all || '~' + all}` +
    (s.version ? ` · версия игры ${s.version}` : '') +
    ` · полное изучение: ${when(s.fullSync)}`;
}

function renderStatus() {
  if (!el.status) return;
  el.status.textContent = statusText();
  const running = !!stats?.running;
  el.sync.disabled = running;
  el.cancel.style.display = running ? '' : 'none';
  const pct = stats?.running?.total ? Math.round((stats.running.done / stats.running.total) * 100) : stats?.all ? Math.round((stats.cached / stats.all) * 100) : 0;
  el.bar.style.width = Math.min(100, pct) + '%';
}

function resultList(items, render) {
  el.out.replaceChildren(items.length ? h('div.list', items.map(render)) : h('div.sub', 'Ничего не найдено'));
}

export default function wtCard() {
  el = {};
  el.status = h('div.sub');
  el.bar = h('i', { style: { width: '0%' } });
  el.progress = h('div.sub', { style: { minHeight: '18px', marginTop: '6px' } });
  el.out = h('div', { style: { marginTop: '10px', maxHeight: '320px', overflow: 'auto' } });
  el.sync = h('button.btn.primary', {
    onclick: async () => {
      el.progress.textContent = 'Получаю список техники…';
      await call('jarvis', 'wtSync', false);
    },
  }, 'Изучить всю технику');
  el.cancel = h('button.btn', { style: { display: 'none' }, onclick: () => call('jarvis', 'wtCancel') }, 'Остановить');
  const refresh = h('button.btn', { title: 'Перекачать все страницы заново — обычно не нужно, база обновляется по патчам', onclick: () => call('jarvis', 'wtSync', true) }, 'Перекачать всё');
  el.patches = h('div', { style: { marginTop: '10px' } });
  const checkPatches = h('button.btn', {
    onclick: async () => {
      el.progress.textContent = 'Проверяю список изменений War Thunder…';
      try {
        patches = await call('jarvis', 'wtPatchCheck');
        el.progress.textContent = 'Список патчей проверен';
      } catch { el.progress.textContent = ''; }
      renderPatches();
    },
  }, 'Проверить патчи');
  const q = h('input.input.grow', { placeholder: 'Техника: Су-27, T-80B, Леопард 2А6…' });
  const find = async () => {
    const items = await call('jarvis', 'wtSearch', q.value);
    resultList(items, (u) => h('div.list-item', { style: { cursor: 'pointer' }, onclick: async () => {
      const text = await call('jarvis', 'wtCard', u.id);
      el.out.replaceChildren(h('pre', { style: { whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit', fontSize: '13px' } }, text));
    } },
    h('div.grow', h('div', u.name), h('div.sub', [u.nation, u.kind, u.rank && 'ранг ' + u.rank, u.br && 'БР ' + u.br.map((x) => x ?? '—').join('/'), u.role, u.status].filter(Boolean).join(' · ') || u.id))));
  };
  q.addEventListener('keydown', (e) => e.key === 'Enter' && find());
  const news = async () => {
    el.out.replaceChildren(h('div.sub', 'Загружаю новости…'));
    const items = await call('jarvis', 'wtNews', '');
    resultList(items, (n) => h('div.list-item', h('div.grow', h('a', { href: n.url, target: '_blank' }, n.title), h('div.sub', `${n.date} · ${n.summary}`))));
  };
  const live = async () => {
    const text = await call('jarvis', 'wtLive');
    el.out.replaceChildren(h('pre', { style: { whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'Consolas, monospace', fontSize: '12px' } }, text));
  };

  // Данные самой игры (датамайн): полные ТТХ «как в рентгене», качаются по запросу.
  el.dm = h('div.sub', { style: { marginTop: '10px' } });
  const xray = async () => {
    if (!q.value.trim()) return toast('Впишите технику или ракету, например «R-73» или «T-80B»', 'error');
    el.out.replaceChildren(h('div.sub', 'Загружаю данные игры…'));
    try {
      const text = await call('jarvis', 'wtXray', q.value);
      el.out.replaceChildren(h('pre', { style: { whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'Consolas, monospace', fontSize: '12px' } }, text));
      call('jarvis', 'wtDatamine').then(renderDatamine).catch(() => {});
    } catch (e) {
      el.out.replaceChildren(h('div.sub', 'Ошибка: ' + e.message));
    }
  };

  const card = h('div.card', { style: { gridColumn: '1 / -1' } },
    h('h2', 'War Thunder'),
    h('div.sub', { style: { marginBottom: '10px' } },
      'Jarvis изучает официальную вики (вся техника: история, ТТХ, БР, вооружение, снаряды, модификации, экономика), читает новости и события warthunder.com и видит телеметрию текущего боя. ',
      'Спросите: «Джарвис, какие снаряды у T-80B», «что за событие сейчас идёт», «какая у меня скорость».'),
    el.status,
    h('div.bar', { style: { margin: '8px 0' } }, el.bar),
    h('div.row', { style: { flexWrap: 'wrap' } }, el.sync, el.cancel, checkPatches, refresh,
      h('span.sub', 'Первое изучение — около 10 минут. Дальше Jarvis обновляет только ту технику, которую изменил очередной патч (и новую технику).')),
    el.progress,
    el.patches,
    h('div.row', { style: { marginTop: '10px', flexWrap: 'wrap' } }, q,
      h('button.btn', { onclick: find }, 'Найти'),
      h('button.btn', { onclick: news }, 'Новости и события'),
      h('button.btn', { onclick: live }, 'Данные боя'),
      h('button.btn', { title: 'Полные ТТХ из файлов игры: техника — рентген (броня, модули, вооружение), ракета или бомба — все параметры', onclick: xray }, 'Рентген / ТТХ')),
    el.dm,
    el.out);

  call('jarvis', 'wtStats').then((s) => { stats = s; renderStatus(); });
  call('jarvis', 'wtDatamine').then(renderDatamine).catch(() => {});
  call('jarvis', 'wtPatches').then((p) => { patches = p; renderPatches(); });
  return card;
}

export function onWtEvent(data) {
  if (data.stats) stats = data.stats;
  if (data.patches) {
    patches = data.patches;
    renderPatches();
  }
  renderStatus();
  if (!el.progress) return;
  if (data.error) {
    el.progress.textContent = 'Ошибка: ' + data.error;
    toast('Изучение вики: ' + data.error, 'error');
  } else if (data.finished) {
    el.progress.textContent = data.cancelled ? `Остановлено: изучено ${data.done} из ${data.total}` : `Готово: обработано ${data.done}${data.errors ? `, ошибок ${data.errors}` : ''}`;
  } else if (data.total) {
    el.progress.textContent = `${data.mode === 'patch' ? 'Обновляю по патчу' : 'Изучаю'}: ${data.done} из ${data.total}${data.current ? ' — ' + data.current : ''}`;
  }
}
