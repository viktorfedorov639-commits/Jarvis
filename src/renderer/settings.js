// Раздел «Настройки»: тема, трей и автозапуск, модули, горячие клавиши, параметры модулей.
import { h, toggle, toast } from './util.js';
import { MODULES } from './app.js';

// Поле, которое запоминает нажатую комбинацию клавиш в формате Electron (Ctrl+Shift+V).
function hotkeyInput(value, onchange) {
  const input = h('input.input', { value, readOnly: true, style: { width: '170px', cursor: 'pointer' }, title: 'Нажмите и введите комбинацию' });
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Super');
    // Electron понимает не все названия клавиш из браузера: стрелки — Up/Down, запятая — «,» и т. д.
    const key = acceleratorKey(e.code);
    if (!key) return toast('Эту клавишу нельзя назначить — выберите другую', 'error');
    if (!parts.length) return toast('Добавьте хотя бы один модификатор: Ctrl, Alt или Shift', 'error');
    const acc = [...parts, key].join('+');
    input.value = acc;
    onchange(acc);
  });
  return input;
}

const KEY_NAMES = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Enter: 'Return', NumpadEnter: 'Enter',
  Escape: 'Esc', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
};
for (const k of ['Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Pause', 'PrintScreen', 'ScrollLock', 'CapsLock', 'NumLock']) KEY_NAMES[k] = k === 'Pause' ? 'Pause' : k === 'ScrollLock' ? 'Scrolllock' : k === 'CapsLock' ? 'Capslock' : k === 'NumLock' ? 'Numlock' : k;
function acceleratorKey(code) {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return 'num' + m[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return Object.hasOwn(KEY_NAMES, code) ? KEY_NAMES[code] : '';
}

function setting(label, desc, control) {
  return h('div.setting', h('div', h('div.label', label), desc && h('div.sub', desc)), control);
}

function listInput(values, onchange, placeholder) {
  const ta = h('textarea.input', { rows: 3, placeholder, style: { width: '320px', resize: 'vertical' } });
  ta.value = values.join(', ');
  ta.addEventListener('change', () => onchange(ta.value.split(/[,\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean)));
  return ta;
}

function numberInput(value, min, max, onchange) {
  const el = h('input.input', { type: 'number', value, min, max, style: { width: '100px' } });
  el.addEventListener('change', () => {
    const v = Math.max(min, Math.min(max, Number(el.value) || min));
    el.value = v;
    onchange(v);
  });
  return el;
}

// Пункт «Отправить на мой телефон» в новом меню Windows 11 (подписанный пакет DeskPilot).
function modernMenuRow() {
  const info = h('div.sub', 'Проверяю…');
  const btn = h('button.btn.small', { style: { display: 'none' } });
  const draw = (st) => {
    if (!st.available) { info.textContent = 'Только в установленной версии DeskPilot'; return; }
    if (st.installed && !st.works) {
      info.textContent = '⚠️ Пакет установлен, но пункт не загружается — нажмите «Переподключить»';
      btn.textContent = 'Переподключить';
      btn.onclick = () => run('install');
    } else if (st.installed) {
      info.textContent = '✅ Подключён: правый клик по файлу → «Отправить на мой телефон (DeskPilot)»';
      btn.textContent = 'Убрать';
      btn.onclick = () => run('remove');
    } else if (st.trusted) {
      info.textContent = 'Сертификат доверенный — можно подключать';
      btn.textContent = 'Подключить';
      btn.onclick = () => run('install');
    } else {
      info.textContent = 'Нужно один раз добавить сертификат DeskPilot в доверенные (от администратора): ' +
        `Import-Certificate -FilePath "${st.cerPath}" -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople`;
      info.style.userSelect = 'all';
      btn.textContent = 'Проверить снова';
      btn.onclick = () => run('status');
    }
    btn.style.display = '';
  };
  const run = async (action) => {
    btn.disabled = true;
    try { draw(await window.api.invoke('app:modernMenu', action)); } catch (e) { info.textContent = 'Ошибка: ' + (e.message || e); }
    btn.disabled = false;
  };
  run('status');
  return setting('Пункт в новом меню Windows 11', info, btn);
}

export default {
  async mount(root, { settings, updateSettings }) {
    let s = settings;
    const save = async (patch) => {
      s = await updateSettings(patch);
      toast('Сохранено');
    };
    const info = await window.api.invoke('app:info');

    const updRow = () => {
      const statusEl = h('div.sub', 'Ищу свежую сборку в %LOCALAPPDATA%\\DeskPilot\\updates');
      const btn = h('button.btn.primary', {
        onclick: async () => {
          btn.disabled = true;
          try {
            const r = await window.api.invoke('app:checkUpdate');
            statusEl.textContent = r && r.message ? r.message : (r ? r.status : 'ошибка');
            if (r && r.status === 'swapped') toast('Обновление установлено — перезапуск…', 'info');
          } catch (e) { statusEl.textContent = 'Ошибка: ' + (e.message || e); }
          btn.disabled = false;
        },
      }, 'Проверить обновление');
      return setting('Обновление', statusEl, btn);
    };

    const themeTabs = h('div.tabs', ['dark', 'light', 'system'].map((t) =>
      h('button', {
        className: s.theme === t ? 'active' : '',
        onclick: async (e) => {
          await save({ theme: t });
          for (const b of themeTabs.children) b.classList.remove('active');
          e.currentTarget.classList.add('active');
        },
      }, { dark: 'Тёмная', light: 'Светлая', system: 'Как в системе' }[t])));

    root.append(
      h('div.page-head', h('h1', 'Настройки'), h('span.sub', `Версия ${info.version}${info.portable ? ' · portable' : ''}`)),
      h('div.grid.cols-2',
        h('div.card',
          h('h2', 'Общие'),
          setting('Тема оформления', null, themeTabs),
          setting('Запускать вместе с Windows', 'Приложение стартует свёрнутым в трей', toggle(s.autostart, (v) => save({ autostart: v }))),
          setting('Сворачивать в трей при закрытии', 'Крестик прячет окно, модули продолжают работать', toggle(s.closeToTray, (v) => save({ closeToTray: v }))),
          setting('При автозапуске не показывать окно', null, toggle(s.startHidden, (v) => save({ startHidden: v }))),
          setting('«Отправить на телефон» в меню Проводника', 'Правый клик по файлу → Показать дополнительные параметры (или Shift + правый клик)', toggle(s.shellMenu !== false, (v) => save({ shellMenu: v }))),
          modernMenuRow(),
          setting('Shift+C в Проводнике — на телефон', 'Выделите файлы и нажмите Shift+C. Работает только в окне Проводника, в остальных программах клавиши не трогает', toggle(s.explorerHotkey !== false, (v) => save({ explorerHotkey: v }))),
          setting('Папка с данными', 'Всё хранится только на этом компьютере',
            h('button.btn', { onclick: () => window.api.invoke('app:openData') }, 'Открыть')),
          updRow()),
        h('div.card',
          h('h2', 'Модули'),
          MODULES.map((m) => setting(m.title, null, toggle(s.modules[m.id], (v) => save({ modules: { [m.id]: v } }))))),
        h('div.card',
          h('h2', 'Горячие клавиши'),
          setting('История буфера обмена', null, hotkeyInput(s.clipboard.hotkey, (v) => save({ clipboard: { hotkey: v } }))),
          setting('Начать/остановить диктовку', null, hotkeyInput(s.voice.hotkey, (v) => save({ voice: { hotkey: v } }))),
          setting('Сменить язык диктовки', 'RU ↔ EN', hotkeyInput(s.voice.langHotkey, (v) => save({ voice: { langHotkey: v } }))),
          setting('Лаунчер', 'Поиск программ, файлов, калькулятор', hotkeyInput(s.launcher.hotkey, (v) => save({ launcher: { hotkey: v } }))),
          setting('Текст с экрана', 'Выделить область — текст в буфер', hotkeyInput(s.screentext.hotkey, (v) => save({ screentext: { hotkey: v } }))),
          setting('Перевод с экрана', 'Выделить область — перевод в буфер', hotkeyInput(s.screentext.translateHotkey || 'Ctrl+Alt+T', (v) => save({ screentext: { translateHotkey: v } }))),
          setting('Игровой ПК', 'Показать/скрыть окно поверх игры', hotkeyInput(s.hwmon?.hotkey || 'Ctrl+Alt+H', (v) => save({ hwmon: { hotkey: v } })))),
        h('div.card',
          h('h2', 'Таймлайн дня'),
          setting('Записывать заголовки окон', 'Если выключить — сохраняется только программа', toggle(s.timeline.recordTitles, (v) => save({ timeline: { recordTitles: v } }))),
          setting('Простой, минут', 'Без активности дольше — время не считается', numberInput(s.timeline.idleMinutes, 1, 60, (v) => save({ timeline: { idleMinutes: v } }))),
          setting('Исключения', 'Имена exe через запятую — не записываются',
            listInput(s.timeline.exclusions, (v) => save({ timeline: { exclusions: v } }), 'keepass.exe, chrome.exe'))),
        h('div.card',
          h('h2', 'Буфер обмена'),
          setting('Вставка из избранного', 'Ctrl+Alt+1…9 — сразу вставить 1–9-ю запись избранного в текущее окно', toggle(s.clipboard.favHotkeys !== false, (v) => save({ clipboard: { favHotkeys: v } }))),
          setting('Сохранять картинки', null, toggle(s.clipboard.saveImages, (v) => save({ clipboard: { saveImages: v } }))),
          setting('Максимум записей', 'Закреплённые не считаются', numberInput(s.clipboard.maxItems, 20, 5000, (v) => save({ clipboard: { maxItems: v } }))),
          setting('Хранить дней', '0 — без ограничения', numberInput(s.clipboard.keepDays, 0, 3650, (v) => save({ clipboard: { keepDays: v } }))),
          setting('Минимальная длина текста', 'Короче — считается мусором', numberInput(s.clipboard.minLength, 1, 50, (v) => save({ clipboard: { minLength: v } }))),
          setting('Игнорировать программы', 'Имена exe через запятую — их копирование не сохраняется. Пусто — сохраняется всё',
            listInput(s.clipboard.ignoreApps, (v) => save({ clipboard: { ignoreApps: v } }), 'keepass.exe')),
          setting('Не сохранять пароли', 'Пропускать то, что менеджеры паролей помечают как секрет',
            toggle(!!s.clipboard.respectPrivate, (v) => save({ clipboard: { respectPrivate: v } })))),
        h('div.card',
          h('h2', 'Голос и привычки'),
          setting('Язык диктовки', null, h('select.input', {
            onchange: (e) => save({ voice: { lang: e.target.value } }),
          }, h('option', { value: 'ru', selected: s.voice.lang === 'ru' }, 'Русский'), h('option', { value: 'en', selected: s.voice.lang === 'en' }, 'English'))),
          setting('Пробел после фразы', null, toggle(s.voice.addSpace, (v) => save({ voice: { addSpace: v } }))),
          setting('Напоминания о привычках', 'Уведомления Windows', toggle(s.habits.reminders, (v) => save({ habits: { reminders: v } }))))),
    );
  },
};
