// Раздел «Игровой ПК»: живые показатели, FPS, игровые сессии, просадки и отчёт после игры.
import { h, call, toast, toggle, fmtDur, fmtDate, fmtTime } from '../../renderer/util.js';

let root = null;
let ov = null;
let liveEl = null;
let sessionsEl = null;
let openId = null;
let detail = null;

const save = async (p) => {
  await window.api.invoke('settings:update', { hwmon: p });
  toast('Сохранено');
  await render();
};

function chart(values, max, color) {
  const W = 300;
  const H = 50;
  const list = (values || []).filter((v) => Number.isFinite(v));
  const pts = list.map((v, i) => `${((i / Math.max(1, list.length - 1)) * W).toFixed(1)},${(H - (Math.min(max || 100, Math.max(0, v)) / (max || 100)) * (H - 2)).toFixed(1)}`).join(' ');
  const el = h('div');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:50px;display:block;background:var(--panel-2);border-radius:6px"><polyline fill="none" stroke="${color}" stroke-width="1.5" points="${pts}"/></svg>`;
  return el;
}

function tile(title, value, sub, series, max, color) {
  return h('div.card', { style: { padding: '12px 14px' } },
    h('div.row.between', h('b', title), h('span', { style: { fontSize: '24px', fontWeight: 700 } }, value)),
    sub ? h('div.sub', { style: { fontSize: '12px' } }, sub) : null,
    series && series.length > 1 ? chart(series, max, color) : null);
}

function fpsCard() {
  const f = ov?.fps;
  const game = ov?.game;
  if (!game) {
    return h('div.card',
      h('div.row.between', h('b', 'FPS в игре'), h('span.chip', ov?.settings?.fps ? 'ждём игру' : 'выключено')),
      h('div.sub', { style: { marginTop: '8px' } },
        'FPS снимается через PresentMon, пока запущена игра. Steam-библиотека определяется сама; игру вне Steam можно добавить в настройках ниже.'));
  }
  if (ov?.fpsError) {
    return h('div.card',
      h('div.row.between', h('b', 'FPS в игре'), h('span.chip', game.name)),
      h('div.sub', { style: { marginTop: '8px', color: 'var(--warn)' } }, ov.fpsError));
  }
  if (!f) {
    return h('div.card',
      h('div.row.between', h('b', 'FPS в игре'), h('span.chip', game.name)),
      h('div.sub', { style: { marginTop: '8px' } },
        ov?.settings?.fps ? 'Игра запущена, ждём первые кадры от PresentMon…' : 'Измерение FPS выключено в настройках ниже.'));
  }
  const series = f.series || [];
  return h('div.card',
    h('div.row.between', h('b', `FPS · ${game.name}`),
      h('span', { style: { fontSize: '28px', fontWeight: 700 } }, `${f.live ?? f.avg}`)),
    h('div.sub', `средний ${f.avg} · 1% low ${f.low1 ?? '—'} · минимум ${f.min ?? '—'} · кадров ${f.frames}`),
    series.length > 1 ? chart(series.map((p) => p.fps), Math.max(60, ...series.map((p) => p.fps)), 'var(--accent)') : null);
}

function live() {
  const s = ov?.samples || [];
  const last = s[s.length - 1];
  if (!last) return h('div.empty', 'Собираю данные…');
  const g = last.gpu;
  const tiles = [fpsCard()];
  if (g) {
    tiles.push(tile('Видеокарта', `${g.util ?? '—'}%`,
      `${g.name}${g.clock ? ` · ${g.clock} МГц` : ''}${g.power != null ? ` · ${Math.round(g.power)} Вт` : ''}`,
      s.map((x) => x.gpu?.util), 100, 'var(--accent)'));
    tiles.push(tile('Температура GPU', `${g.temp ?? '—'}°C`,
      `${g.fan != null ? `вентилятор ${g.fan}%` : ''}${g.memTemp != null ? ` · память ${g.memTemp}°C` : ''}`,
      s.map((x) => x.gpu?.temp), 100, 'var(--warn)'));
    tiles.push(tile('Видеопамять', g.memUsed != null ? `${(g.memUsed / 1024).toFixed(1)} ГБ` : '—',
      g.memTotal != null ? `из ${(g.memTotal / 1024).toFixed(0)} ГБ` : '',
      s.map((x) => x.gpu?.memUsed), g.memTotal || 1, 'var(--accent)'));
  } else {
    tiles.push(h('div.card', h('b', 'Видеокарта'), h('div.sub', 'Нет данных: не найден nvidia-smi и счётчики Windows. Для NVIDIA нужен драйвер с nvidia-smi.')));
  }
  tiles.push(tile('Процессор', `${last.cpu ?? '—'}%`,
    `${last.cpuTemp ? `${last.cpuTemp}°C · ` : ''}${last.cpuMax != null ? `самый занятый поток ${last.cpuMax}%` : 'потоки'}`,
    s.map((x) => x.cpu), 100, 'var(--ok)'));
  tiles.push(tile('ОЗУ', `${(last.ramUsed / 1024 ** 3).toFixed(1)} ГБ`,
    `из ${(last.ramTotal / 1024 ** 3).toFixed(0)} ГБ · свободно ${(last.ramAvail / 1024 ** 3).toFixed(1)} ГБ`,
    s.map((x) => x.ramUsed), last.ramTotal, 'var(--ok)'));
  tiles.push(tile('Диск', last.diskBusy != null ? `${Math.round(last.diskBusy)}%` : '—',
    last.pagesIn != null ? `подкачка ${Math.round(last.pagesIn)} стр/с` : 'счётчики Windows',
    s.map((x) => x.diskBusy), 100, 'var(--warn)'));
  return h('div.grid.cols-3', tiles);
}

function sessionRow(s) {
  const r = s.report?.summary || {};
  return h('div.list-item', { style: { cursor: 'pointer' }, onclick: () => openSession(s.id) },
    h('div.grow',
      h('div', { style: { fontWeight: 600 } }, s.game?.name || s.game?.exe || 'Игра'),
      h('div.sub', `${fmtDate(s.start)} ${fmtTime(s.start)} · ${fmtDur(r.durationMs || 0)} · FPS ${r.fpsAvg ?? '—'} · просадок ${r.dips ?? 0}`)),
    r.fpsLow1 != null ? h('span.chip', `1% low ${r.fpsLow1}`) : null,
    h('button.icon-btn', { title: 'Удалить сессию', onclick: (e) => { e.stopPropagation(); removeSession(s.id); } }, '✕'));
}

async function openSession(id) {
  if (openId === id) { openId = null; detail = null; renderSessions(); return; }
  try {
    detail = await call('hwmon', 'session', id);
    openId = id;
    renderSessions();
  } catch { /* ошибка уже показана */ }
}

async function removeSession(id) {
  try {
    if (openId === id) { openId = null; detail = null; }
    ov = { ...ov, ...(await call('hwmon', 'removeSession', id)) };
    renderSessions();
    liveEl.replaceChildren(live());
  } catch { /* ошибка уже показана */ }
}

function renderSessions() {
  if (!sessionsEl || !ov) return;
  const list = ov.sessions || [];
  sessionsEl.replaceChildren(
    h('div.row.between', h('h2', 'Игровые сессии'),
      list.length ? h('button.btn.small', {
        onclick: async () => {
          if (!window.confirm('Удалить все записанные сессии?')) return;
          try {
            ov = { ...ov, ...(await call('hwmon', 'clearSessions')) };
            openId = null;
            detail = null;
            renderSessions();
          } catch { /* ошибка уже показана */ }
        },
      }, 'Очистить') : null),
    list.length ? h('div.list', list.map(sessionRow)) : h('div.sub', 'Сессий пока нет: запустите игру, и DeskPilot запишет FPS, загрузку железа и просадки.'),
    detail && openId ? h('div.card', { style: { marginTop: '12px', background: 'var(--panel-2)' } },
      h('div.row.between', h('b', detail.game?.name || 'Отчёт'), h('button.btn.small', { onclick: () => { openId = null; detail = null; renderSessions(); } }, 'Закрыть')),
      h('pre', { style: { whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '13px', lineHeight: '1.45', margin: '10px 0 0' } }, detail.text || 'Отчёт пуст')) : null);
}

function settingsCard() {
  const st = ov.settings;
  const num = (key, min, max) => h('input.input', {
    type: 'number', min, max, value: st[key], style: { width: '80px' },
    onchange: (e) => save({ [key]: Math.max(min, Math.min(max, Number(e.target.value) || st[key])) }),
  });
  const addName = h('input.input', { placeholder: 'Название игры', style: { flexBasis: '100%' } });
  const addExe = h('input.input', { placeholder: 'MyGame.exe', style: { width: '180px' } });
  return h('div.grid.cols-2',
    h('div.card',
      h('h2', 'Монитор и окно поверх игры'),
      h('div.sub', { style: { marginBottom: '12px' } }, 'Окна открываются только вручную: Ctrl+Alt+H. Слева — FPS и железо, справа — сеть и пинг.'),
      h('div.setting', h('div', h('div.label', 'Угол окна с железом')),
        h('select.input', { onchange: (e) => save({ corner: e.target.value }) },
          [['top-left', 'Слева сверху'], ['top-right', 'Справа сверху'], ['bottom-left', 'Слева снизу'], ['bottom-right', 'Справа снизу']]
            .map(([v, t]) => h('option', { value: v, selected: st.corner === v }, t)))),
      h('div.setting', h('div', h('div.label', 'Окно сети: скорость и пинг'), h('div.sub', 'Отдельное окно: приём, отдача и пинг до интернета')),
        toggle(st.netOverlay, (v) => save({ netOverlay: v }))),
      h('div.setting', h('div', h('div.label', 'Угол окна сети')),
        h('select.input', { onchange: (e) => save({ netCorner: e.target.value }) },
          [['top-left', 'Слева сверху'], ['top-right', 'Справа сверху'], ['bottom-left', 'Слева снизу'], ['bottom-right', 'Справа снизу']]
            .map(([v, t]) => h('option', { value: v, selected: st.netCorner === v }, t)))),
      h('div.setting', h('div', h('div.label', 'Предупреждать о температуре видеокарты, °C')), num('gpuTempLimit', 60, 100)),
      h('div.setting', h('div', h('div.label', 'Предупреждать о заполнении ОЗУ, %')), num('ramLimit', 50, 99))),
    h('div.card',
      h('h2', 'Запись игр'),
      h('div.setting', h('div', h('div.label', 'Записывать сессии'), h('div.sub', 'FPS, загрузка железа, просадки и отчёт после выхода из игры')),
        toggle(st.sessions, (v) => save({ sessions: v }))),
      h('div.setting', h('div', h('div.label', 'Измерять FPS через PresentMon'), h('div.sub', 'Нужен файл PresentMon.exe в resources/presentmon. Без прав администратора (или членства в группе «Пользователи журналов производительности») Windows не даёт запустить измерение — тогда запустите DeskPilot от имени администратора.')),
        toggle(st.fps, (v) => save({ fps: v }))),
      h('div.setting', h('div', h('div.label', 'Сколько сессий хранить')), num('keepSessions', 5, 200)),
      h('div.sub', { style: { marginTop: '10px' } }, 'Игры вне Steam:'),
      h('div.row', { style: { flexWrap: 'wrap', marginTop: '6px' } }, addName, addExe,
        h('button.btn.primary', {
          onclick: async () => {
            try {
              ov = { ...ov, ...(await call('hwmon', 'addGame', { name: addName.value.trim(), exe: addExe.value.trim() })) };
              toast('Игра добавлена');
              render();
            } catch { /* ошибка уже показана */ }
          },
        }, 'Добавить')),
      (st.customGames || []).length ? h('div.list', { style: { marginTop: '8px' } }, (st.customGames || []).map((g) =>
        h('div.list-item', h('div.grow', h('div', g.name), h('div.sub', g.exe)),
          h('button.icon-btn', { title: 'Убрать', onclick: async () => { ov = { ...ov, ...(await call('hwmon', 'removeGame', g.exe)) }; render(); } }, '✕')))) : null,
      h('div.sub', { style: { marginTop: '10px' } }, 'Steam-библиотека читается один раз при запуске. Служебные exe (лаунчеры, античиты) пропускаются.')));
}

function disksCard() {
  const list = ov.disks || [];
  if (!list.length) return null;
  return h('div.card',
    h('h2', 'Накопители'),
    h('div.list', list.map((d) => h('div.list-item',
      h('div.grow', h('div', d.FriendlyName || 'Диск'), h('div.sub', [d.MediaType, d.HealthStatus].filter(Boolean).join(' · '))),
      h('span.chip', d.SizeGb ? `${d.SizeGb} ГБ` : '—')))),
    h('div.sub', { style: { marginTop: '8px' } }, 'Здоровье и тип — из Windows (Get-PhysicalDisk), обновляется раз в 10 минут.'));
}

async function render() {
  if (!root) return;
  ov = await call('hwmon', 'overview');
  if (!root) return;
  const st = ov.settings;
  liveEl = h('div', { style: { marginBottom: '16px' } }, live());
  sessionsEl = h('div.card', { style: { marginBottom: '16px' } });
  renderSessions();
  root.replaceChildren(
    h('div.page-head', h('h1', 'Игровой ПК'),
      h('span.chip', `Окно поверх игры: ${st.hotkey}`),
      h('button.btn', { onclick: async () => { ov = { ...ov, ...(await call('hwmon', 'refresh')) }; render(); toast('Обновлено'); } }, 'Обновить'),
      h('button.btn.primary', { onclick: async () => { const on = await call('hwmon', 'toggleOverlay'); toast(on ? 'Окна показаны' : 'Окна скрыты'); } }, 'Показать / скрыть окна')),
    liveEl,
    sessionsEl,
    h('div', { style: { marginBottom: '16px' } }, settingsCard()),
    disksCard());
}

async function refresh() {
  if (!root) return;
  ov = await call('hwmon', 'overview');
  liveEl.replaceChildren(live());
  renderSessions();
}

export default {
  async mount(el) { root = el; await call('hwmon', 'watch', true); await render(); },
  onEvent(type, data) {
    if (!ov) return;
    if (type === 'sample') {
      const { fps: liveFps, game, ...sample } = data;
      ov.samples.push(sample);
      if (ov.samples.length > 240) ov.samples.shift();
      ov.fps = liveFps || null;
      ov.game = game || null;
      ov.capture = !!game;
      if (liveFps) ov.fpsError = '';
      if (liveEl) liveEl.replaceChildren(live());
      return;
    }
    if (type === 'session') { refresh().catch(() => {}); return; }
    if (type === 'fps') {
      ov.fpsError = data?.error || '';
      if (liveEl) liveEl.replaceChildren(live());
    }
  },
  unmount() { root = null; liveEl = null; sessionsEl = null; call('hwmon', 'watch', false).catch(() => {}); },
};
