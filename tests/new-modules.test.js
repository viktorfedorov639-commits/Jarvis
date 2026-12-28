// Новые модули: заряд устройств, вход телефона по PIN, таблица сравнения Jarvis,
// мост Riff и сервер обмена с телефоном (настоящие HTTP-запросы; Electron подменён).
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

let clipText = 'текст на ПК';
const tmpDownloads = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-dl-'));
const electron = {
  app: { getPath: () => tmpDownloads },
  clipboard: { readText: async () => clipText, writeText: async (t) => { clipText = t; } },
  dialog: {}, shell: {}, Notification: class { static isSupported() { return false; } },
  BrowserWindow: class {}, screen: {}, globalShortcut: {},
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};

const battery = require('../src/modules/battery/logic');
const auth = require('../src/modules/phone/auth');
const brain = require('../src/modules/jarvis/brain');

test('заряд: оценка по времени и напоминание один раз за цикл разряда', () => {
  const day = 86400000;
  const now = Date.now();
  assert.strictEqual(battery.estimate({ chargedAt: now - 15 * day, lifeDays: 30 }, now), 50);
  assert.strictEqual(battery.estimate({ chargedAt: now - 40 * day, lifeDays: 30 }, now), 0);
  assert.strictEqual(battery.estimate({ lifeDays: 30 }, now), null);
  // 25% → 19%: напомнить один раз; дальше молчать; после зарядки (>25%) — снова можно.
  let d = { notify: true, warned: false };
  assert.deepStrictEqual(battery.checkAlert(d, 25, 20), { alert: false, warned: false });
  d = { ...d, ...battery.checkAlert(d, 19, 20) };
  assert.strictEqual(d.warned, true);
  assert.strictEqual(battery.checkAlert(d, 12, 20).alert, false);
  assert.deepStrictEqual(battery.checkAlert(d, 90, 20), { alert: false, warned: false });
  assert.strictEqual(battery.checkAlert({ notify: false }, 5, 20).alert, false);
  const m = battery.merge([{ id: 'AA', name: 'Buds', kind: 'headphones', battery: 40, connected: true }], [{ id: 'x', name: 'Мышь', kind: 'mouse', lifeDays: 10, chargedAt: now }], now);
  assert.deepStrictEqual(m.map((x) => [x.key, x.level, x.source]), [['bt:AA', 40, 'bluetooth'], ['m:x', 100, 'manual']]);
});

test('телефон: вход по PIN, ключ устройства, защита от подбора', () => {
  const st = { pin: '123456', devices: [] };
  assert.strictEqual(auth.tryPin(st, '000000').ok, false);
  const r = auth.tryPin(st, ' 123456 ', 'Realme GT7');
  assert.ok(r.ok && /^[0-9a-f]{48}$/.test(r.key));
  assert.strictEqual(auth.deviceFor(st, r.key).name, 'Realme GT7');
  assert.strictEqual(auth.deviceFor(st, 'f'.repeat(48)), null);
  assert.strictEqual(auth.keyFromCookie(`a=1; dp=${r.key}`), r.key);
  for (let i = 0; i < auth.MAX_FAILS; i++) auth.tryPin(st, '999999');
  assert.match(auth.tryPin(st, '123456').error, /подождите/); // заблокировано даже с верным PIN
  assert.match(auth.newPin(), /^\d{6}$/);
  // Пустой PIN в настройках (правка settings.json вручную) не должен пускать без ввода.
  const noPin = { pin: '', devices: [] };
  assert.strictEqual(auth.tryPin(noPin, '').ok, false);
  assert.strictEqual(auth.tryPin(noPin, '123456').ok, false);
});

test('Jarvis: таблица сравнения из ответа нейросети', () => {
  const r = brain.parseReply(JSON.stringify({ say: 'Су-27 быстрее.', text: 'Подробно…', compare: { title: 'Су-27 против F-15C', columns: ['Параметр', 'Су-27', 'F-15C'], rows: [['БР РБ', 13, '12.7'], ['Ракеты', 'R-27ER']] } }));
  assert.deepStrictEqual(r.compare, { title: 'Су-27 против F-15C', columns: ['Параметр', 'Су-27', 'F-15C'], rows: [['БР РБ', '13', '12.7'], ['Ракеты', 'R-27ER', '']] });
  assert.strictEqual(brain.parseCompare({ columns: ['один'], rows: [['x']] }), null);
  assert.strictEqual(brain.parseReply('{"say":"ок"}').compare, null);
});

function makeCtx(settings) {
  const S = settings;
  return {
    settings: { get: () => S, update(p) { for (const [k, v] of Object.entries(p)) S[k] = { ...S[k], ...v }; return S; } },
    emit() {}, showMain() {},
  };
}

test('мост Riff: команда доходит до плагина, состояние возвращается', async () => {
  process.env.DP_RIFF_PORT = '47931'; // свой порт: настоящий DeskPilot мог занять 47831
  // Папка плагинов Riff — временная: старая версия плагина должна замениться загрузчиком.
  const plugDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-riffplug-'));
  process.env.DP_RIFF_PLUGINS_DIR = plugDir;
  fs.writeFileSync(path.join(plugDir, 'deskpilot-riff-bridge.js'), '/**\n * @name DeskPilot Bridge\n * @version 1.0.0\n */\nold();');
  fs.writeFileSync(path.join(plugDir, 'other.js'), '/** @name Other */');
  const music = require('../src/modules/music/main');
  await music.start(makeCtx({}));
  await new Promise((r) => setTimeout(r, 100));
  try {
    const base = 'http://127.0.0.1:47931/riff';
    assert.deepStrictEqual(await (await fetch(base + '/poll')).json(), {}); // плагин «подключился»
    const pending = music.api.control('play', 'Linkin Park Numb');
    const cmd = await (await fetch(base + '/poll')).json();
    assert.deepStrictEqual([cmd.cmd, cmd.query], ['play', 'Linkin Park Numb']);
    await fetch(base + '/state', { method: 'POST', body: JSON.stringify({ track: { title: 'Numb', artist: 'Linkin Park' }, playing: true, volume: 70, done: cmd.id }) });
    assert.deepStrictEqual(await pending, { ok: true });
    assert.match(await music.api.jarvis({ cmd: 'now' }), /Играет: Linkin Park — Numb/);
    assert.match(await (await fetch(base + '/plugin.js')).text(), /DeskPilot Bridge/);
    assert.match(fs.readFileSync(path.join(plugDir, 'deskpilot-riff-bridge.js'), 'utf8'), /@version 2\.0\.0/);
    assert.strictEqual(fs.readFileSync(path.join(plugDir, 'other.js'), 'utf8'), '/** @name Other */');
    assert.strictEqual(music.api.overview().pluginUpdated, true);

    // Настоящий код моста (riff-core.js) в «Riff» с подменёнными кнопками: Play после запуска Riff
    // (трек не загружен, audio без src) должен нажать кнопку Riff, а не audio.play().
    const clicks = [];
    let playing = false;
    const btn = (id) => ({ click() { clicks.push(id); if (id === 'btn-play-pause') playing = !playing; } });
    const rows = [];
    const doc = { querySelectorAll: (sel) => (sel === '#search-tracks-list .track-row' ? rows.slice() : []) };
    const input = { value: '', focus() {}, dispatchEvent(e) { if (e.key === 'Enter') setTimeout(() => rows.push({ click() { clicks.push('row:' + input.value); playing = true; } }), 300); } };
    const Riff = {
      query: (sel) => (sel === '#search-input' ? input : /^#btn-/.test(sel) ? btn(sel.slice(1)) : null),
      getTrack: () => ({ title: 'Numb', artist: 'Linkin Park' }), isPlaying: () => playing,
      audio: () => ({ volume: 0.5, currentTime: 0, duration: NaN, play() { clicks.push('audio.play'); } }),
    };
    global.document = doc;
    global.Event = class { constructor(t) { this.type = t; } };
    global.KeyboardEvent = class { constructor(t, o) { this.type = t; this.key = o.key; } };
    const core = new Function('Riff', 'BRIDGE', fs.readFileSync(path.join(__dirname, '../src/modules/music/riff-core.js'), 'utf8'))(Riff, base);
    try {
      assert.deepStrictEqual(await music.api.control('play'), { ok: true });
      assert.deepStrictEqual(clicks, ['btn-play-pause']);
      assert.deepStrictEqual(await music.api.control('pause'), { ok: true });
      assert.deepStrictEqual(await music.api.control('next'), { ok: true });
      assert.deepStrictEqual(await music.api.control('prev'), { ok: true });
      assert.deepStrictEqual(clicks, ['btn-play-pause', 'btn-play-pause', 'btn-next', 'btn-prev']);
      // старая выдача поиска не нажимается — ждём новую
      rows.push({ click() { clicks.push('stale-row'); } });
      assert.deepStrictEqual(await music.api.control('play', 'Numb'), { ok: true });
      assert.strictEqual(clicks.at(-1), 'row:Numb');
      assert.ok(!clicks.includes('audio.play') && !clicks.includes('stale-row'));
    } finally {
      core.stop();
      delete global.document;
    }
  } finally {
    await music.stop();
  }
});

test('обмен с телефоном: без PIN закрыто; после входа — текст в буфер, файл в «Загрузки», файл с ПК', async () => {
  const phone = require('../src/modules/phone/main');
  const S = { phone: { enabled: true, port: 47911, pin: '246810', qrKey: 'k'.repeat(48), devices: [] } };
  await phone.start(makeCtx(S));
  await new Promise((r) => setTimeout(r, 200));
  const base = 'http://127.0.0.1:47911';
  try {
    assert.match(await (await fetch(base + '/')).text(), /введите PIN/i);
    assert.strictEqual((await fetch(base + '/api/state')).status, 401);
    assert.strictEqual((await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ pin: '111111' }) })).status, 403);
    const login = await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ pin: '246810', name: 'Realme' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const h = { cookie };
    assert.match(await (await fetch(base + '/', { headers: h })).text(), /DeskPilot ↔ телефон/);
    assert.strictEqual((await (await fetch(base + '/api/state', { headers: h })).json()).clip, 'текст на ПК');
    await fetch(base + '/api/text', { method: 'POST', headers: h, body: JSON.stringify({ text: 'с телефона' }) });
    assert.strictEqual(clipText, 'с телефона');
    const up = await fetch(base + '/api/upload?name=' + encodeURIComponent('фото 1.jpg'), { method: 'POST', headers: h, body: Buffer.from('JPEGDATA') });
    assert.strictEqual(up.status, 200);
    assert.strictEqual(fs.readFileSync(path.join(tmpDownloads, 'DeskPilot', 'фото 1.jpg'), 'utf8'), 'JPEGDATA');
    // Имя с путём не выходит за пределы папки.
    await fetch(base + '/api/upload?name=' + encodeURIComponent('..\\..\\evil.txt'), { method: 'POST', headers: h, body: 'x' });
    assert.ok(fs.existsSync(path.join(tmpDownloads, 'DeskPilot', 'evil.txt')));
    // Вход по QR: неверный ключ — отказ; верный — cookie и переход на страницу вставки.
    assert.strictEqual((await fetch(base + '/q?k=bad', { redirect: 'manual' })).status, 403);
    const ov = phone.api.overview();
    assert.match(ov.qrImg, /^data:image\/svg\+xml;base64,/);
    const q = await fetch(base + '/q?k=' + S.phone.qrKey, { redirect: 'manual' });
    // Без редиректа: Brave на цепочке http → 302 падает с ERR_TOO_MANY_RETRIES.
    assert.strictEqual(q.status, 200);
    assert.match(await q.text(), /history\.replaceState\(null,'','\/'\)/);
    const qc = { cookie: q.headers.get('set-cookie').split(';')[0] };
    assert.match(await (await fetch(base + '/paste', { headers: qc })).text(), /Буфер телефона → ПК/);
    await fetch(base + '/api/text', { method: 'POST', headers: qc, body: JSON.stringify({ text: 'из буфера телефона' }) });
    assert.strictEqual(clipText, 'из буфера телефона');
    phone.api.sendText('с ПК на телефон');
    assert.strictEqual((await (await fetch(base + '/api/state', { headers: h })).json()).messages[0].text, 'с ПК на телефон');
    // Буфер ПК → телефон: изменение видно на странице; «Отправить буфер» сохраняет его сообщением.
    clipText = 'скопировано на ПК';
    const st = await (await fetch(base + '/api/state', { headers: h })).json();
    assert.deepStrictEqual([st.clip, st.img], ['скопировано на ПК', 0]);
    assert.strictEqual((await fetch(base + '/api/clipimage', { headers: h })).status, 404);
    await phone.api.sendClipboard();
    assert.strictEqual(phone.api.overview().messages[0].text, 'скопировано на ПК');
    // Файлы с ПК (как при перетаскивании): картинка отдаётся и превью, и скачиванием.
    const pic = path.join(tmpDownloads, 'снимок.png');
    fs.writeFileSync(pic, 'PNGDATA');
    await phone.api.shareFiles([pic, pic, path.join(tmpDownloads, 'нет-такого.txt')]);
    const files = (await (await fetch(base + '/api/state', { headers: h })).json()).files;
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].image, true);
    const prev = await fetch(base + '/api/file?inline=1&id=' + files[0].id, { headers: h });
    assert.strictEqual(prev.headers.get('content-type'), 'image/png');
    assert.strictEqual(await prev.text(), 'PNGDATA');
    assert.match((await fetch(base + '/api/file?id=' + files[0].id, { headers: h })).headers.get('content-disposition'), /^attachment/);
    assert.strictEqual((await fetch(base + '/api/file?id=' + files[0].id)).status, 401);
  } finally {
    await phone.stop();
    fs.rmSync(tmpDownloads, { recursive: true, force: true });
  }
});
