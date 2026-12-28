// Агент Jarvis: смотрит на экран и нажимает. Проверяются перевод координат, снимки в запросе к нейросети,
// многошаговый сценарий «дождаться активной кнопки и нажать», тишина на промежуточных шагах. Electron подменён.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const handlers = {};
const earCmds = [];
let shots = 0;

class FakeWindow {
  constructor() {
    this.webContents = {
      isLoading: () => false,
      once() {},
      send: (ch, data) => {
        if (ch !== 'jarvis:cmd') return;
        earCmds.push(data);
        if (data.cmd === 'play') setTimeout(() => handlers['jarvis:ear'](null, { type: 'played', id: data.id }), 10);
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

// Экран 2560×1080 при масштабе 125% (в логических единицах 2048×864).
const display = { id: 7, scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 2048, height: 864 } };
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
  desktopCapturer: {
    getSources: async ({ thumbnailSize }) => {
      shots++;
      return [{ display_id: '7', thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from(`shot${shots}:${thumbnailSize.width}x${thumbnailSize.height}`) } }];
    },
  },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};

const store = require('../src/main/store');
const { DEFAULTS } = require('../src/main/settings');
const providers = require('../src/modules/jarvis/providers');
const tts = require('../src/modules/jarvis/tts');
const agent = require('../src/modules/jarvis/agent');
const brain = require('../src/modules/jarvis/brain');
const jarvis = require('../src/modules/jarvis/main');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('координаты 0–1000 по снимку → физические пиксели экрана', () => {
  const g = agent.geometry();
  assert.deepStrictEqual(g, { id: 7, x: 0, y: 0, w: 2560, h: 1080 });
  assert.deepStrictEqual(agent.toScreen(0, 0, g), { x: 0, y: 0 });
  assert.deepStrictEqual(agent.toScreen(1000, 1000, g), { x: 2559, y: 1079 });
  assert.deepStrictEqual(agent.toScreen(500, 500, g), { x: 1280, y: 540 });
  assert.deepStrictEqual(agent.toScreen(1500, -20, g), { x: 2559, y: 0 }); // за краем — прижимается к краю
});

test('история: в запрос уходит только самый свежий снимок экрана', () => {
  const h = new brain.History();
  h.push('user', 'запусти War Thunder');
  h.push('assistant', '{"actions":[{"type":"screen"}]}');
  h.push('user', 'снимок 1', { b64: 'AAA', mime: 'image/jpeg' });
  h.push('assistant', '{"actions":[{"type":"wait"}]}');
  h.push('user', 'снимок 2', { b64: 'BBB', mime: 'image/jpeg' });
  const msgs = h.messages();
  const withImg = msgs.filter((m) => m.image);
  assert.strictEqual(withImg.length, 1);
  assert.strictEqual(withImg[0].image.b64, 'BBB');
  assert.match(msgs[2].content, /более старый снимок/);
});

test('сценарий «запусти War Thunder»: ждёт активную кнопку, нажимает, молчит до конца', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agent-'));
  store.init(tmp);
  const S = structuredClone(DEFAULTS);
  S.jarvis.whisper.build = 'cpu';
  S.jarvis.wakeWord = false;
  const clicks = [];
  const activated = [];
  const ctx = {
    store,
    settings: { get: () => S, update() {} },
    emit() {},
    showMain() {},
    winhelper: {
      click: async (x, y, button, dbl) => { clicks.push({ x, y, button, dbl }); },
      activate: async (t) => { activated.push(t); return 'Gaijin Smart Launcher'; },
      keys: async () => 1,
      scroll: async () => 1,
      windows: async () => ['Gaijin Smart Launcher'],
    },
  };
  tts.synth = async (text) => {
    const f = path.join(tmp, `say-${text.replace(/[^\wа-яё]+/gi, '_')}.wav`);
    fs.writeFileSync(f, '');
    return f;
  };
  // Нейросеть по шагам: вывести лаунчер → «кнопка ещё серая», ждём → нажать «Играть» → доложить.
  const seen = [];
  const script = [
    '{"say":"Открываю лаунчер","actions":[{"type":"focus_window","title":"Gaijin"},{"type":"wait","seconds":0.5}]}',
    '{"say":"Идёт обновление, жду","actions":[{"type":"wait","seconds":0.5}]}',
    '{"say":"Нажимаю Играть","actions":[{"type":"click","x":820,"y":900,"target":"кнопка Играть"}]}',
    '{"say":"Игра запускается, сэр."}',
  ];
  providers.chat = async (_id, { messages, system }) => {
    const last = messages[messages.length - 1];
    seen.push({ image: last.image ? last.image.b64 : null, text: last.content, system });
    return script[seen.length - 1];
  };

  await jarvis.start(ctx);
  try {
    jarvis.api.ask('запусти War Thunder', true);
    for (let i = 0; i < 60 && seen.length < 4; i++) await wait(100);
    await wait(300);

    assert.strictEqual(seen.length, 4, 'нейросеть должна пройти 4 шага');
    assert.match(seen[0].system, /УПРАВЛЕНИЕ ЭКРАНОМ/);
    assert.deepStrictEqual(activated, ['Gaijin']);
    // После каждого шага с действиями на экране нейросеть получает свежий снимок.
    for (const s of seen.slice(1)) assert.ok(s.image, 'шаг без снимка экрана');
    assert.notStrictEqual(seen[1].image, seen[2].image);
    assert.match(Buffer.from(seen[1].image, 'base64').toString(), /:1600x675$/); // уменьшенный снимок 2560×1080
    // Задача не теряется в долгом сценарии.
    assert.match(seen[2].text, /ЗАДАЧА ПОЛЬЗОВАТЕЛЯ: запусти War Thunder/);
    // Клик — в физических пикселях: 820/1000 × 2559, 900/1000 × 1079.
    assert.deepStrictEqual(clicks, [{ x: 2098, y: 971, button: 'left', dbl: false }]);
    // Промежуточные реплики не озвучиваются, звучит только итог.
    const played = earCmds.filter((c) => c.cmd === 'play').map((c) => path.basename(c.url));
    assert.deepStrictEqual(played, ['say-Игра_запускается_сэр_.wav']);
  } finally {
    await jarvis.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
