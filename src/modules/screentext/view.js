// Раздел «Текст с экрана»: кнопка выделения, язык, история распознанного.
import { h, call, toast, icon, fmtTime } from '../../renderer/util.js';

let root = null;

async function render() {
  const o = await call('screentext', 'overview');
  const langName = (l) => ({ ru: 'Русский', 'en-us': 'Английский', en: 'Английский' }[l.toLowerCase()] || l);
  const langSel = h('select.input', {
    onchange: async (e) => { await window.api.invoke('settings:update', { screentext: { lang: e.target.value } }); toast('Сохранено'); },
  }, h('option', { value: 'auto', selected: o.lang === 'auto' }, 'Автоматически (русский читает и латиницу)'),
  o.langs.map((l) => h('option', { value: l.toLowerCase().slice(0, 2), selected: o.lang === l.toLowerCase().slice(0, 2) }, langName(l))));

  const list = o.history.length
    ? h('div.list', o.history.map((it, i) => h('div.list-item', { style: { alignItems: 'flex-start' } },
      h('div.grow', { style: { minWidth: 0 } },
        h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '7.5em', overflow: 'hidden' } }, it.text),
        it.translation ? h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: '6px', color: 'var(--accent)' } }, '🌐 ' + it.translation) : null,
        it.error ? h('div', { style: { marginTop: '6px', color: 'var(--danger)', fontSize: '12px' } }, 'Перевод: ' + it.error) : null,
        h('div.sub', { style: { fontSize: '12px', marginTop: '4px' } }, `${fmtTime(it.ts)} · ${it.lang} · ${it.ms} мс`)),
      h('button.icon-btn', { title: 'Копировать', onclick: async () => { await call('screentext', 'copy', i); toast('Скопировано'); } }, icon('copy')))))
    : h('div.empty', 'Пока ничего не распознано');

  root.replaceChildren(
    h('div.page-head',
      h('h1', 'Текст с экрана'),
      h('span.chip', `Клавиша: ${o.hotkey}`),
      h('span.chip', `Перевод: ${o.translateHotkey}`),
      h('button.btn', { onclick: () => call('screentext', 'start', 'translate') }, 'Перевести область'),
      h('button.btn.primary', { onclick: () => call('screentext', 'start') }, 'Выделить область')),
    h('div.grid.cols-2', { style: { marginBottom: '16px' } },
      h('div.card',
        h('h2', 'Как пользоваться'),
        h('ol', { style: { margin: 0, paddingLeft: '20px', lineHeight: '1.7' } },
          h('li', `Нажмите ${o.hotkey} — экран «замрёт».`),
          h('li', 'Выделите мышью область с текстом (Esc или правая кнопка — отмена).'),
          h('li', 'Текст сразу окажется в буфере обмена — вставьте его Ctrl+V.'),
          h('li', `${o.translateHotkey} — то же, но в буфер попадёт перевод на ${o.translateTo === 'ru' ? 'русский' : o.translateTo}. Переводит нейросеть, выбранная в Jarvis.`)),
        h('div.sub', { style: { marginTop: '10px', fontSize: '12px' } },
          'Распознаёт сама Windows, без интернета. Поверх игры в эксклюзивном полноэкранном режиме не работает — переключите игру в «окно без рамки».')),
      h('div.card',
        h('h2', 'Настройки'),
        h('div.sub', { style: { marginBottom: '6px' } }, 'Язык распознавания'), langSel,
        o.langs.length ? null : h('div', { style: { color: 'var(--warn)', marginTop: '8px' } },
          'В Windows не установлен ни один язык распознавания текста: Параметры → Время и язык → Язык → добавьте «Распознавание текста».'),
        h('div.sub', { style: { marginTop: '10px', fontSize: '12px' } }, 'Клавишу можно сменить в Настройках → Горячие клавиши.'))),
    h('div.card',
      h('div.row.between', { style: { marginBottom: '8px' } }, h('h2', { style: { margin: 0 } }, 'Распознанное'),
        o.history.length ? h('button.btn', { onclick: async () => { await call('screentext', 'clear'); render(); } }, 'Очистить') : null),
      list));
}

export default {
  async mount(el) {
    root = el;
    await render();
  },
  onEvent(type) {
    if (type === 'result' && root) render();
  },
  unmount() {
    root = null;
  },
};
