// Загрузка локальных компонентов Jarvis: whisper.cpp (распознавание), модель Whisper, Piper (голоса).
// Всё скачивается в папку данных приложения с официальных источников (GitHub, Hugging Face).
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { execFile } = require('child_process');

const HF_WHISPER = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
// Голоса Piper: язык, файл на Hugging Face, описание.
// Тег v1.0.0 обязателен: в свежих конфигах голосов (main) появились многобуквенные фонемы
// ("aɪ", "eɪ"…), которые Piper 1.2.0 не умеет читать и падает с "is not a single codepoint".
const HF_PIPER = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/';
const PIPER_ZIP = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip';
const WHISPER_FALLBACK_TAG = 'b5454';

const WHISPER_MODELS = {
  'base': { title: 'Base — быстрая, попроще', mb: 148 },
  'small-q5_1': { title: 'Small — баланс', mb: 190 },
  'medium-q5_0': { title: 'Medium — точная', mb: 539 },
  'large-v3-turbo-q5_0': { title: 'Large v3 Turbo — самая точная (рекомендуется)', mb: 574 },
};

const WHISPER_BUILDS = {
  cpu: { asset: 'whisper-bin-x64.zip', title: 'Процессор', mb: 9 },
  cuda: { asset: 'whisper-bin-win-cuda-12.4.0-x64.zip', title: 'Видеокарта NVIDIA (CUDA)', mb: 685 },
};

// Голоса Piper: язык, файл на Hugging Face, описание.
const PIPER_VOICES = {
  'en_GB-jarvis-high': { lang: 'en', title: 'J.A.R.V.I.S. — голос из «Железного человека» (британский, только английский)' },
  'ru_RU-denis-medium': { lang: 'ru', title: 'Денис — спокойный мужской' },
  'ru_RU-dmitri-medium': { lang: 'ru', title: 'Дмитрий — низкий мужской' },
  'ru_RU-ruslan-medium': { lang: 'ru', title: 'Руслан — бодрый мужской' },
  'ru_RU-irina-medium': { lang: 'ru', title: 'Ирина — женский' },
  'en_GB-alan-medium': { lang: 'en', title: 'Alan — британский мужской' },
  'en_GB-northern_english_male-medium': { lang: 'en', title: 'Northern — британский северный' },
  'en_US-ryan-high': { lang: 'en', title: 'Ryan — американский мужской' },
  'en_US-joe-medium': { lang: 'en', title: 'Joe — американский низкий' },
  'en_US-lessac-high': { lang: 'en', title: 'Lessac — нейтральный' },
  'en_GB-jenny_dioco-medium': { lang: 'en', title: 'Jenny — британский женский' },
};

let root = '';
let busy = null;
let onProgress = () => {};

function init(dir, progressFn) {
  root = dir;
  onProgress = progressFn || onProgress;
  fs.mkdirSync(root, { recursive: true });
}

const p = (...parts) => path.join(root, ...parts);

// Голоса из неофициальных репозиториев (вне rhasspy/piper-voices): имя -> базовый URL с файлами.
const PIPER_VOICE_BASES = {
  'en_GB-jarvis-high': 'https://huggingface.co/vishalrao8/piper-jarvis-high/resolve/main/',
};

function piperVoiceUrl(name) {
  if (PIPER_VOICE_BASES[name]) return `${PIPER_VOICE_BASES[name]}${name}.onnx`;
  const [locale, speaker, quality] = name.split('-');
  return `${HF_PIPER}${locale.split('_')[0]}/${locale}/${speaker}/${quality}/${name}.onnx`;
}

// Голос пригоден для установленного Piper, только если конфиг старого формата:
// все ключи phoneme_id_map — одиночные кодовые точки.
function voiceCompatible(name) {
  const model = piperVoice(name);
  const cfgFile = model + '.json';
  if (!fs.existsSync(model) || !fs.existsSync(cfgFile)) return false;
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const map = j && j.phoneme_id_map;
    return !!map && Object.keys(map).every((k) => [...k].length === 1);
  } catch {
    return false;
  }
}

function whisperExe(build) {
  return p('whisper-' + build, 'Release', 'whisper-server.exe');
}
function whisperModel(name) {
  return p('models', `ggml-${name}.bin`);
}
function piperExe() {
  return p('piper', 'piper', 'piper.exe');
}
function piperVoice(name) {
  return p('voices', name + '.onnx');
}

function detectGpu() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name -join ";"'],
      { windowsHide: true, timeout: 15000 }, (err, out) => resolve(err ? '' : String(out).trim()));
  });
}

async function resolveBuild(build) {
  if (build === 'cpu' || build === 'cuda') return build;
  return /nvidia/i.test(await detectGpu()) ? 'cuda' : 'cpu';
}

function status(cfg, build) {
  const voices = {};
  for (const v of Object.keys(PIPER_VOICES)) voices[v] = voiceCompatible(v);
  return {
    busy,
    build,
    whisperBin: fs.existsSync(whisperExe(build)),
    whisperModel: fs.existsSync(whisperModel(cfg.whisper.model)),
    piperBin: fs.existsSync(piperExe()),
    voices,
  };
}

async function download(url, dest, label) {
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'DeskPilot' } });
  if (!res.ok) throw new Error(`Не удалось скачать ${label}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  let got = 0;
  let last = 0;
  const part = dest + '.part';
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(part);
    const src = Readable.fromWeb(res.body);
    src.on('data', (chunk) => {
      got += chunk.length;
      if (Date.now() - last > 300) {
        last = Date.now();
        onProgress({ label, got, total });
      }
    });
    src.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    src.pipe(out);
  });
  fs.renameSync(part, dest);
  onProgress({ label, got, total, done: true });
}

function unzip(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', zip, '-C', dir], { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}

// Ищет ссылку на сборку whisper.cpp в последних релизах (у новых тегов бывают релизы без файлов).
async function whisperAssetUrl(asset) {
  try {
    const res = await fetch('https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10', {
      headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' },
    });
    if (res.ok) {
      for (const r of await res.json()) {
        const a = (r.assets || []).find((x) => x.name === asset);
        if (a) return a.browser_download_url;
      }
    }
  } catch { /* запасной вариант ниже */ }
  return `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_FALLBACK_TAG}/${asset}`;
}

async function installAll(cfg, build) {
  if (busy) throw new Error('Загрузка уже идёт');
  busy = 'start';
  try {
    if (!fs.existsSync(whisperExe(build))) {
      busy = 'whisper';
      const zip = p('dl', WHISPER_BUILDS[build].asset);
      await download(await whisperAssetUrl(WHISPER_BUILDS[build].asset), zip, `Whisper (${WHISPER_BUILDS[build].title})`);
      await unzip(zip, p('whisper-' + build));
      fs.rmSync(zip, { force: true });
      if (!fs.existsSync(whisperExe(build))) throw new Error('В архиве whisper.cpp нет whisper-server.exe');
    }
    busy = 'model';
    await download(`${HF_WHISPER}ggml-${cfg.whisper.model}.bin`, whisperModel(cfg.whisper.model), `Модель Whisper ${cfg.whisper.model}`);
    if (!fs.existsSync(piperExe())) {
      busy = 'piper';
      const zip = p('dl', 'piper.zip');
      await download(PIPER_ZIP, zip, 'Piper (голоса)');
      await unzip(zip, p('piper'));
      fs.rmSync(zip, { force: true });
    }
    busy = 'voices';
    for (const v of new Set([cfg.tts.voiceRu, cfg.tts.voiceEn])) if (PIPER_VOICES[v]) await installVoice(v);
  } finally {
    busy = null;
  }
}

async function installVoice(name) {
  if (!PIPER_VOICES[name]) throw new Error('Неизвестный голос: ' + name);
  const url = piperVoiceUrl(name);
  const model = piperVoice(name);
  // Несовместимый (новый) конфиг заменяем старым: сам файл голоса при этом не трогаем.
  if (fs.existsSync(model + '.json') && !voiceCompatible(name)) fs.rmSync(model + '.json', { force: true });
  await download(url + '.json', model + '.json', `Голос ${name} (настройки)`);
  await download(url, model, `Голос ${name}`);
}

module.exports = {
  WHISPER_MODELS, WHISPER_BUILDS, PIPER_VOICES,
  init, status, installAll, installVoice, resolveBuild, detectGpu, download, unzip,
  whisperExe, whisperModel, piperExe, piperVoice, piperVoiceUrl, voiceCompatible,
};
