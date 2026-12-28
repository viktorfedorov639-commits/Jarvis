// Freefall (github.com/walidboulanouar/freefall, MIT): открытый агент для Windows.
// Jarvis передаёт ему задачу внутри одной запущенной программы; Freefall сам смотрит на экран,
// нажимает кнопки и печатает через UI Automation, не двигая мышь. Ключ DeepSeek передаётся
// дочернему процессу через окружение и никогда не пишется в файлы и логи.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO = 'walidboulanouar/freefall';
const BRAIN_PORT = 8795; // отдельный от ручного запуска Freefall (8765), чтобы не конфликтовать
const MODES = new Set(['background', 'guide', 'dry-run']);
const MAX_TEXT = 3000;

let getKey = () => '';
let forcedExe = null;
let dataDir = '';
let busy = false;

function init(opts = {}) {
  if (typeof opts.getKey === 'function') getKey = opts.getKey;
  if (opts.exePath !== undefined) forcedExe = opts.exePath;
  if (opts.dir) {
    dataDir = opts.dir;
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* не критично */ }
  }
}

function candidates() {
  if (forcedExe) return [forcedExe];
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Freefall', 'bin', 'freefall-windows.exe') : '';
  return [
    process.env.FREEFALL_WINDOWS_EXE,
    path.join(pf, 'Freefall', 'bin', 'freefall-windows.exe'),
    path.join(pf86, 'Freefall', 'bin', 'freefall-windows.exe'),
    local,
  ].filter(Boolean);
}

function exe() {
  return candidates().find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

function status() {
  const f = exe();
  return { installed: !!f, version: '', busy, exe: f };
}

// stdout/stderr Freefall → короткий понятный результат для Jarvis.
function parseOutput({ code = 0, stdout = '', stderr = '', killed = false, error = '' } = {}) {
  if (killed) return { ok: false, text: 'Freefall не завершил задачу вовремя.' };
  const noise = /^(?:session s_|brain verified:|hosted services |consent:|Freefall is sharing |Starting the bundled brain|brain: note:)/i;
  const okLines = [];
  const other = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || noise.test(line)) continue;
    const m = line.match(/^c_\d+\s+ok=(true|false)\b(.*)$/i);
    if (m) {
      if (m[1].toLowerCase() === 'true') okLines.push(line);
      else other.push(line);
    } else other.push(line);
  }
  const failed = other.filter((l) => /^c_\d+\s+ok=false/i.test(l));
  const extra = other.filter((l) => !/^c_\d+\s+ok=false/i.test(l));
  const errLines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !noise.test(l));
  if (code === 0) {
    const parts = [`Freefall выполнил задачу${okLines.length ? ` (команд: ${okLines.length})` : ''}.`];
    if (failed.length) parts.push('Не все команды удались:\n' + failed.join('\n'));
    if (extra.length) parts.push(extra.join('\n').slice(0, 1500));
    return { ok: failed.length === 0, text: parts.join('\n').slice(0, 4000) };
  }
  const tail = [...errLines, ...extra, ...failed].join('\n').trim() || error || 'нет подробностей';
  return { ok: false, text: `Freefall: ошибка (код ${code}). ${tail}`.slice(0, 4000) };
}

function runTask(a = {}) {
  const text = String(a.text || '').trim().slice(0, MAX_TEXT);
  if (!text) return Promise.resolve({ ok: false, report: true, text: 'Freefall: не указан текст задачи (text).' });
  const mode = MODES.has(a.mode) ? a.mode : 'background';
  const app = String(a.app || '').trim().replace(/\.exe$/i, '');
  if (mode === 'background' && !app) {
    return Promise.resolve({ ok: false, report: true, text: 'Freefall: для режима background укажи app — имя процесса запущенной программы (например notepad).' });
  }
  if (app && !/^[A-Za-z0-9_.\- ]{1,80}$/.test(app)) {
    return Promise.resolve({ ok: false, report: true, text: 'Freefall: недопустимое имя программы app.' });
  }
  const file = exe();
  if (!file) {
    return Promise.resolve({ ok: false, report: true, text: 'Freefall не установлен: Jarvis → «Агент Freefall» → «Скачать» или github.com/walidboulanouar/freefall/releases.' });
  }
  if (busy) return Promise.resolve({ ok: false, report: true, text: 'Freefall уже выполняет другую задачу — дождись её завершения.' });
  const key = String(getKey() || '').trim();
  if (!key) {
    return Promise.resolve({ ok: false, report: true, text: 'Freefall: нужен ключ DeepSeek в Jarvis → «Нейросеть» (модель deepseek-flash умеет смотреть на экран).' });
  }
  const seconds = Math.max(10, Math.min(180, Number(a.seconds) || 60));
  const args = ['--text', text, '--mode', mode];
  if (app) args.push('--private', app);
  args.push('--seconds', String(seconds), '--yes', '--brain', `ws://127.0.0.1:${BRAIN_PORT}/v1/session`);
  busy = true;
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      DEEPSEEK_API_KEY: key,
      FREEFALL_PROVIDER: 'deepseek:deepseek-flash',
      FREEFALL_DECIDER: 'local',
      FREEFALL_PORT: String(BRAIN_PORT),
    };
    // Чужие токены/режим Electron не должны влиять на запуск мозга Freefall.
    delete env.FREEFALL_OWNER_TOKEN;
    delete env.FREEFALL_OWNER_BRAIN;
    delete env.ELECTRON_RUN_AS_NODE;
    execFile(file, args, { windowsHide: true, timeout: (seconds + 30) * 1000, maxBuffer: 16 * 1024 * 1024, env }, (err, out, errOut) => {
      busy = false;
      const code = err && typeof err.code === 'number' ? err.code : (err ? 1 : 0);
      resolve({ report: true, ...parseOutput({ code, stdout: out, stderr: errOut, killed: !!(err && err.killed), error: err ? err.message : '' }) });
    });
  });
}

function fetchToFile(url, dest) {
  return fetch(url, { redirect: 'follow', headers: { 'user-agent': 'DeskPilot' } }).then(async (res) => {
    if (!res.ok) throw new Error('Не удалось скачать: HTTP ' + res.status);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  });
}

// Скачивает официальный MSI, сверяет SHA-256 с SHA256SUMS релиза и запускает установку (UAC).
async function install({ download } = {}) {
  if (busy) throw new Error('Установка уже идёт');
  busy = true;
  const dir = dataDir || path.join(os.tmpdir(), 'deskpilot-freefall');
  const dl = path.join(dir, 'dl');
  fs.mkdirSync(dl, { recursive: true });
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error('GitHub не ответил: HTTP ' + res.status);
    const rel = await res.json();
    const asset = (rel.assets || []).find((a) => /^Freefall-windows-x64\.msi$/i.test(a.name));
    const sums = (rel.assets || []).find((a) => a.name === 'SHA256SUMS');
    if (!asset) throw new Error('В релизе ' + rel.tag_name + ' нет установщика для Windows x64');
    const archive = path.join(dl, asset.name);
    fs.rmSync(archive, { force: true });
    if (typeof download === 'function') await download(asset.browser_download_url, archive, 'Freefall ' + rel.tag_name);
    else await fetchToFile(asset.browser_download_url, archive);
    const text = sums ? await (await fetch(sums.browser_download_url, { headers: { 'user-agent': 'DeskPilot' } })).text() : '';
    const want = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((p) => p[1] && p[1].replace(/^\*/, '') === asset.name)?.[0];
    const got = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (!want || want.toLowerCase() !== got) {
      fs.rmSync(archive, { force: true });
      throw new Error(want ? 'Контрольная сумма установщика не совпала — файл повреждён' : 'В релизе нет контрольной суммы для установщика — установка отменена');
    }
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const script = `$p = Start-Process msiexec.exe -ArgumentList @('/i',${q('"' + archive.replace(/"/g, '') + '"')},'/qn','/norestart') -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
    await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, timeout: 5 * 60000 }, (err, out, errOut) => {
          if (err) reject(new Error('Установка Freefall не выполнена или отменена в окне UAC: ' + (String(errOut || err.message).trim().slice(0, 200))));
          else resolve();
        });
    });
    fs.rmSync(archive, { force: true });
    return status();
  } finally {
    busy = false;
  }
}

module.exports = { init, status, exe, install, runTask, parseOutput, MODES, REPO };
