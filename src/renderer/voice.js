// Распознавание речи офлайн: микрофон → Vosk (WASM). Модели грузятся из локальных файлов приложения.
/* global Vosk */
const models = {};
let session = null;
let startToken = 0;

const $ = (id) => document.getElementById(id);

function ui(mode, title, partial, lang) {
  $('pill').className = 'pill ' + mode;
  $('title').textContent = title;
  if (partial !== undefined) $('partial').textContent = partial || '…';
  if (lang) $('lang').textContent = lang.toUpperCase();
}

function report(patch) {
  window.api.send('voice:state', patch);
}

function getModel(lang) {
  if (!models[lang]) {
    models[lang] = Vosk.createModel(`app://local/models/vosk-${lang}.tar.gz`, -1).catch((e) => {
      delete models[lang];
      throw e;
    });
  }
  return models[lang];
}

async function stop() {
  startToken++;
  const s = session;
  session = null;
  if (s) {
    try { s.recognizer.retrieveFinalResult(); } catch { /* ignore */ }
    // Даём распознавателю отдать последнюю фразу.
    await new Promise((r) => setTimeout(r, 400));
    s.processor.disconnect();
    s.source.disconnect();
    s.stream.getTracks().forEach((t) => t.stop());
    s.ctx.close();
    try { s.recognizer.remove(); } catch { /* ignore */ }
  }
  ui('', 'Диктовка остановлена', '');
  report({ listening: false, loading: false, partial: '' });
}

async function start(lang) {
  if (session) await stop();
  const token = ++startToken;
  ui('loading', 'Загрузка модели…', 'первый запуск может занять до минуты', lang);
  report({ loading: true, listening: false, lang, error: null });
  try {
    const model = await getModel(lang);
    const stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
    if (token !== startToken) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const ctx = new AudioContext();
    const recognizer = new model.KaldiRecognizer(ctx.sampleRate);
    recognizer.on('result', (m) => {
      const text = m.result && m.result.text;
      if (text) window.api.send('voice:result', text);
      if (session) ui('listening', 'Слушаю…', '');
    });
    recognizer.on('partialresult', (m) => {
      const p = m.result && m.result.partial;
      if (session && p) ui('listening', 'Слушаю…', p);
    });
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (e) => {
      try { recognizer.acceptWaveform(e.inputBuffer); } catch { /* пропуск кадра */ }
    };
    source.connect(processor);
    processor.connect(ctx.destination);
    session = { ctx, stream, source, processor, recognizer };
    ui('listening', 'Слушаю… (повторное нажатие — стоп)', '', lang);
    report({ loading: false, listening: true, lang });
  } catch (e) {
    const msg = e && e.name === 'NotAllowedError'
      ? 'Нет доступа к микрофону (Параметры Windows → Конфиденциальность → Микрофон)'
      : 'Ошибка: ' + (e && e.message ? e.message : e);
    ui('error', 'Голосовой ввод недоступен', msg);
    report({ loading: false, listening: false, error: msg });
  }
}

window.api.on('voice:cmd', (c) => {
  if (c.cmd === 'start') start(c.lang || 'ru');
  if (c.cmd === 'stop') stop();
  // Подготовка модели заранее (без микрофона), чтобы первая диктовка стартовала быстрее.
  if (c.cmd === 'preload') {
    const t0 = Date.now();
    getModel(c.lang || 'ru')
      .then(() => report({ modelReady: c.lang || 'ru', modelLoadMs: Date.now() - t0 }))
      .catch((e) => report({ error: 'Модель не загрузилась: ' + (e && e.message ? e.message : e) }));
  }
});
