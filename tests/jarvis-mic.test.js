// Тест выбора микрофона Jarvis: «Ухо» слушает выбранное устройство и не остаётся без голоса,
// если оно отключено (переходит на системный вход по умолчанию).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'jarvis-ear.js'), 'utf8');

function loadEar({ failFor = '', failName = 'OverconstrainedError', defaultDevice = 'default-mic', defaultFailures = 0 } = {}) {
  const sent = [];
  const calls = [];
  const tracks = [];
  const contexts = [];
  let onCmd = null;
  let onDeviceChange = null;
  let defaultFailuresLeft = defaultFailures;

  const stream = (deviceId) => {
    const track = {
      readyState: 'live',
      muted: false,
      getSettings: () => ({ deviceId }),
      stop() { this.readyState = 'ended'; },
    };
    tracks.push(track);
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  };
  const navigator = {
    mediaDevices: {
      getUserMedia: async (constraints) => {
        calls.push(constraints);
        const want = constraints.audio?.deviceId?.exact;
        if ((want && want === failFor) || (!want && defaultFailuresLeft > 0)) {
          if (!want) defaultFailuresLeft--;
          const err = new Error('Could not start audio source');
          err.name = want ? failName : 'NotReadableError';
          throw err;
        }
        return stream(want || defaultDevice);
      },
      addEventListener: (name, fn) => { if (name === 'devicechange') onDeviceChange = fn; },
    },
  };
  const Vosk = {
    createModel: async () => ({
      KaldiRecognizer: function () {
        this.on = () => {};
        this.remove = () => {};
        this.acceptWaveform = () => {};
      },
    }),
  };
  function AudioContext() {
    this.sampleRate = 48000;
    this.state = 'running';
    this.destination = {};
    this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    this.createScriptProcessor = () => ({ connect() {}, disconnect() {}, onaudioprocess: null });
    this.resume = async () => { this.state = 'running'; };
    this.close = () => { this.state = 'closed'; };
    contexts.push(this);
  }
  const window = { api: { send: (ch, m) => sent.push(m), on: (ch, fn) => { if (ch === 'jarvis:cmd') onCmd = fn; } } };
  // События и повторы проверяем быстро; watchdog без аудиокадров в тестах не должен мешать остальным тестам.
  const testSrc = src
    .replace('const MIC_RETRY_MS = 3000;', 'const MIC_RETRY_MS = 10;')
    .replace('const MIC_MUTE_RESTART_MS = 2000;', 'const MIC_MUTE_RESTART_MS = 10;')
    .replace('const MIC_STALE_MS = 5000;', 'const MIC_STALE_MS = 60000;');
  const fn = new Function('window', 'navigator', 'Vosk', 'AudioContext', 'Audio', testSrc);
  fn(window, navigator, Vosk, AudioContext, function Audio() {});
  return {
    sent, calls, tracks, contexts,
    cmd: async (c) => { onCmd(c); await new Promise((r) => setTimeout(r, 20)); },
    wait: async (ms = 40) => new Promise((r) => setTimeout(r, ms)),
    devicechange: () => onDeviceChange && onDeviceChange(),
  };
}

test('микрофон не выбран — используется системный вход по умолчанию', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  assert.strictEqual(ear.calls.length, 1);
  assert.strictEqual(ear.calls[0].audio.deviceId, undefined);
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && m.ok));
});

test('выбранный микрофон передаётся в getUserMedia как exact deviceId', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: 'l80-id' });
  assert.strictEqual(ear.calls.length, 1);
  assert.deepStrictEqual(ear.calls[0].audio.deviceId, { exact: 'l80-id' });
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && m.ok));
});

test('если выбранный микрофон не найден — переход на вход по умолчанию', async () => {
  const ear = loadEar({ failFor: 'missing-id' });
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: 'missing-id' });
  assert.strictEqual(ear.calls.length, 2);
  assert.deepStrictEqual(ear.calls[0].audio.deviceId, { exact: 'missing-id' });
  assert.strictEqual(ear.calls[1].audio.deviceId, undefined);
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && m.ok), 'ошибка не должна оставлять Jarvis без микрофона');
  assert.ok(!ear.sent.some((m) => m.type === 'error'));
});

test('смена микрофона в настройках переоткрывает поток на новом устройстве', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: 'mic-a' });
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: 'mic-b' });
  assert.strictEqual(ear.calls.length, 2);
  assert.deepStrictEqual(ear.calls[1].audio.deviceId, { exact: 'mic-b' });
});

test('выбранный микрофон занят — переход на системный вход вместо молчания', async () => {
  const ear = loadEar({ failFor: 'busy-id', failName: 'NotReadableError' });
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: 'busy-id' });
  assert.strictEqual(ear.calls.length, 2);
  assert.strictEqual(ear.calls[1].audio.deviceId, undefined);
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && m.ok));
});

test('микрофон занят при запуске — Jarvis сам повторяет подключение', async () => {
  const ear = loadEar({ defaultFailures: 1 });
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  await ear.wait();
  assert.strictEqual(ear.calls.length, 2);
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && !m.ok));
  assert.ok(ear.sent.some((m) => m.type === 'wakeReady' && m.ok), 'после освобождения микрофона слово-активатор должно восстановиться');
  assert.strictEqual(ear.sent.filter((m) => m.type === 'error').length, 1, 'фоновые повторы не должны спамить одной ошибкой');
});

test('поток завершился после запуска Discord — микрофон переоткрывается', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  const old = ear.tracks[0];
  old.readyState = 'ended';
  old.onended();
  await ear.wait();
  assert.strictEqual(ear.calls.length, 2);
  assert.notStrictEqual(ear.tracks[1], old);
  assert.strictEqual(ear.tracks[1].readyState, 'live');
});

test('Discord заглушил дорожку — Jarvis переподключает микрофон', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  const old = ear.tracks[0];
  old.muted = true;
  old.onmute();
  await ear.wait();
  assert.strictEqual(ear.calls.length, 2);
  assert.strictEqual(ear.tracks[1].muted, false);
});

test('смена аудиоустройства Windows перезапускает прослушивание', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  ear.devicechange();
  await ear.wait();
  assert.strictEqual(ear.calls.length, 2);
});

test('приостановленный AudioContext возобновляется без пересоздания микрофона', async () => {
  const ear = loadEar();
  await ear.cmd({ cmd: 'config', wake: true, silenceMs: 1300, mic: '' });
  ear.contexts[0].state = 'suspended';
  ear.contexts[0].onstatechange();
  await ear.wait(20);
  assert.strictEqual(ear.contexts[0].state, 'running');
  assert.strictEqual(ear.calls.length, 1);
});
