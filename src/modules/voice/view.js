// Интерфейс голосового ввода: состояние, язык, горячие клавиши, последние фразы.
import { h, call, fmtTime } from '../../renderer/util.js';

let root = null;
let state = null;
let settings = null;
const recent = [];

function statusText(s) {
  if (s.error) return ['var(--danger)', s.error];
  if (s.loading) return ['var(--warn)', 'Загрузка модели…'];
  if (s.listening) return ['var(--ok)', 'Слушаю — говорите'];
  return ['var(--muted)', 'Ожидание'];
}

function render() {
  const [color, text] = statusText(state);
  const langBtn = (lang, label) => h('button', {
    className: state.lang === lang ? 'active' : '',
    onclick: async () => { await call('voice', 'setLang', lang); state.lang = lang; render(); },
  }, label);
  root.replaceChildren(
    h('div.page-head', h('h1', 'Голосовой ввод')),
    h('div.grid.cols-2',
      h('div.card',
        h('h2', 'Диктовка'),
        h('div.row', { style: { marginBottom: '14px' } },
          h('div', { style: { width: '12px', height: '12px', borderRadius: '50%', background: color } }),
          h('div', text)),
        h('button.btn.primary', { style: { fontSize: '15px', padding: '10px 18px' }, onclick: () => call('voice', 'toggle') },
          state.listening || state.loading ? '■ Остановить' : '🎙 Начать диктовку'),
        h('div.sub', { style: { marginTop: '12px' } },
          `Горячая клавиша: ${settings.voice.hotkey}. Текст печатается в окно, которое сейчас активно. `,
          'Нажмите клавишу, говорите, нажмите ещё раз — чтобы закончить.')),
      h('div.card',
        h('h2', 'Язык распознавания'),
        h('div.tabs', langBtn('ru', 'Русский'), langBtn('en', 'English')),
        h('div.sub', { style: { marginTop: '12px' } }, `Переключить на лету: ${settings.voice.langHotkey}`),
        h('div.sub', { style: { marginTop: '8px' } },
          'Распознавание работает полностью офлайн (Vosk). Звук не записывается на диск и не отправляется в интернет. ',
          'Первый запуск модели занимает 10–60 секунд, дальше — пара секунд.')),
      h('div.card',
        h('h2', 'Последние фразы'),
        recent.length ? h('div.list', recent.map((r) => h('div.list-item', h('span.sub', fmtTime(r.ts)), h('div.grow', r.text))))
          : h('div.sub', 'Здесь появятся распознанные фразы этого сеанса'))));
}

export default {
  async mount(el, ctx) {
    root = el;
    settings = ctx.settings;
    state = await call('voice', 'status');
    render();
  },
  onEvent(type, data) {
    if (type === 'state') state = data;
    if (type === 'text') {
      recent.unshift({ ts: Date.now(), text: data });
      recent.length = Math.min(recent.length, 20);
    }
    render();
  },
};
