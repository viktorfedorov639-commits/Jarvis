// Раздел «Музыка»: Riff — что играет, управление, поиск и запуск трека, установка плагина.
import { h, call, toast } from '../../renderer/util.js';

let root = null;
let ov = null;

const fmt = (s) => `${Math.floor((s || 0) / 60)}:${String((s || 0) % 60).padStart(2, '0')}`;

async function ctl(cmd, arg) {
  const r = await call('music', 'control', cmd, arg);
  if (r && r.ok === false) toast(r.error, 'error');
}

function render() {
  if (!root || !ov) return;
  const np = ov.nowPlaying;
  const t = np?.track;
  const q = h('input.input.grow', { placeholder: 'Что включить: исполнитель, песня…' });
  const play = () => q.value.trim() && ctl('play', q.value.trim()).then(() => toast('Ищу и включаю…'));
  q.addEventListener('keydown', (e) => e.key === 'Enter' && play());
  const status = ov.connected ? ['var(--ok)', 'Riff подключён'] : ov.exe ? ['var(--warn)', 'Riff установлен, но не подключён'] : ['var(--muted)', 'Riff не установлен'];
  root.replaceChildren(
    h('div.page-head', h('h1', 'Музыка'),
      h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: status[0], display: 'inline-block' } }), status[1])),
    h('div.grid.cols-2',
      h('div.card',
        h('h2', 'Сейчас играет'),
        t ? h('div.row', { style: { gap: '14px' } },
          t.cover ? h('img', { src: t.cover, style: { width: '72px', height: '72px', borderRadius: '10px', objectFit: 'cover' } }) : '',
          h('div.grow', h('div', { style: { fontSize: '16px', fontWeight: 600 } }, t.title), h('div.sub', t.artist),
            h('div.sub', `${np.playing ? '▶' : '⏸'} ${fmt(np.position)} / ${fmt(np.duration)}${np.volume != null ? ' · громкость ' + np.volume + '%' : ''}`)))
          : h('div.sub', ov.connected ? 'Ничего не играет' : 'Запустите Riff с плагином DeskPilot Bridge'),
        h('div.row', { style: { marginTop: '14px' } },
          h('button.btn', { onclick: () => ctl('prev') }, '⏮'),
          h('button.btn.primary', { onclick: () => ctl('toggle') }, np?.playing ? '⏸ Пауза' : '▶ Играть'),
          h('button.btn', { onclick: () => ctl('next') }, '⏭'),
          ov.connected && np?.volume != null ? h('input', { type: 'range', min: 0, max: 100, value: np.volume, style: { width: '140px' }, onchange: (e) => ctl('volume', Number(e.target.value)) }) : ''),
        h('div.row', { style: { marginTop: '14px' } }, q, h('button.btn.primary', { disabled: !ov.connected, onclick: play }, 'Включить')),
        h('div.sub', { style: { marginTop: '8px' } }, 'Голосом: «Джарвис, включи Linkin Park — Numb», «Джарвис, пауза», «что сейчас играет?»')),
      h('div.card',
        h('h2', 'Подключение Riff'),
        ov.exe ? h('div.row', h('div.grow.sub.ellipsis', ov.exe), h('button.btn', { onclick: () => call('music', 'launch') }, 'Запустить Riff'))
          : h('div', h('div.sub', 'Riff — бесплатный плеер с библиотекой YouTube Music и SoundCloud (github.com/rootscripts/riff).'),
            h('button.btn.primary', { style: { marginTop: '10px' }, disabled: !!ov.installing, onclick: async () => { toast('Скачиваю установщик Riff…'); await call('music', 'install'); toast('Установщик запущен'); } },
              ov.installing ? `Скачиваю… ${Math.round(ov.installing.got / 1048576)} МБ` : 'Скачать и установить Riff')),
        h('div', { style: { marginTop: '14px' } },
          h('div.label', 'Плагин DeskPilot Bridge — один раз'),
          h('ol.sub', { style: { paddingLeft: '18px', margin: '6px 0' } },
            h('li', 'Нажмите «Сохранить плагин» — файл появится в «Документы\\DeskPilot».'),
            h('li', 'В Riff: Settings → Plugins → Add → выберите этот файл и включите его.'),
            h('li', 'Готово: статус сверху станет «Riff подключён».')),
          h('button.btn', { onclick: async () => { const p = await call('music', 'exportPlugin'); toast('Плагин сохранён: ' + p); } }, 'Сохранить плагин')),
        !ov.bridge ? h('div', { style: { color: 'var(--danger)', marginTop: '10px' } }, 'Порт 47831 занят другой программой — плагин не сможет подключиться.') : '',
        h('div.sub', { style: { marginTop: '10px' } }, 'Без плагина работают пауза и переключение треков (системные медиакнопки).'))));
}

export default {
  async mount(el) {
    root = el;
    ov = await call('music', 'overview');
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
