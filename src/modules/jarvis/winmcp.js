// Windows-MCP (github.com/CursorTouch/Windows-MCP, MIT): MCP-сервер с UI Automation.
// Работает без снимков экрана: Snapshot по умолчанию отдаёт дерево элементов (use_vision=false),
// а инструмент Screenshot отключён. Сервер запускается лениво при первом вызове и останавливается
// по простою; опасные инструменты (PowerShell, FileSystem, Registry, Process) отключены —
// для них у Jarvis есть свои проверенные действия.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const TOOLS = new Set([
  'Snapshot', 'Click', 'Type', 'Scroll', 'Move', 'Shortcut', 'Wait', 'WaitFor', 'App',
  'Clipboard', 'DisplayInventory', 'MultiSelect', 'MultiEdit', 'Scrape', 'Notification',
]);
const EXCLUDED = 'PowerShell,FileSystem,Registry,Process,Screenshot';
const MAX_OUT = 16000;
const IDLE_MS = 3 * 60 * 1000;
const PROTOCOL = '2025-06-18';

let forcedServer = null; // null — искать установленный; false — «не установлен» (для тестов)
let proc = null;
let ready = null;
let buffer = '';
let nextId = 1;
let pending = new Map();
let stderrTail = [];
let idleTimer = null;
let active = 0;

function init(opts = {}) {
  if (opts.server !== undefined) {
    forcedServer = opts.server;
    stop();
  }
}

function resolveServer() {
  if (forcedServer !== null) return forcedServer;
  const home = os.homedir();
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const args = ['serve', '--transport', 'stdio', '--exclude-tools', EXCLUDED];
  const pyCandidates = [
    process.env.WINDOWS_MCP_PY,
    path.join(appdata, 'uv', 'tools', 'windows-mcp', 'Scripts', 'python.exe'),
  ].filter(Boolean);
  const py = pyCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (py) return { file: py, args: ['-I', '-B', '-m', 'windows_mcp', ...args], label: py };
  const shimCandidates = [
    process.env.WINDOWS_MCP_EXE,
    path.join(home, '.local', 'bin', 'windows-mcp.exe'),
  ].filter(Boolean);
  const shim = shimCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (shim) return { file: shim, args, label: shim };
  return null;
}

function status() {
  const srv = resolveServer();
  return { installed: !!srv, running: !!proc, busy: active > 0, exe: srv ? srv.label : '' };
}

function writeMsg(msg) {
  if (!proc || !proc.stdin || proc.stdin.destroyed) return false;
  try { proc.stdin.write(JSON.stringify(msg) + '\n'); return true; } catch { return false; }
}

function rejectPending(err) {
  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function onStdout(chunk) {
  buffer += chunk.toString();
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    // Сервер может присылать свои запросы — отвечаем «метод не поддерживается», чтобы он не ждал.
    if (msg.method && msg.id !== undefined) {
      writeMsg({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Not supported' } });
      continue;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
    }
  }
}

function start() {
  if (proc && ready) return ready;
  const srv = resolveServer();
  if (!srv) return Promise.reject(new Error('Windows-MCP не установлен: выполните «uv tool install --python 3.14 windows-mcp» или Jarvis → «Агент Windows-MCP» → «Установить».'));
  const child = spawn(srv.file, srv.args, {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ANONYMIZED_TELEMETRY: 'false',
      WINDOWS_MCP_DISABLE_FLASH: '1',
    },
  });
  proc = child;
  buffer = '';
  stderrTail = [];
  const fail = (e) => {
    if (proc === child) { proc = null; ready = null; }
    rejectPending(e);
  };
  child.stdout.on('data', onStdout);
  child.stderr.on('data', (d) => {
    const text = String(d);
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (l) stderrTail.push(l);
    }
    if (stderrTail.length > 60) stderrTail = stderrTail.slice(-60);
  });
  child.on('error', (e) => fail(new Error('Windows-MCP не запустился: ' + e.message)));
  child.on('exit', (code, signal) => {
    if (proc !== child) return;
    proc = null;
    ready = null;
    const tail = stderrTail.slice(-6).join(' | ');
    rejectPending(new Error(`Windows-MCP остановился (код ${code ?? signal})${tail ? ': ' + tail : ''}`));
  });
  ready = (async () => {
    await requestRaw('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'DeskPilot', version: '1.0.0' },
    }, 30000);
    writeMsg({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return true;
  })().catch((e) => {
    try { child.kill(); } catch { /* уже завершён */ }
    if (proc === child) { proc = null; ready = null; }
    throw e;
  });
  // Не оставляем необработанный отказ, если start() вызвали без await.
  ready.catch(() => {});
  return ready;
}

function requestRaw(method, params, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Windows-MCP не ответил на ${method} за ${Math.round(timeout / 1000)} с`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    if (!writeMsg({ jsonrpc: '2.0', id, method, params })) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error('Windows-MCP: канал stdin закрыт'));
    }
  });
}

function stop() {
  clearTimeout(idleTimer);
  idleTimer = null;
  const child = proc;
  proc = null;
  ready = null;
  buffer = '';
  if (child) {
    try { child.stdin.end(); } catch { /* уже закрыт */ }
    try { child.kill(); } catch { /* уже завершён */ }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* уже завершён */ } }, 1500);
    timer.unref?.();
  }
  rejectPending(new Error('Windows-MCP остановлен'));
}

function touchIdle() {
  clearTimeout(idleTimer);
  if (!proc) return;
  idleTimer = setTimeout(() => { if (active === 0) stop(); }, IDLE_MS);
  idleTimer.unref?.();
}

// Оставляем только разрешённые аргументы; Snapshot всегда без скриншота.
function sanitizeArgs(tool, args = {}) {
  const src = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined) out[k] = v;
  if (tool === 'Snapshot') {
    // use_vision=true или save_path заставили бы делать снимок экрана — запрещаем.
    delete out.save_path;
    delete out.width_reference_line;
    delete out.height_reference_line;
    out.use_vision = false;
    out.use_ui_tree = out.use_ui_tree !== false;
  }
  if (tool === 'Wait') {
    const n = Math.max(0, Math.min(30, Number(out.duration) || 0));
    out.duration = Number.isInteger(n) ? n : Math.round(n * 10) / 10;
  }
  if (tool === 'Type' && typeof out.text === 'string') out.text = out.text.slice(0, 6000);
  return out;
}

// FastMCP иногда упаковывает текст в JSON-массив строк, иногда отдаёт строкой.
function extractText(result) {
  const parts = [];
  for (const c of result?.content || []) {
    if (c && c.type === 'text' && typeof c.text === 'string') parts.push(c.text);
  }
  let s = parts.join('\n');
  try {
    const j = JSON.parse(s);
    if (Array.isArray(j) && j.every((x) => typeof x === 'string')) s = j.join('\n');
    else if (typeof j === 'string') s = j;
  } catch { /* обычный текст */ }
  s = s.trim();
  return s.length > MAX_OUT ? s.slice(0, MAX_OUT) + '\n… (обрезано; используй region/display/use_dom, чтобы сузить область)' : s;
}

function timeoutFor(tool, args) {
  if (tool === 'Snapshot' || tool === 'Scrape') return 60000;
  if (tool === 'WaitFor') return Math.max(15000, (Number(args?.timeout) || 10) * 1000 + 10000);
  if (tool === 'App') return 45000;
  return 30000;
}

async function callTool(name, args = {}) {
  const tool = String(name || '').trim();
  if (!TOOLS.has(tool)) {
    return { ok: false, text: `Windows-MCP: инструмент «${tool}» отключён. Доступны: ${[...TOOLS].join(', ')}.` };
  }
  const clean = sanitizeArgs(tool, args);
  active++;
  try {
    await start();
    touchIdle();
    const msg = await requestRaw('tools/call', { name: tool, arguments: clean }, timeoutFor(tool, clean));
    if (msg.error) return { ok: false, text: 'Windows-MCP: ' + (msg.error.message || JSON.stringify(msg.error)) };
    const r = msg.result || {};
    const text = extractText(r);
    if (r.isError) return { ok: false, text: text || 'Windows-MCP: ошибка инструмента' };
    return { ok: true, text: text || 'Готово (Windows-MCP не вернул текст)' };
  } catch (e) {
    if (!proc) ready = null;
    return { ok: false, text: e.message || String(e) };
  } finally {
    active--;
    touchIdle();
  }
}

function uvExe() {
  const home = os.homedir();
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const cands = [
    process.env.UV_EXE,
    path.join(home, '.local', 'bin', 'uv.exe'),
    path.join(appdata, 'Python', 'Python311', 'Scripts', 'uv.exe'),
    path.join(appdata, 'Python', 'Python312', 'Scripts', 'uv.exe'),
    path.join(appdata, 'Python', 'Python313', 'Scripts', 'uv.exe'),
  ].filter(Boolean);
  return cands.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

function install() {
  const uv = uvExe();
  if (!uv) return Promise.reject(new Error('Не найден uv. Установите uv (pip install uv) и повторите.'));
  return new Promise((resolve, reject) => {
    execFile(uv, ['tool', 'install', '--python', '3.14', 'windows-mcp'], {
      windowsHide: true,
      timeout: 300000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, UV_PYTHON_PREFERENCE: 'only-managed' },
    }, (err, out, errOut) => {
      if (err) return reject(new Error('Установка Windows-MCP не удалась: ' + String(errOut || out || err.message).trim().slice(0, 500)));
      stop();
      resolve(status());
    });
  });
}

module.exports = { init, status, start, stop, callTool, install, sanitizeArgs, extractText, resolveServer, TOOLS, EXCLUDED };
