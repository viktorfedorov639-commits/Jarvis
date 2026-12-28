// FPS через PresentMon (Intel, MIT): отдельный процесс слушает кадры игры и отдаёт CSV в stdout.
// PresentMon не вмешивается в игру; запись идёт только пока запущена игра, файлов на диске не остаётся.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Гистограмма времени кадра с шагом 0,1 мс: считается без хранения всех кадров.
const BIN_MS = 0.1;
const BINS = 10001; // последняя ячейка — всё, что дольше 1000 мс

function splitCsv(line) {
  const out = [];
  let cur = '';
  let quote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quote && line[i + 1] === '"') { cur += '"'; i++; } else quote = !quote;
    } else if (ch === ',' && !quote) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function headerIndex(line) {
  const cols = splitCsv(line).map((c) => c.trim().toLowerCase());
  const find = (...names) => cols.findIndex((c) => names.includes(c));
  return {
    app: find('application', 'processname'),
    pid: find('processid', 'pid'),
    ms: find('msbetweenpresents', 'msbetweendisplaychange'),
    time: find('timeinseconds', 'cpustarttime', 'cpustartqpc', 'cpustartqpctime'),
  };
}

// Строка CSV PresentMon → { app, pid, ms, t } или null.
function parseRow(line, head) {
  if (!head || head.ms < 0) return null;
  const c = splitCsv(line);
  const ms = Number(c[head.ms]);
  if (!(ms > 0) || ms > 60000) return null;
  return {
    app: head.app >= 0 ? String(c[head.app] || '') : '',
    pid: head.pid >= 0 ? Number(c[head.pid]) || 0 : 0,
    ms,
    t: head.time >= 0 ? Number(c[head.time]) : NaN,
  };
}

// Счётчик FPS: среднее, 1% и 0,1% low, живой FPS за последнюю секунду, ряд по 5 секунд.
class FpsMeter {
  constructor() {
    this.hist = new Uint32Array(BINS);
    this.frames = 0;
    this.sumMs = 0;
    this.minMs = Infinity;
    this.maxMs = 0;
    this.series = []; // { t, fps }
    this.live = null; // FPS за последнюю завершённую секунду
    this.bucket5 = null; // { t, frames, sumMs }
    this.window = null; // { start, frames } — текущая секунда
  }

  add(ms, at = Date.now()) {
    if (!(ms > 0) || ms > 60000) return;
    this.frames++;
    this.sumMs += ms;
    if (ms < this.minMs) this.minMs = ms;
    if (ms > this.maxMs) this.maxMs = ms;
    const bin = Math.min(BINS - 1, Math.floor(ms / BIN_MS));
    this.hist[bin]++;

    if (!this.window) this.window = { start: at, frames: 0 };
    this.window.frames++;
    if (at - this.window.start >= 1000) {
      this.live = (this.window.frames * 1000) / (at - this.window.start);
      this.window = { start: at, frames: 0 };
    }

    if (!this.bucket5) this.bucket5 = { t: at, frames: 0, sumMs: 0 };
    this.bucket5.frames++;
    this.bucket5.sumMs += ms;
    if (at - this.bucket5.t >= 5000) {
      this.series.push({ t: this.bucket5.t, fps: Math.round((this.bucket5.frames * 1000) / (this.bucket5.sumMs || 1)) });
      if (this.series.length > 720) this.series.shift(); // 1 час
      this.bucket5 = { t: at, frames: 0, sumMs: 0 };
    }
  }

  // Время кадра, ниже которого лежит доля p (например, 0.99 — худший 1% кадров).
  percentile(p) {
    if (!this.frames) return null;
    const need = Math.max(1, Math.ceil(this.frames * p));
    let acc = 0;
    for (let i = 0; i < BINS; i++) {
      acc += this.hist[i];
      if (acc >= need) return i === BINS - 1 ? Math.max(1000, this.maxMs) : (i + 0.5) * BIN_MS;
    }
    return this.maxMs;
  }

  snapshot() {
    if (!this.frames) return null;
    const avgMs = this.sumMs / this.frames;
    const p99 = this.percentile(0.99);
    const p999 = this.percentile(0.999);
    return {
      frames: this.frames,
      avg: Math.round((1000 / avgMs) * 10) / 10,
      low1: p99 ? Math.round((1000 / p99) * 10) / 10 : null,
      low01: p999 ? Math.round((1000 / p999) * 10) / 10 : null,
      min: Math.round((1000 / this.maxMs) * 10) / 10,
      live: this.live == null ? null : Math.round(this.live),
      series: this.series,
    };
  }
}

function findExe() {
  const candidates = [
    path.join(process.resourcesPath || '', 'presentmon', 'PresentMon.exe'),
    path.join(__dirname, '..', '..', '..', 'resources', 'presentmon', 'PresentMon.exe'),
  ];
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

// Запуск записи кадров. onFrame(ms, at), onError(text). Возвращает { stop(), running, error }.
function startCapture(pid, onFrame, onError) {
  const exe = findExe();
  if (!exe) {
    const error = 'PresentMon.exe не найден: FPS не измеряется. Файл кладётся в resources/presentmon при сборке (npm run presentmon).';
    onError?.(error);
    return { stop() {}, running: false, error };
  }
  const name = `DeskPilot-${pid}`;
  const args = [
    '--process_id', String(pid),
    '--output_stdout',
    '--no_console_stats',
    '--stop_existing_session',
    '--terminate_on_proc_exit',
    '--exclude_dropped',
    '--session_name', name,
  ];
  let stderr = '';
  let head = null;
  let buf = '';
  let stopped = false;
  const p = spawn(exe, args, { windowsHide: true });
  const meterError = (text) => {
    if (stopped) return;
    stopped = true;
    onError?.(text);
  };
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (!line) continue;
      if (!head) {
        if (/application|msbetweenpresents|processid/i.test(line)) head = headerIndex(line);
        continue;
      }
      const row = parseRow(line, head);
      if (row) onFrame?.(row.ms, Date.now());
    }
  });
  p.stderr.setEncoding('utf8');
  p.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  p.on('error', (e) => meterError(`PresentMon не запустился: ${e.message}`));
  p.on('close', (code) => {
    if (!stopped && code && /access|denied|trace|error/i.test(stderr)) {
      meterError(`PresentMon: ${stderr.trim().split(/\r?\n/).slice(-2).join(' ')}`.slice(0, 400));
    }
  });
  return {
    running: true,
    error: '',
    stop() {
      stopped = true;
      try { p.kill(); } catch { /* уже завершился */ }
    },
  };
}

module.exports = { FpsMeter, splitCsv, headerIndex, parseRow, findExe, startCapture };
