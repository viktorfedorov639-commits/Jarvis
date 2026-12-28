// Перебивание Jarvis: новый запрос отменяет старый — его ответ не звучит, запрос к нейросети обрывается,
// фразы старого запроса из очереди не договариваются. Electron подменён заглушками.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const handlers = {};
const earCmds = [];

class FakeWindow {
  constructor() {
    this.webContents = {
      isLoading: () => false,
      once() {},
      send: (ch, data) => {
        if (ch !== 'jarvis:cmd') return;
        earCmds.push(data);
        // «Ухо» проигрывает файл и сообщает, что закончило.
        if (data.cmd === 'play') setTimeout(() => handlers['jarvis:ear'](null, { type: 'played', id: data.id }), 30);
      },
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

const display = { bounds: { x: 0, y: 0, width: 100, height: 100 } };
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
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};

const store = require('../src/main/store');
const { DEFAULTS } = require('../src/main/settings');
const providers = require('../src/modules/jarvis/providers');
const tts = require('../src/modules/jarvis/tts');
const jarvis = require('../src/modules/jarvis/main');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const played = () => earCmds.filter((c) => c.cmd === 'play').map((c) => path.basename(c.url).replace(/^say-|\.wav$/g, ''));

test('перебивание: старый ответ не звучит, запрос обрывается, очередь старых фраз сбрасывается', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-int-'));
  store.init(tmp);
  const S = structuredClone(DEFAULTS);
  S.jarvis.whisper.build = 'cpu';
  S.jarvis.wakeWord = false;
  const ctx = { store, settings: { get: () => S, update() {} }, emit() {}, winhelper: {}, showMain() {} };

  // Голос: «файл» с текстом фразы в имени.
  tts.synth = async (text) => {
    const f = path.join(tmp, `say-${text.replace(/[^\wа-яё]+/gi, '_')}.wav`);
    fs.writeFileSync(f, '');
    return f;
  };
  // Нейросеть: Q1 думает долго (и запоминает, что её оборвали), Q2 отвечает сразу.
  const aborted = [];
  providers.chat = async (_id, { messages, signal }) => {
    const q = messages.filter((m) => m.role === 'user').at(-1).content;
    if (/Q1/.test(q) && !/РЕЗУЛЬТАТЫ/.test(q)) {
      // Первый раунд Q1: промежуточная фраза + действие, ответ которого нужен для второго раунда.
      return '{"say":"Секунду","actions":[{"type":"system_info"}]}';
    }
    if (/РЕЗУЛЬТАТЫ/.test(q)) {
      // Второй раунд Q1: долго думает.
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 600);
        signal.addEventListener('abort', () => { clearTimeout(t); aborted.push('Q1'); resolve(); });
      });
      if (signal.aborted) throw new Error('Запрос прерван');
      return '{"say":"Старый ответ"}';
    }
    return '{"say":"Новый ответ"}';
  };

  await jarvis.start(ctx);
  try {
    jarvis.api.ask('Q1 расскажи про Су-27', true);
    await wait(150); // Q1 сказал «Секунду» и ждёт второй раунд
    // Пользователь перебивает (клавиша / «Джарвис») и задаёт новый вопрос.
    handlers['jarvis:ear'](null, { type: 'listening', reason: 'hotkey' });
    jarvis.api.ask('Q2 какой БР у T-80B', true);
    await wait(900);

    assert.deepStrictEqual(aborted, ['Q1'], 'запрос Q1 к нейросети должен быть оборван');
    assert.ok(!played().includes('Старый_ответ'), 'старый ответ не должен звучать');
    assert.strictEqual(played().at(-1), 'Новый_ответ');
    const chat = jarvis.api.overview().chat.map((m) => m.text);
    assert.ok(!chat.includes('Старый ответ'), 'старый ответ не должен попасть в чат');
    assert.ok(chat.includes('Новый ответ'));
    assert.ok(earCmds.some((c) => c.cmd === 'stopPlay'), 'текущая речь должна быть остановлена');
  } finally {
    await jarvis.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ответ «да/нет» на подтверждение не отменяет ожидающее действие', async () => {
  // Запись подтверждения (reason: confirm) только глушит речь, но не сбрасывает запрос.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'jarvis', 'main.js'), 'utf8');
  assert.match(src, /if \(m\.reason === 'confirm'\) stopSpeaking\(\);\s*else interrupt\(\);/);
});
