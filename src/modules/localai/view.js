// Раздел «Локальный ИИ»: выбор модели .gguf, запуск/остановка, настройки, чат без интернета.
import { h, call, toast, toggle, fmtBytes } from '../../renderer/util.js';

let root = null;
let ov = null;
let busy = false;
let progressEl = null;
let tick = null;
const chat = []; // { role, content, tps }
let sending = false;

const STATUS = {
  off: ['var(--muted)', 'Выключен'],
  loading: ['var(--warn)', 'Загружаю модель…'],
  ready: ['var(--ok)', 'Работает'],
  error: ['var(--danger)', 'Ошибка'],
};

async function act(method, ...args) {
  if (busy) return;
  busy = true;
  render();
  try {
    ov = await call('localai', method, ...args);
  } finally {
    busy = false;
    render();
  }
}

function speedHint(size) {
  const gb = size / 1024 ** 3;
  if (gb <= 6.5) return ['var(--ok)', 'целиком в видеокарте — быстро'];
  if (gb <= 10) return ['var(--warn)', 'частично в ОЗУ — средне'];
  return ['var(--danger)', 'в основном в ОЗУ — медленно'];
}

function modelCard() {
  const dirInput = h('input.input.grow', { placeholder: 'Ещё папка с моделями, например E:\\models' });
  return h('div.card',
    h('h2', 'Модель'),
    ov.models.length ? h('div.list', ov.models.map((m) => {
      const [color, hint] = speedHint(m.size);
      const selected = ov.settings.model === m.path;
      return h('div.list-item', { style: { cursor: 'pointer', background: selected ? 'var(--panel-2)' : '' }, onclick: () => act('setModel', m.path) },
        h('input', { type: 'radio', checked: selected, style: { pointerEvents: 'none' } }),
        h('div.grow',
          h('div', m.name),
          h('div.sub.ellipsis', { title: m.path }, `${fmtBytes(m.size)} · `, h('span', { style: { color } }, hint), m.mmproj ? ' · понимает картинки' : '')));
    })) : h('div.sub', 'Модели .gguf не найдены в папках: ' + ov.dirs.join('; ')),
    h('div.row', { style: { marginTop: '10px' } }, dirInput, h('button.btn', { onclick: () => dirInput.value.trim() && act('addDir', dirInput.value.trim()) }, 'Добавить папку')),
    h('div.sub', { style: { marginTop: '8px' } }, 'Ищу в папках LM Studio / Bionic и в добавленных вами. Скачивать модели можно в Bionic — DeskPilot их увидит.'));
}

function runCard() {
  const s = ov.settings;
  const [color, text] = STATUS[ov.status] || STATUS.off;
  const loadingFor = ov.status === 'loading' ? ` ${Math.round((Date.now() - ov.loadingSince) / 1000)} с` : '';
  const engineReady = ov.installed[s.build];
  progressEl = h('div.sub');
  const sel = (value, options, onchange) => h('select.input', { onchange: (e) => onchange(e.target.value) }, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));
  return h('div.card',
    h('h2', 'Запуск'),
    h('div.row', { style: { gap: '16px', marginBottom: '12px' } },
      ov.status === 'ready' || ov.status === 'loading'
        ? h('button.btn', { style: { fontSize: '15px', padding: '10px 22px' }, disabled: busy, onclick: () => act('stop') }, '■ Остановить')
        : h('button.btn.primary', { style: { fontSize: '15px', padding: '10px 22px' }, disabled: busy || !engineReady || !s.model, onclick: () => act('start') }, '▶ Запустить'),
      h('div', h('div.row', h('i', { style: { width: '10px', height: '10px', borderRadius: '50%', background: color, display: 'inline-block' } }), h('b', text + loadingFor)),
        h('div.sub', ov.status === 'ready' ? ov.model : 'Модель загружается в память один раз'))),
    h('div.setting', h('div', h('div.label', 'Движок'), h('div.sub', engineReady ? 'llama.cpp скачан' : `Нужно скачать (~${ov.builds[s.build].mb} МБ)`)),
      h('div.row', { style: { flexWrap: 'wrap', justifyContent: 'flex-end' } }, sel(s.build, Object.entries(ov.builds).map(([k, b]) => [k, b.title]), (v) => act('setOptions', { build: v })),
        engineReady ? '' : h('button.btn.primary', { disabled: busy, onclick: () => act('install', s.build) }, 'Скачать движок'))),
    progressEl,
    h('div.setting', h('div', h('div.label', 'Контекст'), h('div.sub', 'Сколько текста модель держит в памяти')),
      sel(s.ctx, [[4096, '4 тыс. токенов'], [8192, '8 тыс.'], [16384, '16 тыс.'], [32768, '32 тыс.']], (v) => act('setOptions', { ctx: Number(v) }))),
    h('div.setting', h('div', h('div.label', 'Размышления'), h('div.sub', 'Точнее на сложных вопросах, но в разы медленнее')), toggle(s.think, (v) => act('setOptions', { think: v }))),
    h('div.setting', h('div', h('div.label', 'Картинки'), h('div.sub', 'Если рядом с моделью есть mmproj — модель видит изображения')), toggle(s.vision, (v) => act('setOptions', { vision: v }))),
    h('div.setting', h('div', h('div.label', 'Ускорение MoE-моделей'),
      h('div.sub', ov.meta && ov.meta.expertCount > 1
        ? `Выбранная модель — MoE: ${ov.meta.expertCount} экспертов, активно ${ov.meta.expertUsed || '?'}, слоёв ${ov.meta.blockCount}. Эксперты уходят в ОЗУ, внимание и кэш — на видеокарту: модель крупнее видеопамяти работает быстрее.${ov.moe ? ' Сейчас: ' + ov.moe : ''}`
        : ov.meta ? 'Выбранная модель обычная (не MoE) — настройка на неё не влияет.' : 'Для MoE-моделей (например, «30B-A3B»): эксперты в ОЗУ, остальное на видеокарте.')),
      sel(['off', 'auto', 'all'].includes(s.moe) ? s.moe : 'auto', [['auto', 'Автоматически (по видеопамяти)'], ['all', 'Все эксперты в ОЗУ'], ['off', 'Выключено']], (v) => act('setOptions', { moe: v }))),
    h('div.setting', h('div', h('div.label', 'Запускать вместе с DeskPilot')), toggle(s.autostart, (v) => act('setOptions', { autostart: v }))),
    h('div.sub', { style: { marginTop: '8px' } }, 'Работает без интернета: ни переписки, ни вопросы никуда не отправляются. В Jarvis выберите нейросеть «Локальный ИИ (DeskPilot)».'),
    ov.error ? h('div', { style: { color: 'var(--danger)', marginTop: '10px' } }, ov.error) : '',
    ov.log ? h('pre.sub', { style: { whiteSpace: 'pre-wrap', maxHeight: '140px', overflow: 'auto', margin: '8px 0 0', fontSize: '11px' } }, ov.log.slice(-1500)) : '');
}

function chatCard() {
  const box = h('div.jv-chat', chat.length ? chat.map((m) => h('div.jv-msg.' + (m.role === 'user' ? 'user' : 'jarvis'),
    h('div', m.content), m.tps ? h('div.jv-time', `${m.tps} токенов/с`) : '')) : h('div.empty', ov.status === 'ready' ? 'Спросите что-нибудь' : 'Запустите модель, чтобы поговорить'));
  const input = h('textarea.input.grow', { rows: 2, placeholder: 'Сообщение… (Enter — отправить)', disabled: ov.status !== 'ready' || sending });
  const send = async () => {
    const t = input.value.trim();
    if (!t || sending) return;
    chat.push({ role: 'user', content: t });
    sending = true;
    render();
    try {
      const r = await call('localai', 'chat', chat.map(({ role, content }) => ({ role, content })));
      chat.push({ role: 'assistant', content: r.text || '(пустой ответ)', tps: r.tps });
    } catch {
      chat.pop();
    } finally {
      sending = false;
      render();
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  setTimeout(() => { box.scrollTop = box.scrollHeight; if (!input.disabled) input.focus(); });
  return h('div.card', { style: { gridColumn: '1 / -1' } },
    h('div.row.between', h('h2', 'Чат'), h('div.row',
      h('button.btn.small', { disabled: ov.status !== 'ready', onclick: () => call('localai', 'openWebUi') }, 'Открыть веб-чат движка'),
      h('button.btn.small', { onclick: () => { chat.length = 0; render(); } }, 'Очистить'))),
    box,
    sending ? h('div.sub', { style: { margin: '6px 0' } }, 'Модель думает…') : '',
    h('div.row', { style: { marginTop: '10px', alignItems: 'stretch' } }, input, h('button.btn.primary', { disabled: ov.status !== 'ready' || sending, onclick: send }, 'Отправить')));
}

function render() {
  if (!root || !ov) return;
  const [color, text] = STATUS[ov.status] || STATUS.off;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Локальный ИИ'), h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: color, display: 'inline-block' } }), text)),
    h('div.grid.cols-2', runCard(), modelCard(), chatCard()));
}

export default {
  async mount(el) {
    root = el;
    ov = await call('localai', 'overview');
    render();
    tick = setInterval(() => ov && ov.status === 'loading' && render(), 1000);
  },
  unmount() {
    root = null;
    clearInterval(tick);
  },
  onEvent(type, data) {
    if (type === 'state') {
      ov = data;
      render();
    }
    if (type === 'progress' && progressEl) progressEl.textContent = `${data.label || ''}: ${fmtBytes(data.got)}${data.total ? ' из ' + fmtBytes(data.total) : ''}`;
  },
};
