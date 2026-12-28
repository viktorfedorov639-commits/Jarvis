// «Ухо» Jarvis (скрытое окно). Всё локально:
// - постоянно слушает слово «Джарвис» офлайн-моделью Vosk (если включено);
// - по слову или горячей клавише записывает фразу до паузы и отдаёт WAV (16 кГц) для Whisper;
// - проигрывает ответы Jarvis.
/* global Vosk */
const WAKE = /(дж?[аеяэ]рв[иеыя]с|жарвис|чарвис|джарви|jarvis|jervis)/i;
const RATE = 16000;
const PREROLL_SEC = 1.8;
const MAX_SEC = 25;
const MIC_RETRY_MS = 3000;
const MIC_MUTE_RESTART_MS = 2000;
const MIC_WATCHDOG_MS = 2000;
const MIC_STALE_MS = 5000;

// По умолчанию ждём команду config от главного процесса: при отключённом слове-активаторе
// окно не должно само загружать Vosk-модель и открывать микрофон.
let cfg = { wake: false, silenceMs: 1300, mic: '' };
let model = null;
let recognizer = null;
let audio = null; // { ctx, stream, source, proc, track, lastFrame, watch, muteTimer }
let opening = null;
let recovering = null;
let retryTimer = null;
let lastMicError = '';
let capture = null;
let ring = [];
let ringLen = 0;
let noise = 0.004;
let player = null;
let lastPartialSent = 0;

const send = (m) => window.api.send('jarvis:ear', m);

function newRecognizer() {
  if (recognizer) {
    try { recognizer.remove(); } catch { /* уже удалён */ }
    recognizer = null;
  }
  // Vosk нужен только для постоянного прослушивания и живых подсказок; при работе по горячей
  // клавише без wake word записываем звук и отдаём его Whisper, не поднимая тяжёлую модель.
  if (!cfg.wake || !model || !audio) return;
  recognizer = new model.KaldiRecognizer(audio.ctx.sampleRate);
  recognizer.on('partialresult', (m) => onText(m.result && m.result.partial, false));
  recognizer.on('result', (m) => onText(m.result && m.result.text, true));
}

async function openMic() {
  if (audio) return;
  if (opening) return opening;
  let pendingStream = null;
  let pendingCtx = null;
  opening = (async () => {
    if (!model && cfg.wake) model = await Vosk.createModel('app://local/models/vosk-ru.tar.gz', -1);
    const audioC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    const getMic = (withDevice) => navigator.mediaDevices.getUserMedia({
      video: false,
      audio: withDevice && cfg.mic ? { ...audioC, deviceId: { exact: cfg.mic } } : audioC,
    });
    let stream;
    try {
      stream = await getMic(true);
    } catch (e) {
      // Discord/другое приложение могло временно занять выбранный вход: пробуем системный.
      const recoverable = ['OverconstrainedError', 'NotFoundError', 'DevicesNotFoundError', 'NotReadableError', 'AbortError'];
      if (!cfg.mic || !recoverable.includes(e.name)) throw e;
      stream = await getMic(false);
    }
    pendingStream = stream;
    const ctx = new AudioContext();
    pendingCtx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const track = stream.getAudioTracks()[0];
    const deviceId = track?.getSettings?.().deviceId || '';
    const a = { ctx, stream, source, proc, track, deviceId, lastFrame: Date.now(), watch: null, muteTimer: null };
    audio = a;
    newRecognizer();
    proc.onaudioprocess = onFrame;
    source.connect(proc);
    proc.connect(ctx.destination);

    // Windows/Discord могут не закрыть поток, а лишь заглушить его или приостановить AudioContext.
    track.onended = () => { if (audio === a) recoverMic(); };
    track.onmute = () => {
      if (audio !== a || a.muteTimer) return;
      a.muteTimer = setTimeout(() => {
        a.muteTimer = null;
        if (audio === a && track.muted) recoverMic();
      }, MIC_MUTE_RESTART_MS);
      if (a.muteTimer.unref) a.muteTimer.unref();
    };
    track.onunmute = () => { clearTimeout(a.muteTimer); a.muteTimer = null; };
    ctx.onstatechange = () => {
      if (audio !== a) return;
      if (ctx.state === 'closed') recoverMic();
      else if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => recoverMic());
    };
    a.watch = setInterval(() => {
      if (audio !== a || !cfg.wake || capture) return;
      if (track.readyState === 'ended' || track.muted || Date.now() - a.lastFrame > MIC_STALE_MS) recoverMic();
      else if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => recoverMic());
    }, MIC_WATCHDOG_MS);
    if (a.watch.unref) a.watch.unref();
    if (ctx.state === 'suspended' && ctx.resume) await ctx.resume();
  })();
  try {
    await opening;
  } catch (e) {
    if (audio) closeMic();
    else {
      if (pendingStream) pendingStream.getTracks().forEach((t) => t.stop());
      if (pendingCtx) try { pendingCtx.close(); } catch { /* уже закрыт */ }
    }
    throw e;
  } finally {
    opening = null;
  }
}

function closeMic() {
  if (!audio) return;
  const a = audio;
  audio = null;
  clearInterval(a.watch);
  clearTimeout(a.muteTimer);
  if (a.track) {
    a.track.onended = null;
    a.track.onmute = null;
    a.track.onunmute = null;
  }
  try { a.proc.disconnect(); } catch { /* уже отключён */ }
  try { a.source.disconnect(); } catch { /* уже отключён */ }
  a.stream.getTracks().forEach((t) => t.stop());
  try { a.ctx.close(); } catch { /* уже закрыт */ }
  try { recognizer.remove(); } catch { /* ignore */ }
  recognizer = null;
}

function clearMicRetry() {
  clearTimeout(retryTimer);
  retryTimer = null;
}

function queueMicRetry(error) {
  if (error && error.name === 'NotAllowedError') return;
  if (!cfg.wake || capture || retryTimer || audio || opening) return;
  retryTimer = setTimeout(async () => {
    retryTimer = null;
    if (!cfg.wake || capture || audio) return;
    if (recovering) return queueMicRetry();
    try {
      await openMic();
      lastMicError = '';
      send({ type: 'wakeReady', ok: true });
    } catch (e) {
      micError(e, true);
      queueMicRetry(e);
    }
  }, MIC_RETRY_MS);
  if (retryTimer.unref) retryTimer.unref();
}

function recoverMic() {
  if (!cfg.wake || capture) return Promise.resolve();
  if (recovering) return recovering;
  recovering = (async () => {
    clearMicRetry();
    if (opening) try { await opening; } catch { /* ниже будет новая попытка */ }
    if (!cfg.wake || capture) return;
    closeMic();
    try {
      await openMic();
      lastMicError = '';
      send({ type: 'wakeReady', ok: true });
    } catch (e) {
      micError(e, true);
      queueMicRetry(e);
    }
  })().finally(() => { recovering = null; });
  return recovering;
}

function downsample(data, sr) {
  const ratio = sr / RATE;
  const out = new Float32Array(Math.floor(data.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(data.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += data[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

function onFrame(e) {
  const a = audio;
  if (!a) return;
  a.lastFrame = Date.now();
  const data = e.inputBuffer.getChannelData(0);
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  const rms = Math.sqrt(sum / data.length);
  const pcm = downsample(data, a.ctx.sampleRate);
  const speech = rms > Math.max(0.012, noise * 3.5);
  if (!speech) noise = noise * 0.97 + rms * 0.03;

  if (capture) {
    capture.chunks.push(pcm);
    capture.len += pcm.length;
    const now = Date.now();
    if (speech) {
      capture.hadSpeech = true;
      capture.lastVoice = now;
    }
    const limitNoSpeech = capture.reason === 'confirm' ? 7000 : 8000;
    if (capture.len / RATE > MAX_SEC) finish();
    else if (capture.hadSpeech && now - capture.lastVoice > cfg.silenceMs) finish();
    else if (!capture.hadSpeech && now - capture.started > limitNoSpeech) cancel();
  } else {
    ring.push(pcm);
    ringLen += pcm.length;
    while (ring.length > 1 && ringLen - ring[0].length > PREROLL_SEC * RATE) ringLen -= ring.shift().length;
  }
  if (recognizer && (capture || cfg.wake)) {
    try { recognizer.acceptWaveform(e.inputBuffer); } catch { /* пропуск кадра */ }
  }
}

function onText(text, final) {
  if (!text) return;
  if (capture) {
    if (final) {
      capture.committed = (capture.committed + ' ' + text).trim();
      capture.partial = '';
    } else capture.partial = text;
    const now = Date.now();
    if (final || now - lastPartialSent > 150) {
      lastPartialSent = now;
      send({ type: 'partial', text: (capture.committed + ' ' + capture.partial).trim() });
    }
    return;
  }
  if (cfg.wake && WAKE.test(text)) start('wake', true, text);
}

async function start(reason, preroll = false, seed = '') {
  try {
    await openMic();
    if (cfg.wake && lastMicError) {
      lastMicError = '';
      send({ type: 'wakeReady', ok: true });
    }
  } catch (e) {
    micError(e);
    queueMicRetry(e);
    return;
  }
  if (capture) return;
  stopPlay();
  const now = Date.now();
  capture = {
    reason, started: now, lastVoice: now, hadSpeech: preroll,
    chunks: preroll ? ring.slice() : [], len: preroll ? ringLen : 0,
    committed: '', partial: preroll ? seed : '',
  };
  ring = [];
  ringLen = 0;
  // Слово-активатор уже в буфере; для клавиши — чистый распознаватель, чтобы подсказка была только из новой фразы.
  if (!preroll && cfg.wake) newRecognizer();
  send({ type: 'listening', reason });
}

function encodeWav(chunks, len) {
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, len * 2, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++, o += 2) v.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

function endCapture() {
  const c = capture;
  capture = null;
  if (audio && cfg.wake) newRecognizer(); // сбрасываем, чтобы та же фраза не сработала как новое «Джарвис»
  if (!cfg.wake) closeMic();
  return c;
}

function finish() {
  if (!capture) return;
  const c = endCapture();
  send({ type: 'audio', reason: c.reason, wav: encodeWav(c.chunks, c.len), vosk: (c.committed + ' ' + c.partial).trim() });
}

function cancel() {
  if (!capture) return;
  const c = endCapture();
  send({ type: 'cancel', reason: c.reason });
}

function micError(e, background = false) {
  const msg = e && e.name === 'NotAllowedError'
    ? 'Нет доступа к микрофону (Параметры Windows → Конфиденциальность → Микрофон)'
    : e && e.name === 'NotReadableError'
      ? 'Микрофон временно занят другим приложением или недоступен — повторяю подключение'
      : 'Микрофон/модель: ' + (e && e.message ? e.message : e);
  const fresh = msg !== lastMicError;
  lastMicError = msg;
  send({ type: 'wakeReady', ok: false, error: msg });
  if (!background || fresh) send({ type: 'error', error: msg });
}

function stopPlay() {
  if (!player) return;
  const p = player;
  player = null;
  p.audio.pause();
  send({ type: 'played', id: p.id });
}

function play(id, url) {
  stopPlay();
  const a = new Audio(url);
  player = { id, audio: a };
  const done = () => {
    if (player && player.id === id) {
      player = null;
      send({ type: 'played', id });
    }
  };
  a.onended = done;
  a.onerror = done;
  a.play().catch(done);
}

async function configure(c) {
  const micChanged = c.mic !== undefined && c.mic !== cfg.mic;
  cfg = { ...cfg, ...c };
  if (micChanged && audio && !capture) closeMic(); // переоткрыть поток на новом микрофоне
  if (cfg.wake) {
    try {
      await openMic();
      clearMicRetry();
      lastMicError = '';
      send({ type: 'wakeReady', ok: true });
    } catch (e) {
      micError(e);
      queueMicRetry(e);
    }
  } else {
    clearMicRetry();
    send({ type: 'wakeReady', ok: false });
    if (!capture) closeMic();
  }
}

navigator.mediaDevices.addEventListener?.('devicechange', () => {
  if (cfg.wake && !capture) recoverMic();
});

window.api.on('jarvis:cmd', (c) => {
  if (c.cmd === 'config') configure(c);
  if (c.cmd === 'capture') start(c.reason || 'hotkey');
  if (c.cmd === 'finish') {
    if (capture && capture.hadSpeech) finish();
    else cancel();
  }
  if (c.cmd === 'play') play(c.id, c.url);
  if (c.cmd === 'stopPlay') stopPlay();
});

send({ type: 'ready' });
