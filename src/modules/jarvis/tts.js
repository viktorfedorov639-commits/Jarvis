// Голос Jarvis: локальный Piper, локальный клон голоса (XTTS-v2), голоса Windows, OpenAI TTS, ElevenLabs, Gemini.
// Результат — аудиофайл в папке данных, его проигрывает скрытое окно «уха».
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const setup = require('./setup');
const clone = require('./clone');
const aifetch = require('../../main/aifetch'); // облачные голоса — через туннель нейросетей, если он включён

const OPENAI_VOICES = ['onyx', 'ash', 'echo', 'fable', 'alloy', 'ballad', 'coral', 'nova', 'sage', 'shimmer', 'verse'];
const OPENAI_STYLE = 'Говори как невозмутимый британский ИИ-дворецкий: спокойно, уверенно, с лёгкой иронией.';

let dir = '';

function init(d) {
  dir = d;
  fs.mkdirSync(dir, { recursive: true });
}

function isRussian(text) {
  const cyr = (text.match(/[а-яё]/gi) || []).length;
  const lat = (text.match(/[a-z]/gi) || []).length;
  return cyr >= lat;
}

// Подчищает текст для озвучки: без разметки, ссылок и эмодзи.
function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ссылка ')
    .replace(/[*_#`>|~]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);
}

function outFile(ext) {
  // Держим только последние 20 файлов.
  try {
    const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of files.slice(20)) fs.rmSync(path.join(dir, x.f), { force: true });
  } catch { /* не критично */ }
  return path.join(dir, `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${ext}`);
}

function piper(text, voice, rate) {
  const exe = setup.piperExe();
  const model = setup.piperVoice(voice);
  if (!fs.existsSync(exe)) throw new Error('Piper не установлен — нажмите «Скачать компоненты»');
  if (!fs.existsSync(model)) throw new Error(`Голос ${voice} не скачан`);
  const out = outFile('wav');
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, ['--model', model, '--output_file', out, '--length_scale', String((1 / rate).toFixed(2))], {
      cwd: path.dirname(exe), windowsHide: true,
    });
    let err = '';
    proc.stderr.on('data', (d) => { err += d; });
    // Зависший Piper останавливал всю очередь речи: Jarvis молчал до перезапуска.
    const timer = setTimeout(() => { try { proc.kill(); } catch { /* уже завершён */ } reject(new Error('Piper не ответил за 30 с')); }, 30000);
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.stdin.on('error', () => { /* процесс завершился раньше — причину даст exit */ });
    proc.on('exit', (code) => { clearTimeout(timer); return code === 0 && fs.existsSync(out) ? resolve(out) : reject(new Error('Piper: ' + err.slice(-300))); });
    proc.stdin.end(text, 'utf8');
  });
}

function ps(script, timeout = 30000) {
  const enc = Buffer.from('[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { windowsHide: true, timeout, maxBuffer: 1 << 20 },
      (err, out, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(0, 300))) : resolve(String(out))));
  });
}

const psStr = (s) => "'" + String(s).replace(/'/g, "''") + "'";

async function windowsVoices() {
  const out = await ps('Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | % { $_.VoiceInfo.Name + "|" + $_.VoiceInfo.Culture.Name }');
  return out.split(/\r?\n/).filter(Boolean).map((l) => {
    const [name, culture] = l.split('|');
    return { name, culture };
  });
}

async function windows(text, voice, rate) {
  const out = outFile('wav');
  const r = Math.max(-10, Math.min(10, Math.round((rate - 1) * 10)));
  await ps(`Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer;` +
    (voice ? `$s.SelectVoice(${psStr(voice)});` : '') +
    `$s.Rate=${r}; $s.SetOutputToWaveFile(${psStr(out)}); $s.Speak(${psStr(text)}); $s.Dispose()`);
  return out;
}

async function openai(text, voice, rate, key) {
  if (!key) throw new Error('Для голосов OpenAI нужен ключ OpenAI');
  const res = await aifetch.fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: voice || 'onyx', input: text, instructions: OPENAI_STYLE, speed: rate, response_format: 'mp3' }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('OpenAI TTS: ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const out = outFile('mp3');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  return out;
}

async function elevenVoices(key) {
  if (!key) throw new Error('Нужен ключ ElevenLabs');
  const res = await aifetch.fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('ElevenLabs: ' + res.status);
  const body = await res.json();
  return (body.voices || []).map((v) => ({ id: v.voice_id, name: v.name }));
}

async function eleven(text, voice, rate, key) {
  if (!key) throw new Error('Нужен ключ ElevenLabs');
  if (!voice) throw new Error('Выберите голос ElevenLabs');
  const res = await aifetch.fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'xi-api-key': key },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: rate } }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('ElevenLabs: ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const out = outFile('mp3');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  return out;
}

// ---- Gemini: 6 мужских (спокойные, низкие) и 6 женских (приятные, высокие) голосов, говорят по-русски ----
const GEMINI_VOICES = {
  male: [
    { id: 'Charon', title: 'Charon — глубокий, повествовательный' },
    { id: 'Algieba', title: 'Algieba — бархатный' },
    { id: 'Schedar', title: 'Schedar — ровный, размеренный' },
    { id: 'Iapetus', title: 'Iapetus — чёткий, спокойный' },
    { id: 'Orus', title: 'Orus — твёрдый, уверенный' },
    { id: 'Algenib', title: 'Algenib — низкий, с хрипотцой' },
  ],
  female: [
    { id: 'Leda', title: 'Leda — молодой, лёгкий' },
    { id: 'Zephyr', title: 'Zephyr — светлый, яркий' },
    { id: 'Autonoe', title: 'Autonoe — звонкий' },
    { id: 'Aoede', title: 'Aoede — воздушный' },
    { id: 'Despina', title: 'Despina — мягкий, нежный' },
    { id: 'Laomedeia', title: 'Laomedeia — живой, тёплый' },
  ],
};
const GEMINI_STYLE = {
  male: 'спокойно, размеренно, низким бархатным голосом, как невозмутимый ИИ-дворецкий',
  female: 'приятным мягким высоким голосом, тепло и спокойно',
};
const GEMINI_TTS = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function geminiGender(voice) {
  return GEMINI_VOICES.female.some((v) => v.id === voice) ? 'female' : 'male';
}

// Аудио из ответа: steps[].content[] с type "audio" (последний блок).
function geminiAudio(body) {
  const blocks = [];
  for (const s of body?.steps || []) for (const c of s.content || []) if (c.type === 'audio' && c.data) blocks.push(c);
  return blocks.length ? Buffer.from(blocks[blocks.length - 1].data, 'base64') : null;
}

// Сырой PCM (16 бит, моно) → WAV, если сервис прислал звук без заголовка.
function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function geminiBody(text, voice, rate, model) {
  const pace = rate < 0.95 ? ', в неторопливом темпе' : rate > 1.1 ? ', в бодром темпе' : '';
  return {
    model: model || 'gemini-3.8-flash-tts',
    input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: GEMINI_STYLE[geminiGender(voice)] + pace }] }] }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: [{ voice: voice || 'Charon' }] },
  };
}

async function gemini(text, voice, rate, key, model) {
  if (!key) throw new Error('Для голосов Gemini нужен ключ Gemini (Jarvis → Нейросеть)');
  const res = await aifetch.fetch(GEMINI_TTS, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(geminiBody(text, voice, rate, model)),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('Gemini TTS: ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const audio = geminiAudio(await res.json());
  if (!audio) throw new Error('Gemini не вернул звук');
  const out = outFile('wav');
  fs.writeFileSync(out, audio.subarray(0, 4).toString() === 'RIFF' ? audio : pcmToWav(audio));
  return out;
}

// cfg — settings.jarvis.tts; getKey(provider) — ключи. Возвращает путь к файлу.
async function synth(text, cfg, getKey) {
  const t = speakable(text);
  if (!t) return null;
  const ru = isRussian(t);
  const rate = Math.max(0.6, Math.min(1.6, Number(cfg.rate) || 1));
  const engine = cfg.engine || 'piper';
  // Явный движок «клон»: русский — клоном, английский — Piper.
  if (engine === 'clone') {
    if (ru) return clone.synth(t, rate, outFile('wav'));
    return piper(t, cfg.voiceEn, rate);
  }
  // Готовый голос Джарвиса звучит для русской речи сам, без перенастройки:
  // движок остаётся Piper, его настройки не меняются, английский — голосом Piper.
  // forcePiper — только для кнопки ▶ у конкретного русского голоса Piper.
  if (ru && engine === 'piper' && !cfg.forcePiper && clone.status().installed) {
    return clone.synth(t, rate, outFile('wav'));
  }
  switch (engine) {
    case 'windows': return windows(t, ru ? cfg.windowsVoiceRu : cfg.windowsVoiceEn, rate);
    case 'openai': return openai(t, cfg.openaiVoice, rate, getKey('openai'));
    case 'elevenlabs': return eleven(t, cfg.elevenVoice, rate, getKey('elevenlabs'));
    case 'gemini': return gemini(t, cfg.geminiVoice, rate, getKey('gemini'), cfg.geminiModel);
    default: return piper(t, ru ? cfg.voiceRu : cfg.voiceEn, rate);
  }
}

module.exports = { OPENAI_VOICES, GEMINI_VOICES, geminiBody, geminiAudio, pcmToWav, init, synth, windowsVoices, elevenVoices, isRussian, speakable };
