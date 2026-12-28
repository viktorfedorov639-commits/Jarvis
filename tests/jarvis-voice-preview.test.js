// Тест локальных голосов Jarvis: подбор голоса/языка для прослушивания и совместимость голосов Piper.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Module = require('module');
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? { shell: {} } : origLoad.call(this, req, ...rest);
};
const makeApi = require('../src/modules/jarvis/api');
Module._load = origLoad;

function fakeJarvis() {
  const spoken = [];
  const tts = {
    engine: 'windows', voiceRu: 'ru_RU-denis-medium', voiceEn: 'en_GB-alan-medium',
    windowsVoiceRu: 'Microsoft Irina Desktop', windowsVoiceEn: 'Microsoft Zira Desktop',
    geminiVoice: 'Charon', rate: 1,
  };
  const j = {
    cfg: () => ({ tts, provider: 'deepseek', models: {} }),
    speak: async (...args) => { spoken.push(args); },
    previewDone: () => { spoken.push(['done']); },
    setup: {
      PIPER_VOICES: {
        'ru_RU-denis-medium': { lang: 'ru', title: 'Денис' },
        'en_GB-alan-medium': { lang: 'en', title: 'Alan' },
      },
    },
    tts: {
      GEMINI_VOICES: { male: [{ id: 'Charon' }], female: [{ id: 'Leda' }] },
      windowsVoices: async () => [
        { name: 'Microsoft Irina Desktop', culture: 'ru-RU' },
        { name: 'Microsoft Zira Desktop', culture: 'en-US' },
      ],
    },
    state: {}, keys: { get: () => '' }, chat: () => [], listReminders: () => [], hasPending: () => false,
    phraseNames: () => [], usage: () => null, balance: () => null, providers: { catalog: () => [] },
    ctx: { emit() {}, store: {} }, win: { toEar() {} }, build: 'cpu',
  };
  return { j, spoken, tts };
}

test('previewVoice: локальные голоса Piper и Windows слушаются без смены настроек', async () => {
  const { j, spoken, tts } = fakeJarvis();
  const api = makeApi(j);

  await api.previewVoice('ru_RU-denis-medium', 'piper');
  let [text, my, override, force] = spoken[0];
  assert.match(text, /Добрый день/);
  assert.strictEqual(override.engine, 'piper');
  assert.strictEqual(override.voiceRu, 'ru_RU-denis-medium');
  assert.strictEqual(override.voiceEn, 'ru_RU-denis-medium');
  assert.strictEqual(force, true, 'прослушивание должно работать и при выключенной озвучке ответов');
  assert.strictEqual(tts.engine, 'windows', 'настройки пользователя не меняются');
  assert.deepStrictEqual(spoken.at(-1), ['done'], 'после прослушивания состояние возвращается в покой');

  await api.previewVoice('en_GB-alan-medium', 'piper');
  assert.match(spoken.at(-2)[0], /Good evening/);

  await api.previewVoice('Microsoft Irina Desktop', 'windows');
  [text, , override] = spoken.at(-2);
  assert.match(text, /Добрый день/);
  assert.strictEqual(override.engine, 'windows');
  assert.strictEqual(override.windowsVoiceRu, 'Microsoft Irina Desktop');
  assert.strictEqual(override.windowsVoiceEn, 'Microsoft Irina Desktop');

  await api.previewVoice('Microsoft Zira Desktop', 'windows', 'en-US');
  assert.match(spoken.at(-2)[0], /Good evening/);
  assert.strictEqual(spoken.at(-2)[2].windowsVoiceEn, 'Microsoft Zira Desktop');

  await api.previewVoice('Charon');
  [text, , override] = spoken.at(-2);
  assert.match(text, /Добрый день, сэр/);
  assert.strictEqual(override.engine, 'gemini');
  await api.previewVoice('Leda');
  assert.match(spoken.at(-2)[0], /Добрый день!/);

  await assert.rejects(() => api.previewVoice('x', 'unknown'), /Неизвестный движок/);
});

test('preview: озвучивает образец даже при выключенном «Отвечать голосом»', async () => {
  const { j, spoken } = fakeJarvis();
  const api = makeApi(j);
  await api.preview('Проверка связи');
  assert.strictEqual(spoken[0][0], 'Проверка связи');
  assert.strictEqual(spoken[0][2], null);
  assert.strictEqual(spoken[0][3], true);
});

test('Piper: голоса качаются из тега v1.0.0 и проверяются на совместимость конфига', () => {
  const setup = require('../src/modules/jarvis/setup');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-'));
  try {
    setup.init(path.join(tmp, 'bin'));
    assert.match(setup.piperVoiceUrl('ru_RU-denis-medium'),
      /^https:\/\/huggingface\.co\/rhasspy\/piper-voices\/resolve\/v1\.0\.0\/ru\/ru_RU\/denis\/medium\/ru_RU-denis-medium\.onnx$/);
    assert.strictEqual(setup.piperVoiceUrl('en_GB-jarvis-high'),
      'https://huggingface.co/vishalrao8/piper-jarvis-high/resolve/main/en_GB-jarvis-high.onnx');

    const dir = path.join(tmp, 'bin', 'voices');
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, map) => {
      fs.writeFileSync(path.join(dir, name + '.onnx'), 'x');
      fs.writeFileSync(path.join(dir, name + '.onnx.json'), JSON.stringify({ phoneme_id_map: map }));
    };
    // Так выглядит новый конфиг с main: многобуквенная фонема ломает Piper 1.2.0.
    write('ru_RU-denis-medium', { a: [14], 'aɪ': [161] });
    // Старый конфиг v1.0.0 — только одиночные кодовые точки.
    write('en_GB-alan-medium', { a: [14], ɪ: [74] });

    const cfg = { whisper: { model: 'base' }, tts: { voiceRu: 'ru_RU-denis-medium', voiceEn: 'en_GB-alan-medium' } };
    const st = setup.status(cfg, 'cpu');
    assert.strictEqual(st.voices['ru_RU-denis-medium'], false, 'новый конфиг должен считаться несовместимым');
    assert.strictEqual(st.voices['en_GB-alan-medium'], true, 'старый конфиг совместим');
    assert.strictEqual(setup.voiceCompatible('ru_RU-dmitri-medium'), false, 'нескачанный голос не готов');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
