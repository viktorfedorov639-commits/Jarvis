// Тест локального клона голоса Jarvis: маршрутизация «клон для русского / Piper для английского» и статус.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const cp = require('child_process');
const spawned = [];
const origSpawn = cp.spawn;
cp.spawn = (exe, args) => {
  spawned.push({ exe, args });
  const p = new EventEmitter();
  p.stdin = { on() {}, end() {} };
  p.stderr = new EventEmitter();
  p.kill = () => {};
  setTimeout(() => {
    const i = args.indexOf('--output_file');
    if (i >= 0) fs.writeFileSync(args[i + 1], 'RIFFdemo');
    p.emit('exit', 0);
  }, 5);
  return p;
};
const setup = require('../src/modules/jarvis/setup');
const clone = require('../src/modules/jarvis/clone');
const tts = require('../src/modules/jarvis/tts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-clone-'));
const fakeExe = path.join(tmp, 'piper.exe');
const fakeVoice = path.join(tmp, 'voice.onnx');
fs.writeFileSync(fakeExe, 'x');
fs.writeFileSync(fakeVoice, 'x');
setup.piperExe = () => fakeExe;
setup.piperVoice = () => fakeVoice;

test.after(() => {
  cp.spawn = origSpawn;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('клон голоса: статус и пути окружения', () => {
  const st = clone.status();
  assert.strictEqual(typeof st.installed, 'boolean');
  assert.strictEqual(typeof st.running, 'boolean');
  assert.strictEqual(typeof st.loading, 'boolean');
  assert.strictEqual(typeof st.error, 'string');
  assert.match(clone.pythonExe(), /voice-clone[\\/]venv[\\/]Scripts[\\/]python\.exe$/i);
  assert.match(clone.serverScript(), /clone[\\/]xtts_server\.py$/i);
  assert.match(clone.referenceFile(), /reference\.wav$/i);
});

// Подменяем готовность клона и синтез, чтобы тест не зависел от установленного окружения.
function withClone(installed, fn) {
  const origStatus = clone.status;
  const origSynth = clone.synth;
  const calls = [];
  clone.status = () => ({ ...origStatus(), installed });
  clone.synth = async (text, rate, out) => { calls.push({ text, rate, out }); fs.writeFileSync(out, 'RIFFclone'); return out; };
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => { clone.status = origStatus; clone.synth = origSynth; });
}

test('tts: движок clone озвучивает русский через клон, английский — через Piper', () => withClone(true, async (calls) => {
  const dir = path.join(tmp, 'tts-clone');
  tts.init(dir);
  spawned.length = 0;
  const ru = await tts.synth('Добрый день, сэр. Все системы в норме.', { engine: 'clone', rate: 1.05, voiceEn: 'en_GB-jarvis-high' }, () => '');
  assert.match(ru, /\.wav$/);
  assert.ok(fs.existsSync(ru));
  assert.strictEqual(calls.length, 1, 'русский текст должен уйти в клон');
  assert.match(calls[0].text, /Добрый день/);
  assert.strictEqual(calls[0].rate, 1.05);
  assert.strictEqual(spawned.length, 0, 'Piper для русского не запускается');

  const en = await tts.synth('Good evening, sir. All systems are online.', { engine: 'clone', rate: 1, voiceEn: 'en_GB-jarvis-high' }, () => '');
  assert.match(en, /\.wav$/);
  assert.strictEqual(calls.length, 1, 'английский текст не уходит в русский клон');
  assert.strictEqual(spawned.length, 1, 'английский текст озвучивает Piper');
  assert.deepStrictEqual(spawned[0].args.slice(0, 2), ['--model', fakeVoice]);
  assert.ok(fs.existsSync(en));
}));

test('tts: при обычных настройках Piper русский сам звучит готовым голосом, без перенастройки', () => withClone(true, async (calls) => {
  const dir = path.join(tmp, 'tts-auto');
  tts.init(dir);
  spawned.length = 0;
  const cfg = { engine: 'piper', rate: 1, voiceRu: 'ru_RU-dmitri-medium', voiceEn: 'en_GB-jarvis-high' };
  const snapshot = JSON.stringify(cfg);
  const ru = await tts.synth('Добрый вечер, сэр. Все системы в норме.', cfg, () => '');
  assert.strictEqual(calls.length, 1, 'русский текст автоматически идёт в готовый голос');
  assert.strictEqual(spawned.length, 0, 'Piper для русского не запускается');
  assert.match(ru, /\.wav$/);
  assert.strictEqual(JSON.stringify(cfg), snapshot, 'настройки не меняются');

  const en = await tts.synth('Good evening, sir. All systems are online.', cfg, () => '');
  assert.strictEqual(calls.length, 1, 'английский текст не уходит в клон');
  assert.strictEqual(spawned.length, 1, 'английский текст озвучивает Piper');
  assert.ok(fs.existsSync(en));
}));

test('tts: без готового голоса Piper озвучивает русский как обычно', () => withClone(false, async (calls) => {
  const dir = path.join(tmp, 'tts-fallback');
  tts.init(dir);
  spawned.length = 0;
  const out = await tts.synth('Добрый день, сэр.', { engine: 'piper', rate: 1, voiceRu: 'ru_RU-dmitri-medium', voiceEn: 'en_GB-jarvis-high' }, () => '');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(spawned.length, 1);
  assert.deepStrictEqual(spawned[0].args.slice(0, 2), ['--model', fakeVoice]);
  assert.ok(fs.existsSync(out));
}));

test('tts: forcePiper слушает конкретный русский голос Piper в обход готового голоса', () => withClone(true, async (calls) => {
  const dir = path.join(tmp, 'tts-force');
  tts.init(dir);
  spawned.length = 0;
  await tts.synth('Добрый день, сэр.', { engine: 'piper', rate: 1, voiceRu: 'ru_RU-dmitri-medium', forcePiper: true }, () => '');
  assert.strictEqual(calls.length, 0, 'клон не должен подменять прослушивание выбранного голоса Piper');
  assert.strictEqual(spawned.length, 1);
}));

test('tts: пустой текст не вызывает синтез', async () => {
  const r = await tts.synth('   ', { engine: 'clone', rate: 1 }, () => '');
  assert.strictEqual(r, null);
});
