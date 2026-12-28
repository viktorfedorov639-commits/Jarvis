// Локальное распознавание речи: whisper.cpp в режиме сервера (модель загружается в память один раз).
// Слушает только 127.0.0.1, звук никуда не уходит.
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const setup = require('./setup');

// Подсказка Whisper: термины, которые он иначе часто путает.
const PROMPT = 'Джарвис, напоминание, War Thunder, БР, РБ, АБ, СБ, Су-27, МиГ-29, F-16, F-14, Т-80, Леопард, Абрамс, ПВО, ракета, Jarvis.';

let proc = null;
let port = 0;
let ready = null;
let current = '';
let lastError = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitUp(timeoutMs, me) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (proc !== me) throw new Error(lastError || 'whisper-server завершился при запуске');
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
      if (r.status < 500) return;
    } catch { /* ещё не поднялся */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('whisper-server не запустился за отведённое время');
}

async function start(build, model) {
  const key = build + '|' + model;
  if (proc && current === key) return ready;
  stop();
  const exe = setup.whisperExe(build);
  const file = setup.whisperModel(model);
  if (!fs.existsSync(exe) || !fs.existsSync(file)) throw new Error('Whisper не установлен — нажмите «Скачать компоненты» в разделе Jarvis');
  port = await freePort();
  current = key;
  lastError = '';
  const threads = String(Math.max(2, Math.min(8, os.cpus().length - 2)));
  const me = spawn(exe, ['-m', file, '--host', '127.0.0.1', '--port', String(port), '-t', threads, '-l', 'auto'], {
    cwd: path.dirname(exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc = me;
  const tail = [];
  const keep = (d) => {
    tail.push(String(d));
    if (tail.length > 30) tail.shift();
  };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  me.on('error', (e) => { if (proc === me) { lastError = 'whisper-server не запустился: ' + e.message; proc = null; current = ''; } });
  // Только свой процесс: при перезапуске «exit» старого сервера приходит уже после запуска нового —
  // раньше он обнулял ссылку на новый, тот оставался работать сиротой, а Whisper считался выключенным.
  me.on('exit', (code) => {
    if (proc !== me) return;
    lastError = `whisper-server завершился (код ${code}). ${tail.join('').slice(-400)}`;
    proc = null;
    current = '';
  });
  // Большая модель на видеокарте грузится несколько секунд, на процессоре — дольше.
  const mine = waitUp(120000, me).catch((e) => {
    if (proc === me) stop();
    else try { me.kill(); } catch { /* уже завершён */ }
    throw e;
  });
  mine.catch(() => {}); // ошибку получит тот, кто ждёт ready; без этого — необработанное отклонение
  ready = mine;
  return ready;
}

function stop() {
  if (proc) {
    try { proc.kill(); } catch { /* уже завершён */ }
  }
  proc = null;
  current = '';
}

function running() {
  return !!proc;
}

// wav: Buffer (16 кГц, моно, 16 бит). language: auto | ru | en.
async function transcribe(wav, language = 'auto') {
  if (!proc) throw new Error(lastError || 'Whisper не запущен');
  await ready;
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0.0');
  form.append('language', language);
  form.append('prompt', PROMPT);
  const res = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('Whisper: HTTP ' + res.status);
  const body = await res.json();
  return clean(body.text || '');
}

// Убирает служебные метки Whisper и «галлюцинации» на тишине.
function clean(text) {
  const t = String(text)
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(продолжение следует|субтитры|спасибо за просмотр|thanks for watching|you)\.?\.{0,2}$/i.test(t)) return '';
  return t;
}

module.exports = { start, stop, running, transcribe, clean, PROMPT };
