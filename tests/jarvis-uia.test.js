// Агент Jarvis через UI Automation: читает окно текстовым деревом и нажимает элементы
// без снимков экрана. Electron подменён; проверяется, что снимок экрана не делается.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const handlers = {};
let shots = 0;

class FakeWindow {
  constructor() {
    this.webContents = {
      isLoading: () => false,
      once() {},
      send: (ch, data) => { if (ch === 'jarvis:cmd' && data.cmd === 'play') setTimeout(() => handlers['jarvis:ear'](null, { type: 'played', id: data.id }), 10); },
    };
  }
  loadURL() {}
  on() {}
  setAlwaysOnTop() {}
  setIgnoreMouseEvents() {}
  setVisibleOnAllWorkspaces() {}
  setContentProtection() {}
  isVisible() { return false; }
  showInactive() {}
  hide() {}
  getBounds() { return { x: 0, y: 0, width: 1, height: 1 }; }
  setBounds() {}
  isDestroyed() { return false; }
  destroy() {}
}

const display = { id: 7, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
const electron = {
  app: { isPackaged: false },
  protocol: {},
  globalShortcut: { register: () => true, unregister() {} },
  ipcMain: { on: (ch, fn) => { handlers[ch] = fn; }, removeListener() {} },
  Notification: class { static isSupported() { return false; } },
  shell: {},
  clipboard: {},
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: FakeWindow,
  screen: { getPrimaryDisplay: () => display, getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  desktopCapturer: { getSources: async () => { shots++; throw new Error('снимок экрана не должен делаться'); } },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};

const store = require('../src/main/store');
const { DEFAULTS } = require('../src/main/settings');
const providers = require('../src/modules/jarvis/providers');
const tts = require('../src/modules/jarvis/tts');
const actions = require('../src/modules/jarvis/actions');
const brain = require('../src/modules/jarvis/brain');
const jarvis = require('../src/modules/jarvis/main');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('ui_* — действия агента, но не пиксельные: снимок после них не нужен', () => {
  for (const t of ['ui_tree', 'ui_click', 'ui_settext', 'ui_focus']) {
    assert.ok(actions.AGENT.has(t), t + ' должен быть в AGENT');
    assert.ok(!actions.PIXEL.has(t), t + ' не должен требовать снимок экрана');
  }
  const p = brain.systemPrompt({});
  assert.match(p, /"type":"ui_tree"/);
  assert.match(p, /ui_tree, ui_click, ui_settext, ui_focus НЕ делают снимок экрана/);
});

test('actions.run: ui_tree/ui_click/ui_settext/ui_focus вызывают winhelper и возвращают отчёт', async () => {
  const calls = [];
  const env = {
    ctx: {
      winhelper: {
        uiTree: async (o) => { calls.push(['tree', o]); return 'Окно: «Блокнот»\n  [0] Button "Сохранить"'; },
        uiClick: async (o) => { calls.push(['click', o]); return 'Нажато: Button «Сохранить» (InvokePattern)'; },
        uiSetText: async (o) => { calls.push(['settext', o]); return 'Текст вписан: Edit «Текст» (ValuePattern)'; },
        uiFocus: async (o) => { calls.push(['focus', o]); return 'Фокус: Edit «Текст»'; },
      },
    },
  };
  const tree = await actions.run({ type: 'ui_tree', title: 'Блокнот', depth: 5 }, env);
  assert.strictEqual(tree.ok, true);
  assert.strictEqual(tree.report, true);
  assert.match(tree.text, /Button "Сохранить"/);
  const click = await actions.run({ type: 'ui_click', index: 0 }, env);
  assert.match(click.text, /InvokePattern/);
  const set = await actions.run({ type: 'ui_settext', index: 3, text: 'привет' }, env);
  assert.match(set.text, /ValuePattern/);
  const focus = await actions.run({ type: 'ui_focus', title: 'Блокнот', name: 'Текст', role: 'Edit' }, env);
  assert.match(focus.text, /Фокус/);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['tree', 'click', 'settext', 'focus']);
  assert.deepStrictEqual(calls[0][1], { title: 'Блокнот', hwnd: undefined, depth: 5, max: undefined });
  assert.strictEqual(calls[1][1].index, 0);
  assert.strictEqual(calls[2][1].text, 'привет');
  assert.deepStrictEqual([calls[3][1].name, calls[3][1].role, calls[3][1].title], ['Текст', 'Edit', 'Блокнот']);
});

test('сценарий «прочитай окно и нажми кнопку»: ui_tree и ui_click проходят без снимков экрана', async () => {
  shots = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-uia-'));
  store.init(tmp);
  const S = structuredClone(DEFAULTS);
  S.jarvis.whisper.build = 'cpu';
  S.jarvis.wakeWord = false;
  const clicked = [];
  const ctx = {
    store,
    settings: { get: () => S, update() {} },
    emit() {},
    showMain() {},
    winhelper: {
      uiTree: async () => 'Окно: «Настройки» (SystemSettings)\n  [0] Window "Настройки"\n    [1] Button "Система"\n    [2] Button "Звук"',
      uiClick: async (o) => { clicked.push(o); return 'Нажато: Button «Звук» (InvokePattern)'; },
      windows: async () => ['Настройки'],
    },
  };
  tts.synth = async (text) => { const f = path.join(tmp, `say-${clicked.length}-${Math.random().toString(36).slice(2)}.wav`); fs.writeFileSync(f, ''); return f; };
  const seen = [];
  const script = [
    '{"say":"Смотрю окно","actions":[{"type":"ui_tree","title":"Настройки"}]}',
    '{"say":"Открываю звук","actions":[{"type":"ui_click","index":2}]}',
    '{"say":"Открыл звук, сэр."}',
  ];
  providers.chat = async (_id, { messages, system }) => {
    const last = messages[messages.length - 1];
    seen.push({ image: last.image || null, text: last.content, system });
    return script[seen.length - 1];
  };

  await jarvis.start(ctx);
  try {
    jarvis.api.ask('открой настройки звука', true);
    for (let i = 0; i < 60 && seen.length < 3; i++) await wait(100);
    await wait(300);
    assert.strictEqual(seen.length, 3, 'нейросеть должна пройти 3 шага');
    assert.strictEqual(shots, 0, 'снимки экрана не должны делаться');
    for (const s of seen) assert.strictEqual(s.image, null, 'картинка в запрос не прикладывается');
    assert.deepStrictEqual(clicked.map((c) => c.index), [2]);
    assert.match(seen[1].text, /Button "Звук"/);
    assert.match(seen[1].text, /ui_tree: успешно/);
    assert.match(seen[1].text, /ЗАДАЧА ПОЛЬЗОВАТЕЛЯ: открой настройки звука/);
    assert.match(seen[2].text, /Нажато: Button «Звук»/);
  } finally {
    await jarvis.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
