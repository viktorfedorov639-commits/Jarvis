// Раздел «Заряд устройств»: мышь, клавиатура, наушники, геймпад.
// Bluetooth и HID-протоколы (Logitech, DualSense) дают реальный процент;
// устройства без поддержки — оценка по времени с последней зарядки.
import { h, call, toast, toggle } from '../../renderer/util.js';

let root = null;
let ov = null;
const ICON = { mouse: '🖱', keyboard: '⌨', headphones: '🎧', gamepad: '🎮', other: '🔋' };
const KIND = { mouse: 'Мышь', keyboard: 'Клавиатура', headphones: 'Наушники', gamepad: 'Геймпад', other: 'Устройство' };
const SOURCE = { bluetooth: 'Bluetooth', 'Logitech HID++': 'Logitech HID++', 'Sony HID': 'Sony HID', manual: 'оценка по времени' };
const color = (p, charging, full) => (full ? 'var(--ok)' : charging ? 'var(--accent)' : p == null ? 'var(--muted)' : p <= 15 ? 'var(--danger)' : p <= 30 ? 'var(--warn)' : 'var(--ok)');

const time = (t) => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function act(m, ...a) {
  try {
    ov = await call('battery', m, ...a);
    render();
  } catch { /* ошибка уже показана */ }
}

function status(d) {
  const src = SOURCE[d.source] || d.source || 'Bluetooth';
  if (d.source === 'manual') return `Оценка по времени · заряжено ${d.chargedAt ? time(d.chargedAt) : '—'}, хватает на ${d.lifeDays} дн.`;
  const last = d.lastLevel != null ? `последнее значение ${d.lastLevel}%${d.lastSeen ? ' · ' + time(d.lastSeen) : ''}` : '';
  if (d.asleep) return `Спит или выключено${last ? ' · ' + last : ''} · ${src}`;
  if (d.connected === false) return `Не в сети${last ? ' · ' + last : ''} · ${src}`;
  if (d.level == null) return `Заряд неизвестен${last ? ' · ' + last : ''} · ${src}`;
  if (d.full) return `Заряжено полностью · ${src}`;
  if (d.charging) return `Заряжается · ${src}`;
  return `Подключено · ${src}`;
}

function deviceRow(d) {
  const s = ov.settings;
  const thr = (s.thresholds || {})[d.key] ?? s.threshold;
  const manualId = d.source === 'manual' && d.key.startsWith('m:') ? d.key.slice(2) : null;
  const muted = (s.mute || {})[d.key] === true;
  const thrInput = h('input.input', { type: 'number', min: 5, max: 80, value: thr, style: { width: '64px' } });
  thrInput.onchange = () => act('setThreshold', d.key, Number(thrInput.value));
  const c = color(d.level, d.charging, d.full);
  return h('div.list-item',
    h('div', { style: { fontSize: '22px', width: '30px', textAlign: 'center' } }, ICON[d.kind] || ICON.other),
    h('div.grow',
      h('div.row', { style: { gap: '8px' } },
        h('div', { style: { fontWeight: 600 } }, d.name),
        d.charging ? h('span.chip', '⚡ заряжается') : d.full ? h('span.chip', 'заряжено')
          : d.asleep ? h('span.chip', 'спит') : d.connected === false ? h('span.chip', 'не в сети') : null),
      h('div.sub', status(d)),
      h('div.bar', { style: { marginTop: '6px' } }, h('i', { style: { width: (d.level ?? 0) + '%', background: c } }))),
    h('div', { style: { fontSize: '18px', fontWeight: 700, minWidth: '56px', textAlign: 'right', color: c } },
      d.level == null ? '—' : (d.charging ? '⚡' : '') + d.level + '%'),
    h('div.sub', 'напомнить при'), thrInput, h('span.sub', '%'),
    toggle(!muted, (v) => act('setMute', d.key, !v)),
    manualId ? h('button.btn.small', { title: 'Отметить, что зарядили', onclick: () => act('charged', manualId) }, 'Зарядил') : '',
    manualId ? h('button.icon-btn', { title: 'Удалить', onclick: () => act('removeManual', manualId) }, '✕')
      : d.asleep ? h('button.icon-btn', { title: 'Забыть последнее значение', onclick: () => act('forget', d.key) }, '✕') : '');
}

function refreshSelect() {
  const cur = Number(ov.settings.refreshSec) || 60;
  const values = [30, 60, 120, 300, 600];
  if (!values.includes(cur)) values.push(cur);
  return h('select.input', { onchange: (e) => act('setRefresh', Number(e.target.value)) },
    values.map((v) => h('option', { value: v, selected: v === cur }, v < 60 ? `${v} секунд` : `${v / 60} минут`)));
}

function render() {
  if (!root || !ov) return;
  const name = h('input.input', { placeholder: 'Название, например «Мышь VXE»', style: { flexBasis: '100%' } });
  const kind = h('select.input', Object.entries(KIND).map(([k, t]) => h('option', { value: k }, t)));
  const life = h('input.input', { type: 'number', min: 1, max: 365, value: 30, style: { width: '80px' } });
  root.replaceChildren(
    h('div.page-head', h('h1', 'Заряд устройств'),
      h('button.btn', { onclick: async () => { toast('Обновляю…'); await act('refresh'); } }, 'Обновить'),
      h('button.btn.primary', { onclick: () => call('battery', 'showOverlay') }, 'Показать окно')),
    ov.error ? h('div.card', { style: { borderColor: 'var(--warn)', marginBottom: '16px' } }, h('div.sub', ov.error)) : null,
    h('div.card',
      h('h2', 'Устройства'),
      ov.devices.length ? h('div.list', ov.devices.map(deviceRow))
        : h('div.sub', 'Пока нет устройств. Bluetooth-наушники, мышь, клавиатура и геймпад появятся сами, когда подключатся.'),
      h('div.sub', { style: { marginTop: '10px' } },
        'Bluetooth-устройства читаются из Windows. Logitech с HID++ 2.0 и DualSense опрашиваются напрямую и показывают заряд даже без фирменной программы. Голосом: «Джарвис, какой заряд у мыши?»')),
    h('div.grid.cols-2', { style: { marginTop: '16px' } },
      h('div.card',
        h('h2', 'Устройство без HID-поддержки'),
        h('div.sub', { style: { marginBottom: '10px' } },
          'USB-приёмник часто не сообщает заряд. DeskPilot оценит его по времени с последней зарядки: укажите, на сколько дней обычно хватает заряда, и нажимайте «Зарядил».'),
        h('div.row', { style: { flexWrap: 'wrap' } }, name, kind, life, h('span.sub', 'дней'),
          h('button.btn.primary', {
            onclick: () => name.value.trim() && act('addManual', { name: name.value.trim(), kind: kind.value, lifeDays: Number(life.value) }),
          }, 'Добавить'))),
      h('div.card',
        h('h2', 'Напоминания'),
        h('div.setting', h('div', h('div.label', 'Порог по умолчанию'), h('div.sub', 'Напомнить, когда заряд опустится до')),
          (() => {
            const i = h('input.input', { type: 'number', min: 5, max: 80, value: ov.settings.threshold, style: { width: '70px' } });
            i.onchange = () => act('setThreshold', null, Number(i.value));
            return h('div.row', i, h('span.sub', '%'));
          })()),
        h('div.setting', h('div', h('div.label', 'Голосом Jarvis'), h('div.sub', 'Кроме уведомления Windows')), toggle(ov.settings.voice, (v) => act('setVoice', v))),
        h('div.setting', h('div', h('div.label', 'Проверять устройства'), h('div.sub', 'Реже — меньше расход батареи и нагрузки')), refreshSelect()),
        h('div.sub', ov.lastPoll ? 'Проверено: ' + time(ov.lastPoll) : 'Ещё не проверяли'))));
}

export default {
  async mount(el) {
    root = el;
    try {
      ov = await call('battery', 'overview');
      if (ov && !ov.lastPoll) ov = await call('battery', 'refresh'); // первый заход: не ждём фонового опроса
    } catch { ov = null; }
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
  },
};
