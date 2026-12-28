// Раздел «Лаунчер»: клавиша, что умеет, состояние индекса, Everything.
import { h, call, toast } from '../../renderer/util.js';

let root = null;

async function render() {
  const o = await call('launcher', 'overview');
  const when = o.indexedAt ? new Date(o.indexedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
  root.replaceChildren(
    h('div.page-head', h('h1', 'Лаунчер'), h('span.chip', `Клавиша: ${o.hotkey}`),
      h('button.btn.primary', { onclick: () => call('launcher', 'show') }, 'Открыть')),
    h('div.grid.cols-2',
      h('div.card',
        h('h2', 'Что ищет'),
        h('ul', { style: { margin: 0, paddingLeft: '20px', lineHeight: '1.7' } },
          h('li', `Программы из меню «Пуск» — ${o.apps}`),
          h('li', o.everything ? 'Файлы на всех дисках — через Everything' : `Файлы в ваших папках — ${o.files.toLocaleString('ru-RU')} (обновлено в ${when})`),
          h('li', 'Разделы и действия DeskPilot: «текст с экрана», «блокировка», «корзина»…'),
          h('li', 'Избранное буфера обмена — Enter вставляет в окно, где вы были'),
          h('li', 'Калькулятор: «2+2*3», «1500*15%», «2^10»'),
          h('li', 'Поиск в интернете — последней строкой')),
        h('div.sub', { style: { marginTop: '10px', fontSize: '12px' } },
          'Можно печатать в неправильной раскладке: «ыеуфь» найдёт Steam. Часто выбираемое поднимается выше.')),
      h('div.card',
        h('h2', 'Поиск файлов'),
        o.everything
          ? h('div', '✅ Everything найден — лаунчер ищет по всем дискам мгновенно. Everything должен быть запущен (он сам стартует с Windows).')
          : h('div',
            h('div.sub', 'Сейчас лаунчер ищет файлы только в папках пользователя:'),
            h('div', { style: { fontSize: '12px', margin: '6px 0 10px' } }, o.roots.map((r) => h('div.ellipsis', r))),
            h('div.sub', 'Everything (бесплатный, voidtools) находит любой файл на всех дисках за миллисекунды.'),
            h('button.btn.primary', {
              style: { marginTop: '10px' },
              onclick: async (e) => {
                e.currentTarget.disabled = true;
                e.currentTarget.textContent = 'Устанавливаю…';
                const ok = await call('launcher', 'installEverything').catch(() => false);
                toast(ok ? 'Everything установлен' : 'Не установлено', ok ? 'info' : 'error');
                render();
              },
            }, 'Установить Everything')),
        h('button.btn', { style: { marginTop: '12px' }, onclick: async () => { await call('launcher', 'reindex'); toast('Обновляю список'); setTimeout(render, 4000); } }, 'Обновить список'))));
}

export default {
  async mount(el) {
    root = el;
    await render();
  },
  unmount() {
    root = null;
  },
};
