// Раздел «VPN»: кнопка основного VPN, туннель для нейросетей, подписки, серверы и пинг.
import { h, call, toast, toggle, fmtBytes, fmtDate } from '../../renderer/util.js';

let root = null;
let ov = null;
let busy = false;
let progressEl = null;

const STATUS = {
  on: ['var(--ok)', 'Подключено'],
  connecting: ['var(--warn)', 'Подключение…'],
  error: ['var(--danger)', 'Ошибка'],
  off: ['var(--muted)', 'Выключено'],
};

function pingText(key) {
  const p = ov.pings?.[key];
  if (p === undefined) return '';
  return p === null ? ' · недоступен' : ` · ${p} мс`;
}

function serverSelect(value, onchange) {
  const sel = h('select.input', { style: { width: '100%' }, onchange: (e) => onchange(e.target.value) },
    ov.servers.map((s) => h('option', { value: s.key, selected: s.key === value }, `${s.name}${pingText(s.key)}`)));
  if (!ov.servers.length) sel.append(h('option', 'Сначала добавьте подписку'));
  sel.disabled = !ov.servers.length;
  return sel;
}

async function act(method, ...args) {
  if (busy) return;
  busy = true;
  render();
  try {
    ov = await call('vpn', method, ...args);
  } finally {
    busy = false;
    render();
  }
}

function mainCard() {
  const s = ov.settings;
  const on = s.mainOn && ov.main;
  const [color, text] = STATUS[s.mainOn ? ov.status : 'off'] || STATUS.off;
  return h('div.card',
    h('h2', 'Основной VPN'),
    h('div.row', { style: { gap: '16px', marginBottom: '14px' } },
      h('button.btn' + (s.mainOn ? '' : '.primary'), {
        style: { fontSize: '16px', padding: '12px 26px', minWidth: '160px' },
        disabled: busy || (!s.mainOn && (!ov.servers.length || !ov.installed)), // выключить можно всегда
        onclick: () => act('setMain', !s.mainOn),
      }, s.mainOn ? '⏻ Выключить' : '⏻ Включить'),
      h('div',
        h('div.row', h('i', { style: { width: '10px', height: '10px', borderRadius: '50%', background: color, display: 'inline-block' } }), h('b', text)),
        h('div.sub', on ? `${ov.main.name} · ${ov.main.protocol.toUpperCase()}` : 'Весь компьютер идёт напрямую'))),
    h('div.sub', { style: { marginBottom: '6px' } }, 'Сервер'),
    serverSelect(s.mainServer, (k) => act('setMainServer', k)),
    h('div.setting', { style: { marginTop: '8px' } },
      h('div', h('div.label', 'Российские сайты напрямую'), h('div.sub', 'Госуслуги, банки, VK, Яндекс — мимо VPN')),
      toggle(s.ruDirect, (v) => act('setRuDirect', v))),
    h('div.sub', 'Работает как системный прокси Windows: браузеры, Discord, Telegram и большинство программ. Игры обычно идут напрямую.'));
}

function aiCard() {
  const s = ov.settings;
  const active = s.aiTunnel && ov.ai;
  return h('div.card',
    h('h2', 'Нейросети через VPN'),
    h('div.setting',
      h('div', h('div.label', 'Всегда через VPN'), h('div.sub', 'Gemini и другие нейросети Jarvis — даже когда основной VPN выключен')),
      toggle(s.aiTunnel, (v) => act('setAiTunnel', v))),
    h('div.sub', { style: { margin: '8px 0 6px' } }, 'Сервер для нейросетей'),
    serverSelect(s.aiServer, (k) => act('setAiServer', k)),
    h('div.sub', { style: { marginTop: '10px', color: active ? 'var(--ok)' : 'var(--muted)' } },
      active ? `✓ Нейросети идут через ${ov.ai.name}` : (s.aiTunnel ? 'Туннель не поднят' : 'Нейросети идут напрямую')));
}

function usage(info) {
  if (!info || (!info.total && !info.download)) return '';
  const used = (info.upload || 0) + (info.download || 0);
  const parts = [`${fmtBytes(used)}${info.total ? ' из ' + fmtBytes(info.total) : ''}`];
  if (info.expire) parts.push('до ' + fmtDate(info.expire * 1000));
  return parts.join(' · ');
}

function subsCard() {
  const input = h('input.input.grow', { placeholder: 'Ссылка подписки https://… или ключ сервера vless:// · vmess:// · trojan:// · ss://' });
  const add = async () => {
    const v = input.value.trim();
    if (!v) return;
    await act('addSub', v);
    toast(/^(vless|vmess|trojan|ss):\/\//i.test(v) ? 'Ключ добавлен' : 'Подписка добавлена');
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  return h('div.card', { style: { gridColumn: '1 / -1' } },
    h('h2', 'Подписки'),
    h('div.row', input, h('button.btn.primary', { disabled: busy, onclick: add }, 'Добавить')),
    ov.subs.length ? h('div.list', { style: { marginTop: '10px' } }, ov.subs.map((s) => h('div.list-item',
      h('div.grow',
        h('div', h('b', s.title || s.url), h('span.sub', ` · серверов: ${s.count}`)),
        h('div.sub', [usage(s.info), s.updated && 'обновлена ' + new Date(s.updated).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')),
        s.hint ? h('div', { style: { color: 'var(--warn)', fontSize: '13px', marginTop: '4px' } }, s.hint)
          : (s.skipped.length ? h('div.sub', `Пропущено ${s.skipped.length}: ${s.skipped[0].reason}`) : '')),
      s.manual ? '' : h('button.btn.small', { disabled: busy, onclick: () => act('refreshSub', s.id) }, 'Обновить'),
      h('button.btn.small.danger', { disabled: busy, onclick: () => act('removeSub', s.id) }, 'Удалить'))))
      : h('div.sub', { style: { marginTop: '10px' } }, 'Вставьте ту же ссылку подписки, что добавляли в Happ (обычно https://…/sub/…).'));
}

function serversCard() {
  return h('div.card', { style: { gridColumn: '1 / -1' } },
    h('div.row.between', h('h2', `Серверы (${ov.servers.length})`),
      h('button.btn.small', { disabled: busy || !ov.servers.length, onclick: async () => { ov.pings = await call('vpn', 'pingAll'); render(); } }, 'Проверить пинг')),
    ov.servers.length ? h('div.list', ov.servers.map((s) => h('div.list-item',
      h('div.grow', h('div', s.name), h('div.sub', `${s.protocol.toUpperCase()} · ${s.net}${s.security !== 'none' ? ' · ' + s.security : ''}`)),
      ov.settings.mainServer === s.key ? h('span.chip', 'основной') : '',
      ov.settings.aiServer === s.key ? h('span.chip', 'нейросети') : '',
      h('span.sub', { style: { minWidth: '90px', textAlign: 'right' } }, pingText(s.key).replace(' · ', '') || '—'))))
      : h('div.sub', 'Серверы появятся после добавления подписки'));
}

function coreCard() {
  progressEl = h('div.sub', { style: { marginTop: '8px' } });
  return h('div.card', { style: { gridColumn: '1 / -1', borderColor: 'var(--warn)' } },
    h('h2', 'Нужно ядро Xray'),
    h('div.sub', 'То же ядро, на котором работает Happ. Скачивается один раз с GitHub (около 16 МБ).'),
    h('button.btn.primary', { style: { marginTop: '10px' }, disabled: busy, onclick: () => act('install') }, 'Скачать ядро'),
    progressEl);
}

function render() {
  if (!root || !ov) return;
  const [color, text] = STATUS[ov.status] || STATUS.off;
  root.replaceChildren(
    h('div.page-head', h('h1', 'VPN'), h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: color, display: 'inline-block' } }), text)),
    ov.error ? h('div.card', { style: { borderColor: 'var(--danger)', marginBottom: '16px' } },
      h('div', { style: { color: 'var(--danger)' } }, ov.error),
      ov.log ? h('pre.sub', { style: { whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto', margin: '8px 0 0' } }, ov.log) : '') : '',
    h('div.grid.cols-2',
      ov.installed ? '' : coreCard(),
      mainCard(),
      aiCard(),
      subsCard(),
      serversCard()));
}

export default {
  async mount(el) {
    root = el;
    ov = await call('vpn', 'overview');
    render();
  },
  unmount() {
    root = null;
  },
  onEvent(type, data) {
    if (type === 'state') {
      ov = data;
      render();
    }
    if (type === 'progress' && progressEl) {
      progressEl.textContent = `Скачано ${fmtBytes(data.got)}${data.total ? ' из ' + fmtBytes(data.total) : ''}`;
    }
  },
};
