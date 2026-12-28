// Раздел «Сеть»: задержка/джиттер/потери до роутера, интернета и сервера игры, трасса, итоги игровых сессий.
import { h, call, toast, fmtTime } from '../../renderer/util.js';

let root = null;
let ov = null;
let traceResult = null;
let sessions = [];
let cardsEl = null;

const COLOR = { good: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--danger)', none: 'var(--muted)' };
const ms = (v) => (v === null || v === undefined ? '—' : v < 1 ? '<1 мс' : `${v} мс`);

// Мини-график последних замеров: столбики, потери — красные риски внизу.
function spark(series) {
  const W = 240;
  const H = 40;
  const ok = series.filter((v) => v !== null);
  const max = Math.max(50, ...ok) * 1.1;
  const step = W / Math.max(series.length, 60);
  const bars = series.map((v, i) => {
    const x = (i * step).toFixed(1);
    if (v === null) return `<rect x="${x}" y="${H - 4}" width="${Math.max(1, step - 0.5)}" height="4" fill="var(--danger)"/>`;
    const hgt = Math.max(1.5, (v / max) * (H - 2));
    return `<rect x="${x}" y="${(H - hgt).toFixed(1)}" width="${Math.max(1, step - 0.5)}" height="${hgt.toFixed(1)}" fill="var(--accent)" opacity=".75"/>`;
  }).join('');
  const el = h('div', { style: { marginTop: '8px' } });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:40px;display:block;background:var(--panel-2);border-radius:6px">${bars}</svg>`;
  return el;
}

function card(t) {
  const s = t.stats;
  return h('div.card', { style: { padding: '12px 14px' } },
    h('div.row.between',
      h('div', { style: { minWidth: 0 } },
        h('b', t.name), h('div.sub.ellipsis', { style: { fontSize: '12px' } }, `${t.kind === 'http' ? 'HTTP' : 'пинг'} · ${t.shown}`)),
      h('div', { style: { fontSize: '26px', fontWeight: 700, color: COLOR[t.grade] } }, s.last === null ? (s.count ? '×' : '…') : s.last < 1 ? '<1' : s.last)),
    h('div.row', { style: { gap: '14px', fontSize: '13px', marginTop: '6px', flexWrap: 'wrap' } },
      h('span', h('span.sub', 'среднее '), ms(s.avg)),
      h('span', h('span.sub', 'джиттер '), ms(s.jitter)),
      h('span', h('span.sub', 'потери '), s.loss === null ? '—' : `${s.loss}%`),
      h('span', h('span.sub', 'мин/макс '), s.min === null ? '—' : `${s.min}/${s.max}`)),
    spark(t.series),
    h('div.row', { style: { marginTop: '8px', gap: '6px' } },
      t.kind === 'icmp' ? h('button.btn.small', { disabled: !!(ov && ov.tracing), onclick: () => runTrace(t.host) }, 'Трасса') : null,
      !t.game ? h('button.btn.small', { onclick: async () => { ov = await call('network', 'remove', t.id); draw(); } }, 'Убрать') : h('span.chip', 'найден автоматически')));
}

async function runTrace(host) {
  traceResult = { pending: true, host };
  draw();
  try {
    traceResult = await call('network', 'trace', host);
  } catch (e) {
    traceResult = null;
    toast(e.message || String(e), 'error');
  }
  draw();
}

function traceCard() {
  if (!traceResult) return null;
  if (traceResult.pending) return h('div.card', { style: { marginTop: '16px' } }, h('h2', `Трасса до ${traceResult.host}`), h('div.sub', `⏳ ${ov && ov.tracing ? ov.tracing.step : 'строю'}… около 20 секунд`));
  const r = traceResult;
  return h('div.card', { style: { marginTop: '16px' } },
    h('div.row.between', h('h2', { style: { margin: 0 } }, `Трасса до ${r.host}`), h('button.btn.small', { onclick: () => { traceResult = null; draw(); } }, 'Закрыть')),
    r.viaVpn ? h('div', { style: { color: 'var(--warn)', margin: '8px 0' } }, `Трафик идёт через VPN (${r.viaVpn}) — узлы за туннелем не видны. Выключите VPN, чтобы увидеть настоящий путь.`) : null,
    h('div.list', { style: { marginTop: '8px' } }, r.hops.map((x) => h('div.list-item',
      h('span.sub', { style: { width: '28px' } }, String(x.ttl)),
      h('span.grow', x.addr || '* (узел не отвечает)'),
      h('span', { style: { width: '90px', textAlign: 'right' } }, ms(x.avg)),
      h('span', { style: { width: '90px', textAlign: 'right', color: x.loss > 0 ? 'var(--warn)' : '' } }, x.loss === null ? '' : `потери ${x.loss}%`)))),
    h('div.sub', { style: { marginTop: '8px', fontSize: '12px' } }, r.reached
      ? 'Потери только на промежуточном узле при нормальном последнем — обычно не проблема: узлы часто занижают приоритет ответов на пинг.'
      : 'До адреса не дошли: он или узлы по пути не отвечают на пинг.'));
}

function sessionsCard() {
  if (!sessions.length) return null;
  return h('div.card', { style: { marginTop: '16px' } },
    h('h2', 'Игровые сессии'),
    h('div.list', sessions.slice(0, 10).map((s) => h('div.list-item', { style: { alignItems: 'flex-start' } },
      h('div', { style: { width: '170px', flex: 'none' } }, h('b', s.game), h('div.sub', { style: { fontSize: '12px' } },
        `${new Date(s.start).toLocaleDateString('ru-RU')} ${fmtTime(s.start)}–${fmtTime(s.end)}`)),
      h('div.grow', s.summary.map((x) => h('div', { style: { fontSize: '13px' } },
        `${x.name}: ${ms(x.avg)}, джиттер ${ms(x.jitter)}, потери ${x.loss}%`)))))));
}

function draw() {
  if (!root || !ov) return;
  const input = h('input.input', { placeholder: 'Адрес (1.1.1.1, ya.ru) или ссылка http://…', style: { width: '320px' } });
  const add = async () => {
    try { ov = await call('network', 'add', input.value); draw(); } catch (e) { toast(e.message, 'error'); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  const toggle = (label, on, key) => h('label.row', { style: { gap: '6px', cursor: 'pointer' } },
    h('input', { type: 'checkbox', checked: on, onchange: async (e) => { ov = await call('network', 'setOptions', { [key]: e.target.checked }); draw(); } }), label);
  const vpn = ov.route && ov.route.via && !ov.route.viaPhysical;
  cardsEl = h('div.grid.cols-3', ov.targets.map(card));
  root.replaceChildren(
    h('div.page-head', h('h1', 'Сеть'),
      ov.game ? h('span.chip', { style: { color: 'var(--ok)' } }, `🎮 ${ov.game.label}: меряю сервер`) : null,
      h('span.chip', ov.running ? '● Замер идёт' : '○ Замер на паузе')),
    vpn ? h('div.card', { style: { marginBottom: '16px', borderColor: 'var(--warn)' } },
      h('b', `Интернет идёт через VPN «${ov.route.via}»`),
      h('div.sub', { style: { marginTop: '4px' } }, 'Весь трафик, включая игру, проходит через туннель — это добавляет задержку. Пинг до адресов в интернете через туннель не проходит, поэтому для сайтов замер идёт по времени ответа HTTP. Чтобы игра шла напрямую, добавьте её в исключения VPN или выключайте VPN на время игры.')) : null,
    cardsEl,
    h('div.row', { style: { marginTop: '14px', flexWrap: 'wrap', gap: '10px' } }, input, h('button.btn', { onclick: add }, 'Добавить'),
      toggle('Следить во время игры', ov.duringGame, 'duringGame'), toggle('Следить всегда (в фоне)', ov.background, 'background')),
    ...[traceCard(), sessionsCard()].filter(Boolean));
}

export default {
  async mount(el) {
    root = el;
    ov = await call('network', 'watch', true);
    sessions = await call('network', 'sessions');
    draw();
  },
  onEvent(type, data) {
    if (type !== 'tick' || !root) return;
    const tracingChanged = !!(ov && ov.tracing) !== !!data.tracing || (ov && ov.tracing && data.tracing && ov.tracing.step !== data.tracing.step);
    const runningChanged = !!(ov && ov.running) !== !!data.running || !!(ov && ov.game) !== !!data.game;
    const sameTargets = ov && ov.targets.map((t) => t.id).join() === data.targets.map((t) => t.id).join();
    ov = data;
    // Частое обновление — только карточки, чтобы не сбрасывать поле ввода.
    if (sameTargets && cardsEl && !tracingChanged && !runningChanged) cardsEl.replaceChildren(...ov.targets.map(card));
    else draw();
  },
  unmount() {
    if (root) call('network', 'watch', false);
    root = null;
    cardsEl = null;
  },
};
