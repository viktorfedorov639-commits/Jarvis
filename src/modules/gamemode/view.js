// Раздел «Игровой режим»: что делать при запуске War Thunder, ручное включение, журнал сессий.
import { h, call, toast, fmtTime, fmtDur } from '../../renderer/util.js';

let root = null;

const save = async (p) => { await window.api.invoke('settings:update', { gamemode: p }); toast('Сохранено'); render(); };
const check = (label, desc, value, key) => h('div.setting',
  h('div', h('div.label', label), desc ? h('div.sub', desc) : null),
  h('input', { type: 'checkbox', checked: !!value, onchange: (e) => save({ [key]: e.target.checked }) }));

async function render() {
  if (!root) return;
  const o = await call('gamemode', 'overview');
  if (!root) return;
  const s = o.settings;
  const a = o.active;
  const apps = h('input.input.grow', { value: (s.closeApps || []).join(', '), placeholder: 'например: chrome.exe, Discord.exe' });
  root.replaceChildren(
    h('div.page-head', h('h1', 'Игровой режим'),
      h('span.chip', o.game ? `🎮 ${o.game.name} запущен` : 'игра не запущена'),
      a ? h('button.btn.primary', { onclick: async () => { await call('gamemode', 'off'); render(); } }, 'Выключить режим')
        : h('button.btn', { onclick: async () => { await call('gamemode', 'on'); render(); } }, 'Включить вручную')),
    a ? h('div.card', { style: { marginBottom: '16px', borderColor: 'var(--accent)' } },
      h('h2', `Включён · ${a.game} · ${fmtDur(Date.now() - a.since)}`),
      a.steps.length ? h('ul', { style: { margin: 0, paddingLeft: '20px' } }, a.steps.map((x) => h('li', x))) : h('div.sub', 'Действий не потребовалось')) : null,
    h('div.grid.cols-2', { style: { marginBottom: '16px' } },
      h('div.card',
        h('h2', 'Что делать при запуске игры'),
        check('Включать автоматически', 'Когда запускается War Thunder, выключать — когда игра закрыта', s.auto, 'auto'),
        h('div.setting', h('div', h('div.label', 'Приоритет игры'), h('div.sub', 'Процессор отдаёт игре время в первую очередь')),
          h('select.input', { onchange: (e) => save({ priority: e.target.value }) },
            [['high', 'Высокий'], ['abovenormal', 'Выше среднего'], ['', 'Не менять']].map(([v, t]) => h('option', { value: v, selected: (s.priority || '') === v }, t)))),
        check('Питание: «Высокая производительность»', 'После игры вернётся прежняя схема', s.powerPlan, 'powerPlan'),
        check('Останавливать Локальный ИИ', 'Освобождает видеопамять и процессор', s.stopLocalAi, 'stopLocalAi'),
        check('…и запускать его после игры', null, s.restartLocalAi, 'restartLocalAi'),
        check('Уведомление о включении', null, s.notify, 'notify')),
      h('div.card',
        h('h2', 'Закрывать программы'),
        h('div.sub', { style: { marginBottom: '8px' } }, 'Имена exe через запятую. Программы закрываются обычным способом (как крестиком) и после игры сами не откроются.'),
        h('div.row', apps, h('button.btn', { onclick: () => save({ closeApps: apps.value.split(',').map((x) => x.trim()).filter(Boolean) }) }, 'Сохранить')),
        h('div.sub', { style: { marginTop: '12px', fontSize: '12px' } },
          'Уведомления Windows приглушите сами: Параметры → Система → Уведомления → «Не беспокоить» (Windows включает его в полноэкранных играх автоматически).'))),
    h('div.card',
      h('h2', 'Последние игровые сессии'),
      o.log.length ? h('div.list', o.log.map((x) => h('div.list-item',
        h('div.grow', h('b', x.game), h('div.sub', { style: { fontSize: '12px' } }, x.steps.join('; ') || '—')),
        h('span.sub', `${fmtTime(x.since)} · ${fmtDur(x.until - x.since)}`)))) : h('div.empty', 'Пока не было')));
}

export default {
  async mount(el) { root = el; await render(); },
  onEvent(type) { if (type === 'state') render(); },
  unmount() { root = null; },
};
