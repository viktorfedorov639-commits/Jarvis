// Настройки Jarvis: нейросеть и ключи, картинки, голос, распознавание и активация.
import { h, call, toast, toggle } from '../../renderer/util.js';

const nf = new Intl.NumberFormat('ru-RU');
const fmtRub = (n) => (Number(n) || 0).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' ₽';
export function usageShort(u) {
  if (!u) return '';
  return `Сегодня: ${nf.format(u.today.total)} ток. ≈ ${fmtRub(u.today.rub)}`;
}
export function usageLine(u) {
  if (!u) return 'Пока нет данных';
  const parts = [
    `Сегодня: ${nf.format(u.today.total)} ток. ≈ ${fmtRub(u.today.rub)}`,
    `за месяц: ${nf.format(u.month.total)} ток. ≈ ${fmtRub(u.month.rub)}`,
  ];
  if (u.last) parts.push(u.last.noUsage ? 'последний запрос: API не вернул usage' : `последний: ${nf.format(u.last.prompt)} вход / ${nf.format(u.last.completion)} выход`);
  if (u.month.cacheHit) parts.push(`вход из кэша: ${nf.format(u.month.cacheHit)}`);
  if (u.month.reasoning) parts.push(`размышления: ${nf.format(u.month.reasoning)}`);
  if (u.month.searches) parts.push(`поисков в сети: ${nf.format(u.month.searches)}`);
  return parts.join(' · ');
}
function balanceLine(b) {
  if (!b || !Array.isArray(b.infos) || !b.infos.length) return '';
  return b.infos.map((x) => `${(Number(x.total) || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${x.currency}${b.available === false ? ' (недостаточно)' : ''}`).join(' · ');
}

function setting(label, desc, control) {
  return h('div.setting', h('div', h('div.label', label), desc && h('div.sub', desc)), control);
}

function select(options, value, onchange, width = '240px') {
  return h('select.input', { style: { width }, onchange: (e) => onchange(e.target.value) },
    options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
}

// Горячая клавиша: можно одиночную F1–F24/Pause/ScrollLock или комбинацию с модификаторами.
function hotkeyInput(value, onchange) {
  const input = h('input.input', { value, readOnly: true, style: { width: '170px', cursor: 'pointer' }, title: 'Нажмите и введите клавишу' });
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Super');
    let key = e.code.replace(/^Key/, '').replace(/^Digit/, '');
    if (key === 'Pause') key = 'Pause';
    if (key === 'ScrollLock') key = 'Scrolllock';
    const solo = /^(F\d{1,2}|Pause|Scrolllock|Insert)$/.test(key);
    if (!parts.length && !solo) return toast('Одиночной можно только F1–F24, Pause, ScrollLock или Insert; иначе добавьте Ctrl/Alt/Shift', 'error');
    const acc = [...parts, key].join('+');
    input.value = acc;
    onchange(acc);
  });
  return input;
}

function aiCard(ov, s, save, refresh) {
  const p = ov.catalog.find((x) => x.id === s.provider) || ov.catalog[0];
  const keyInput = h('input.input', { type: 'password', placeholder: ov.keys[p.id] ? `Сохранён: ${ov.keys[p.id]}` : 'Вставьте ключ API', style: { width: '260px' } });
  const list = h('datalist', { id: 'jv-models' });
  const model = h('input.input', { value: s.models[p.id] || p.model, placeholder: p.needBase ? 'Например, deepseek-flash' : '', style: { width: '260px' }, list: 'jv-models' });
  model.setAttribute('list', 'jv-models');
  model.addEventListener('change', () => save({ models: { [p.id]: model.value.trim() } }));
  const baseUrl = h('input.input', { value: s.customBase || '', placeholder: 'https://api.example.com/v1', style: { width: '260px' } });
  baseUrl.addEventListener('change', () => save({ customBase: baseUrl.value.trim() }));
  const testOut = h('span.sub');
  const imgP = ov.catalog.find((x) => x.id === s.imageProvider);
  const imgModel = h('input.input', { value: s.imageModels[s.imageProvider] || imgP?.image || '', style: { width: '220px' } });
  imgModel.addEventListener('change', () => save({ imageModels: { [s.imageProvider]: imgModel.value.trim() } }));
  const address = h('input.input', { value: s.address, style: { width: '140px' } });
  address.addEventListener('change', () => save({ address: address.value.trim() || 'сэр' }));
  const bal = balanceLine(ov.balance);

  return h('div.card',
    h('h2', 'Нейросеть'),
    setting('Мозг Jarvis', 'Ответы, команды, напоминания',
      select(ov.catalog.map((c) => [c.id, (ov.keys[c.id] || c.noKey || c.optionalKey ? '✓ ' : '') + c.title]), p.id, async (v) => { await save({ provider: v }); refresh(); }, '280px')),
    p.needBase ? setting('Адрес API (Base URL)', 'Свой OpenAI-совместимый шлюз — адрес из личного кабинета продавца', baseUrl) : null,
    p.noKey ? setting('Ключ не нужен', 'Установите Ollama и скачайте модель: ollama pull qwen2.5:14b', h('span'))
      : setting(p.optionalKey ? 'Ключ API (необязательно)' : 'Ключ API', p.keyUrl
        ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('jarvis', 'openKeyPage', p.id); } }, p.optionalKey ? 'Открыть панель OmniRoute' : 'Где взять ключ')
        : h('span.sub', 'Ключ выдаёт ваш провайдер или шлюз'),
        h('div.row', keyInput, h('button.btn', {
          onclick: async () => {
            ov.keys = await call('jarvis', 'setKey', p.id, keyInput.value);
            toast(keyInput.value ? 'Ключ сохранён (зашифрован Windows)' : 'Ключ удалён');
            refresh();
          },
        }, 'Сохранить'))),
    setting('Модель', p.needBase ? 'Имя модели из вашего тарифа (можно запросить список)' : 'Можно вписать любую модель провайдера',
      h('div.row', model, list, h('button.btn.small', {
        onclick: async () => {
          const ids = await call('jarvis', 'models', p.id);
          list.replaceChildren(...ids.map((id) => h('option', { value: id })));
          toast(`Моделей: ${ids.length}. Выберите в поле «Модель»`);
          model.focus();
        },
      }, 'Список'))),
    setting('Проверка связи', null, h('div.row', testOut, h('button.btn.small', {
      onclick: async () => {
        testOut.textContent = 'Проверяю…';
        try {
          const r = await call('jarvis', 'test', p.id);
          testOut.textContent = `✓ ответ за ${r.ms} мс`;
        } catch {
          testOut.textContent = '✗ не отвечает';
        }
      },
    }, 'Проверить'))),
    setting('Картинки рисует', 'Нужен ключ этого провайдера',
      select(ov.imageProviders.map((id) => [id, ov.catalog.find((c) => c.id === id).title]), s.imageProvider, async (v) => { await save({ imageProvider: v }); refresh(); }, '200px')),
    setting('Модель картинок', null, imgModel),
    setting('Обращение', 'Как Jarvis зовёт вас', address),
    setting('Расход токенов', 'Вход + выход по ответам API; оценка по 1 ₽ за 1 млн токенов (jarvis/usage.json)', h('div.sub', usageLine(ov.usage))),
    bal ? setting('Баланс DeepSeek', 'Остаток на официальном аккаунте, проверяется раз в час', h('div', bal)) : null);
}

function voiceCard(ov, s, save, refresh) {
  const t = s.tts;
  const saveTts = (patch) => save({ tts: patch });
  const engineTabs = h('div.tabs', [['piper', 'Piper (локально)'], ['gemini', 'Gemini'], ['windows', 'Windows'], ['openai', 'OpenAI'], ['elevenlabs', 'ElevenLabs']].map(([id, label]) =>
    h('button', { className: t.engine === id ? 'active' : '', onclick: async () => { await saveTts({ engine: id }); refresh(); } }, label)));
  const rows = [];
  const errText = (e) => String((e && e.message) || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
  if (t.engine === 'piper') {
    const st = ov.clone || {};
    if (st.installed) {
      rows.push(h('div.sub', { style: { margin: '8px 0' } }, 'Русская речь звучит готовым голосом Джарвиса (локальный клон, файл data\\jarvis\\clone\\reference.wav) автоматически — выбирать ничего не нужно. Список русских голосов ниже и английский голос работают как обычно.'));
    }
    // Каждый локальный голос можно прослушать: если он ещё не скачан, кнопка ▶ сначала скачает его.
    const voiceList = (title, lang, key) => h('div', { style: { marginTop: '8px' } }, h('div.label', title),
      h('div.list', Object.entries(ov.piperVoices).filter(([, v]) => v.lang === lang).map(([id, v]) => {
        const play = h('button.btn.small', {
          title: ov.setup.voices[id] ? 'Прослушать' : 'Скачать и прослушать',
          onclick: async () => {
            play.disabled = true;
            try {
              if (!ov.setup.voices[id]) {
                toast('Скачиваю голос…');
                ov.setup = await call('jarvis', 'installVoice', id);
                toast('Голос скачан');
                refresh();
              }
              await call('jarvis', 'previewVoice', id, 'piper');
            } catch (e) {
              toast('Не удалось: ' + errText(e), 'error');
              play.disabled = false;
            }
          },
        }, '▶');
        return h('div.list-item',
          h('input', {
            type: 'radio', name: 'jv-piper-' + lang, checked: t[key] === id,
            onchange: async () => {
              await saveTts({ [key]: id });
              if (!ov.setup.voices[id]) {
                toast('Скачиваю голос…');
                try {
                  ov.setup = await call('jarvis', 'installVoice', id);
                  toast('Голос скачан');
                } catch (e) {
                  toast('Не удалось скачать голос: ' + errText(e), 'error');
                }
              }
              refresh();
            },
          }),
          h('div.grow', v.title + (ov.setup.voices[id] ? '' : ' · не скачан')),
          play);
      })));
    rows.push(voiceList('Русские голоса', 'ru', 'voiceRu'), voiceList('Английские голоса', 'en', 'voiceEn'));
  }
  if (t.engine === 'windows') {
    const ru = h('select.input', { style: { width: '240px' } });
    const en = h('select.input', { style: { width: '240px' } });
    const winList = h('div.list', h('div.sub', 'Загружаю голоса…'));
    call('jarvis', 'windowsVoices').then((vs) => {
      const fill = (sel, val) => sel.replaceChildren(h('option', { value: '' }, 'По умолчанию'), ...vs.map((v) => h('option', { value: v.name, selected: v.name === val }, `${v.name} (${v.culture})`)));
      fill(ru, t.windowsVoiceRu);
      fill(en, t.windowsVoiceEn);
      if (!vs.length) {
        winList.replaceChildren(h('div.sub', 'В Windows не найдено установленных голосов'));
        return;
      }
      winList.replaceChildren(...vs.map((v) => {
        const play = h('button.btn.small', {
          title: 'Прослушать',
          onclick: async () => {
            play.disabled = true;
            try { await call('jarvis', 'previewVoice', v.name, 'windows', v.culture); }
            catch (e) { toast('Не удалось: ' + errText(e), 'error'); }
            finally { play.disabled = false; }
          },
        }, '▶');
        return h('div.list-item', h('div.grow', `${v.name} (${v.culture})`), play);
      }));
    }).catch(() => {
      winList.replaceChildren(h('div.sub', 'Не удалось получить список голосов Windows'));
    });
    ru.onchange = () => saveTts({ windowsVoiceRu: ru.value });
    en.onchange = () => saveTts({ windowsVoiceEn: en.value });
    rows.push(setting('Голос для русского', 'Голоса, установленные в Windows', ru), setting('Голос для английского', null, en),
      h('div', { style: { marginTop: '8px' } }, h('div.label', 'Проверить голоса Windows'), winList));
  }
  if (t.engine === 'gemini') {
    const group = (title, list) => h('div', { style: { marginTop: '8px' } }, h('div.label', title),
      h('div.list', list.map((v) => h('div.list-item',
        h('input', { type: 'radio', name: 'gv', checked: t.geminiVoice === v.id, onchange: async () => { await saveTts({ geminiVoice: v.id }); refresh(); } }),
        h('div.grow', v.title),
        h('button.btn.small', { title: 'Прослушать', onclick: () => call('jarvis', 'previewVoice', v.id) }, '▶')))));
    rows.push(h('div.sub', 'Нужен ключ Gemini из раздела «Нейросеть». Голоса говорят по-русски.'),
      group('Мужские — спокойные, низкие', ov.geminiVoices.male),
      group('Женские — приятные, высокие', ov.geminiVoices.female));
  }
  if (t.engine === 'openai') {
    rows.push(setting('Голос OpenAI', 'Использует ключ OpenAI из раздела «Нейросеть»', select(ov.openaiVoices.map((v) => [v, v]), t.openaiVoice, (v) => saveTts({ openaiVoice: v }), '160px')));
  }
  if (t.engine === 'elevenlabs') {
    const key = h('input.input', { type: 'password', placeholder: ov.keys.elevenlabs ? `Сохранён: ${ov.keys.elevenlabs}` : 'Ключ ElevenLabs', style: { width: '200px' } });
    const sel = h('select.input', { style: { width: '220px' } }, h('option', { value: t.elevenVoice }, t.elevenVoice || 'Сначала загрузите список'));
    sel.onchange = () => saveTts({ elevenVoice: sel.value });
    rows.push(
      setting('Ключ ElevenLabs', h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('jarvis', 'openKeyPage', 'elevenlabs'); } }, 'Где взять ключ'),
        h('div.row', key, h('button.btn', { onclick: async () => { ov.keys = await call('jarvis', 'setKey', 'elevenlabs', key.value); toast('Сохранено'); } }, 'Сохранить'))),
      setting('Голос', 'Сотни голосов, говорят и по-русски', h('div.row', sel, h('button.btn.small', {
        onclick: async () => {
          const vs = await call('jarvis', 'elevenVoices');
          sel.replaceChildren(...vs.map((v) => h('option', { value: v.id, selected: v.id === t.elevenVoice }, v.name)));
          if (!t.elevenVoice && vs[0]) saveTts({ elevenVoice: vs[0].id });
        },
      }, 'Список'))));
  }
  const rate = h('input', { type: 'range', min: 0.7, max: 1.4, step: 0.05, value: t.rate, style: { width: '160px' } });
  rate.onchange = () => saveTts({ rate: Number(rate.value) });
  return h('div.card',
    h('h2', 'Голос Jarvis'),
    h('div', { style: { marginBottom: '6px' } }, engineTabs),
    ...rows,
    setting('Скорость речи', null, rate),
    setting('Готовые реплики', ov.phrases.length ? `Найдено фраз: ${ov.phrases.length} — звучат записью, когда ответ совпадает` : 'Папка с аудиофайлами: имя файла = текст фразы',
      toggle(s.phrases?.enabled !== false, (v) => save({ phrases: { enabled: v } }))),
    (() => {
      const dirInput = h('input.input', { value: s.phrases?.dir || '', placeholder: 'Папка с mp3/wav', style: { width: '100%' } });
      dirInput.addEventListener('change', async () => { await save({ phrases: { dir: dirInput.value.trim() } }); refresh(); });
      return h('div', { style: { margin: '-4px 0 8px' } }, dirInput);
    })(),
    setting('Отвечать голосом', null, toggle(s.speak, (v) => save({ speak: v }))),
    h('div.row', { style: { marginTop: '10px' } },
      h('button.btn', { onclick: () => call('jarvis', 'preview', 'Добрый день, сэр. Все системы в норме, напоминания под контролем.') }, 'Прослушать RU'),
      h('button.btn', { onclick: () => call('jarvis', 'preview', 'Good evening, sir. All systems are online.') }, 'Прослушать EN')));
}

function listenCard(ov, s, save) {
  const w = s.whisper;
  const silence = h('input.input', { type: 'number', min: 600, max: 4000, step: 100, value: s.silenceMs, style: { width: '100px' } });
  silence.onchange = () => save({ silenceMs: Math.max(600, Math.min(4000, Number(silence.value) || 1300)) });
  // Выбор микрофона: список входов Windows. Пусто — системный вход по умолчанию.
  const micSel = h('select.input', { style: { width: '300px' } }, h('option', { value: '' }, 'По умолчанию (как в Windows)'));
  const micNote = h('div.sub', '');
  const fillMics = async () => {
    const cur = s.mic || '';
    let list = [];
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* список недоступен */ }
    const seen = new Set();
    const opts = [['', 'По умолчанию (как в Windows)']];
    let n = 0;
    for (const d of list) {
      if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications' || seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      n++;
      opts.push([d.deviceId, d.label || `Микрофон ${n}`]);
    }
    if (cur && !seen.has(cur)) opts.push([cur, 'Сохранённый микрофон (сейчас не найден)']);
    micSel.replaceChildren(...opts.map(([v, t]) => h('option', { value: v, selected: v === cur }, t)));
    micNote.textContent = !cur
      ? 'Сейчас используется вход по умолчанию из Windows'
      : seen.has(cur)
        ? 'Jarvis слушает выбранный микрофон; если он отключится — перейдёт на вход по умолчанию'
        : 'Выбранный микрофон сейчас не найден — Jarvis слушает вход по умолчанию';
  };
  micSel.onchange = () => save({ mic: micSel.value });
  fillMics();
  return h('div.card',
    h('h2', 'Распознавание и активация'),
    setting('Микрофон', null, h('div', h('div.row', micSel, h('button.btn.small', { onclick: fillMics, title: 'Обновить список' }, '↻')), micNote)),
    setting('Слово «Джарвис»', 'Микрофон постоянно ждёт слово — локально, ничего не отправляется', toggle(s.wakeWord, (v) => save({ wakeWord: v }))),
    setting('Клавиша вызова', 'Слушает сразу, без слова «Джарвис». Повторное нажатие — закончить', hotkeyInput(s.hotkey, (v) => save({ hotkey: v }))),
    setting('Модель Whisper', 'Точнее — больше и медленнее',
      select(Object.entries(ov.whisperModels).map(([id, m]) => [id, `${m.title} · ${m.mb} МБ`]), w.model, (v) => save({ whisper: { model: v } }), '300px')),
    setting('Где считать', `Сейчас: ${ov.whisperBuilds[ov.build]?.title}`,
      select([['auto', 'Автоматически'], ['cuda', 'Видеокарта NVIDIA'], ['cpu', 'Процессор']], w.build, (v) => save({ whisper: { build: v } }), '200px')),
    setting('Язык речи', null, select([['auto', 'Русский + English (авто)'], ['ru', 'Только русский'], ['en', 'Only English']], w.language, (v) => save({ whisper: { language: v } }), '220px')),
    setting('Пауза конца фразы, мс', 'Сколько тишины ждать, прежде чем отвечать', silence),
    setting('Рамка и текст на экране', 'Белая подсветка по краям, пока слушает', toggle(s.overlay, (v) => save({ overlay: v }))),
    setting('Подтверждать опасные команды', 'Удаление, реестр, выключение, запуск от администратора', toggle(s.confirmDangerous, (v) => save({ confirmDangerous: v }))));
}

// Windows-MCP: дерево элементов UI Automation без снимков экрана.
function winmcpCard(ov, refresh) {
  const w = ov.winmcp || {};
  const out = h('span.sub', w.installed ? (w.running ? '✓ установлен, сервер запущен' : '✓ установлен') : 'не установлен');
  const btn = h('button.btn.small', {
    disabled: w.busy,
    onclick: async () => {
      btn.disabled = true;
      out.textContent = 'Устанавливаю Windows-MCP (Python 3.14 и зависимости)…';
      try {
        const r = await call('jarvis', 'winmcpInstall');
        out.textContent = r.installed ? '✓ установлен' : 'не установлен';
        toast('Windows-MCP установлен');
        refresh();
      } catch (e) {
        out.textContent = '✗ ' + (e.message || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        btn.disabled = false;
      }
    },
  }, w.installed ? 'Обновить' : 'Установить');
  return h('div.card',
    h('h2', 'Агент без скриншотов (Windows-MCP)'),
    h('div.sub', { style: { marginBottom: '10px' } }, 'Windows-MCP (CursorTouch, MIT) — MCP-сервер с UI Automation: отдаёт Jarvis текстовое дерево окон и элементов с метками [#N], по которым можно нажимать кнопки, вводить текст, переключать окна и ждать появления элементов. По умолчанию работает без снимков экрана: Snapshot вызывается с use_vision=false, а Screenshot, PowerShell, FileSystem, Registry и Process отключены. Для игр и картинок остаются снимки экрана; Freefall — как экранный агент для сложных задач внутри одной программы.'),
    setting('Windows-MCP', null, h('div.row', out, btn)));
}

// Freefall: Jarvis передаёт задачи внутри запущенных программ открытому агенту Freefall (UI Automation).
function agentCard(ov, refresh) {
  const f = ov.freefall || {};
  const out = h('span.sub', f.installed ? '✓ установлен' : 'не установлен — Jarvis работает по снимкам экрана');
  const btn = h('button.btn.small', {
    disabled: f.busy,
    onclick: async () => {
      btn.disabled = true;
      out.textContent = 'Скачиваю установщик с GitHub, проверяю контрольную сумму…';
      try {
        const r = await call('jarvis', 'freefallInstall');
        out.textContent = r.installed ? '✓ установлен' : 'не установлен';
        toast('Freefall установлен');
        refresh();
      } catch (e) {
        out.textContent = '✗ ' + (e.message || e).replace(/^Error invoking remote method[^:]*: (Error: )?/, '');
        btn.disabled = false;
      }
    },
  }, f.installed ? 'Переустановить' : 'Скачать (≈31 МБ)');
  return h('div.card',
    h('h2', 'Агент Freefall'),
    h('div.sub', { style: { marginBottom: '10px' } }, 'Freefall (открытый код, MIT) — голосовой и экранный агент. Jarvis передаёт ему задачу внутри одной запущенной программы: Freefall сам смотрит на экран, нажимает кнопки и печатает через UI Automation, не двигая мышь. Для игр, лаунчеров и задач в нескольких программах остаются снимки экрана. Работает через ключ DeepSeek из раздела «Нейросеть» (deepseek-flash видит экран).'),
    setting('Freefall', null, h('div.row', out, btn)));
}

export default function settingsCards(ov, ctx, save, refresh) {
  const s = ctx.settings.jarvis;
  const wrapped = async (patch) => {
    await save(patch);
    toast('Сохранено');
  };
  return [aiCard(ov, s, wrapped, refresh), voiceCard(ov, s, wrapped, refresh), listenCard(ov, s, wrapped), winmcpCard(ov, refresh), agentCard(ov, refresh)];
}
