// Локальный клон голоса Jarvis для русского языка: XTTS-v2 (coqui-tts) в отдельном окружении Python.
// Сервер запускается по требованию, слушает только 127.0.0.1 и останавливается после простоя.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const IDLE_MS = 15 * 60 * 1000; // держим модель в памяти 15 минут после последнего синтеза
const READY_TIMEOUT_MS = 90000; // импорт torch/TTS и старт HTTP-сервера
const FIRST_SYNTH_TIMEOUT_MS = 240000; // загрузка XTTS-v2 на GPU + синтез
const SYNTH_TIMEOUT_MS = 120000;

let dataDir = '';
let proc = null;
let port = 0;
let token = '';
let ready = false;
let starting = null;
let idleTimer = null;
let lastError = '';
let stderrTail = '';

const serverScript = () => path.join(__dirname, 'clone', 'xtts_server.py').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const baseDir = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DeskPilot', 'voice-clone');
const pythonExe = () => path.join(baseDir(), 'venv', 'Scripts', 'python.exe');
const referenceFile = () => path.join(dataDir || baseDir(), 'reference.wav');

function init(d) {
  dataDir = d;
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  lastError = '';
}

function errText(e) {
  return String((e && e.message) || e || 'неизвестная ошибка');
}

function tail() {
  const t = stderrTail.trim().split(/\r?\n/).slice(-4).join(' | ');
  return t ? ' — ' + t.slice(-400) : '';
}

function status() {
  return {
    installed: fs.existsSync(pythonExe()) && fs.existsSync(serverScript()) && fs.existsSync(referenceFile()),
    python: fs.existsSync(pythonExe()),
    script: fs.existsSync(serverScript()),
    reference: fs.existsSync(referenceFile()),
    running: !!(proc && ready && port),
    loading: !!starting,
    error: lastError,
    dir: baseDir(),
  };
}

function clearIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

// venv\Scripts\python.exe на Windows — это лаунчер, который запускает настоящий интерпретатор дочерним процессом.
// Поэтому убиваем всё дерево процессов, иначе настоящий сервер остаётся висеть с занятой видеопамятью.
function killTree(p) {
  if (!p) return;
  if (process.platform === 'win32' && p.pid) {
    try {
      spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* ниже попробуем обычный kill */ }
    const t = setTimeout(() => { try { p.kill(); } catch { /* уже завершён */ } }, 1500);
    if (t.unref) t.unref();
    p.once('exit', () => clearTimeout(t));
  } else {
    try { p.kill('SIGKILL'); } catch { /* уже завершён */ }
  }
}

function resetIdle() {
  clearIdle();
  idleTimer = setTimeout(() => { if (!starting) stop(); }, IDLE_MS);
  if (idleTimer.unref) idleTimer.unref();
}

function stop() {
  clearIdle();
  const p = proc;
  proc = null;
  ready = false;
  port = 0;
  if (p) {
    p._intentional = true;
    killTree(p);
  }
}

function start() {
  if (proc && ready && port) return Promise.resolve();
  if (starting) return starting;
  starting = new Promise((resolve, reject) => {
    const py = pythonExe();
    const script = serverScript();
    const ref = referenceFile();
    if (!fs.existsSync(py)) return reject(new Error('локальный клон голоса не установлен: нет окружения ' + baseDir()));
    if (!fs.existsSync(script)) return reject(new Error('не найден сервер клона голоса: ' + script));
    if (!fs.existsSync(ref)) return reject(new Error('не найден образец голоса для клона: ' + ref));
    token = crypto.randomBytes(16).toString('hex');
    stderrTail = '';
    port = 0;
    ready = false;
    const p = spawn(py, [script, '--port', '0', '--reference', ref], {
      cwd: baseDir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        COQUI_TOS_AGREED: '1',
        TTS_HOME: path.join(baseDir(), 'tts-home'),
        HF_HOME: path.join(baseDir(), 'hf-home'),
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        DP_CLONE_TOKEN: token,
      },
    });
    proc = p;
    let out = '';
    let settled = false;
    const timer = setTimeout(() => fail(new Error('сервер клона голоса не запустился за ' + Math.round(READY_TIMEOUT_MS / 1000) + ' с')), READY_TIMEOUT_MS);
    function fail(e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lastError = errText(e);
      if (proc === p) proc = null;
      ready = false;
      port = 0;
      killTree(p);
      reject(e);
    }
    p.stdout.on('data', (d) => {
      out += d.toString('utf8');
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i).trim();
        out = out.slice(i + 1);
        const m = /^READY (\d+)/.exec(line);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          port = Number(m[1]);
          ready = true;
          lastError = '';
          resolve();
        }
      }
    });
    p.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString('utf8')).slice(-4000); });
    p.on('error', (e) => fail(new Error('не удалось запустить Python клона: ' + errText(e))));
    p.on('exit', (code) => {
      if (proc === p) {
        proc = null;
        ready = false;
        port = 0;
      }
      clearIdle();
      if (!settled) {
        if (p._intentional) {
          settled = true;
          clearTimeout(timer);
          const err = new Error('сервер клона остановлен');
          err.intentional = true;
          reject(err);
        } else {
          fail(new Error('сервер клона завершился (код ' + code + ')' + tail()));
        }
      } else if (code && !p._intentional) {
        lastError = 'сервер клона завершился (код ' + code + ')' + tail();
      }
    });
  }).finally(() => { starting = null; });
  return starting;
}

function postTts(p, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1', port: p, path: '/tts', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': payload.length, 'x-dp-token': token },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode === 200) return resolve(buf);
        let msg = 'HTTP ' + res.statusCode;
        try { msg = JSON.parse(buf.toString('utf8')).error || msg; } catch { /* не JSON */ }
        const err = new Error(msg);
        err.statusCode = res.statusCode;
        reject(err);
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('клон голоса не ответил вовремя')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function synth(text, rate, outFile) {
  const body = {
    text: String(text || '').slice(0, 2000),
    language: 'ru',
    rate: Math.max(0.6, Math.min(1.6, Number(rate) || 1)),
  };
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const wasReady = !!(proc && ready && port);
    try {
      await start();
      const buf = await postTts(port, body, wasReady ? SYNTH_TIMEOUT_MS : FIRST_SYNTH_TIMEOUT_MS);
      fs.writeFileSync(outFile, buf);
      lastError = '';
      resetIdle();
      return outFile;
    } catch (e) {
      lastErr = e;
      lastError = errText(e);
      // Ошибка синтеза/модели — повтор не поможет; обрыв соединения — перезапустим сервер один раз.
      if (e && e.statusCode) break;
      stop();
      if (attempt === 1) break;
    }
  }
  throw new Error('локальный клон голоса: ' + errText(lastErr));
}

function warm() {
  return start().then(() => { resetIdle(); }).catch((e) => { lastError = errText(e); });
}

module.exports = { init, status, synth, warm, stop, baseDir, pythonExe, referenceFile, serverScript };
