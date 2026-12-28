// agent-desktop (github.com/vercel-labs/agent-desktop, Apache-2.0): управление программами Windows
// через UI Automation — дерево элементов вместо снимков экрана. Jarvis видит кнопки и поля по именам,
// жмёт их по ссылкам (ref) без движения мыши. Снимки экрана остаются запасным путём (игры, лаунчеры).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO = 'vercel-labs/agent-desktop';
const ASSET_RE = /^agent-desktop-v[\d.]+-x86_64-pc-windows-msvc\.tar\.gz$/;
const MAX_TREE_CHARS = 14000; // дерево для нейросети: хватает на окно средней программы
// Действия, которым на Windows нужен «физический» ввод (берут фокус, двигают курсор).
const HEADED = new Set(['type', 'double-click', 'triple-click', 'right-click', 'focus', 'hover']);
const REF_ACTS = new Set(['click', 'double-click', 'right-click', 'type', 'set-value', 'clear', 'focus', 'select',
  'toggle', 'check', 'uncheck', 'expand', 'collapse', 'scroll', 'scroll-to']);

let dir = '';
let busy = false;

function init(d) {
  dir = d;
  fs.mkdirSync(dir, { recursive: true });
}

const infoFile = () => path.join(dir, 'installed.json');
function info() {
  try { return JSON.parse(fs.readFileSync(infoFile(), 'utf8')); } catch { return null; }
}
function exe() {
  const i = info();
  return i && i.exe && fs.existsSync(i.exe) ? i.exe : '';
}
function status() {
  const i = info();
  return { installed: !!exe(), version: i?.version || '', busy };
}

function findExe(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) { const r = findExe(f); if (r) return r; }
    else if (e.name.toLowerCase() === 'agent-desktop.exe') return f;
  }
  return '';
}

// Скачивает последний релиз с GitHub и сверяет SHA-256 с checksums.txt того же релиза.
async function install({ download, unzip }) {
  if (busy) throw new Error('Загрузка уже идёт');
  busy = true;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error('GitHub не ответил: HTTP ' + res.status);
    const rel = await res.json();
    const asset = (rel.assets || []).find((a) => ASSET_RE.test(a.name));
    const sums = (rel.assets || []).find((a) => a.name === 'checksums.txt');
    if (!asset) throw new Error('В релизе ' + rel.tag_name + ' нет сборки для Windows x64');
    const dl = path.join(dir, 'dl');
    const archive = path.join(dl, asset.name);
    fs.rmSync(archive, { force: true });
    await download(asset.browser_download_url, archive, 'agent-desktop ' + rel.tag_name);
    // Без сверки не ставим: этот файл потом управляет окнами от имени пользователя.
    const text = sums ? await (await fetch(sums.browser_download_url, { headers: { 'user-agent': 'DeskPilot' } })).text() : '';
    const want = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((p) => p[1] && p[1].replace(/^\*/, '') === asset.name)?.[0];
    const got = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (!want || want.toLowerCase() !== got) {
      fs.rmSync(archive, { force: true });
      throw new Error(want ? 'Контрольная сумма архива не совпала — файл повреждён, попробуйте ещё раз' : 'В релизе нет контрольной суммы для архива — установка отменена');
    }
    const target = path.join(dir, rel.tag_name);
    fs.rmSync(target, { recursive: true, force: true });
    await unzip(archive, target);
    fs.rmSync(archive, { force: true });
    const file = findExe(target);
    if (!file) throw new Error('В архиве нет agent-desktop.exe');
    fs.writeFileSync(infoFile(), JSON.stringify({ version: rel.tag_name, exe: file }));
    return status();
  } finally {
    busy = false;
  }
}

// Запуск одной команды. Ответ — JSON-конверт { ok, data | error }, даже при ненулевом коде выхода.
function run(args, { timeout = 30000 } = {}) {
  const file = exe();
  if (!file) return Promise.resolve({ ok: false, error: { code: 'NOT_INSTALLED', message: 'agent-desktop не установлен: Jarvis → «Агент без снимков» → «Скачать»' } });
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) => {
      const text = String(out || '').trim();
      try { return resolve(JSON.parse(text.slice(text.indexOf('{')))); } catch { /* ниже */ }
      resolve({ ok: false, error: { code: err?.killed ? 'TIMEOUT' : 'EXEC', message: (String(errOut || '').trim() || err?.message || text || 'нет ответа').slice(0, 500) } });
    });
  });
}

// Дерево → компактный текст: отступ, роль, «имя», значение, состояния, ref.
function formatTree(node, depth = 0, out = []) {
  if (!node) return out;
  const bits = ['  '.repeat(depth) + (node.role || '?')];
  if (node.name) bits.push(JSON.stringify(String(node.name).slice(0, 80)));
  if (node.value != null && node.value !== '' && node.value !== node.name) bits.push('=' + JSON.stringify(String(node.value).slice(0, 80)));
  if (Array.isArray(node.states) && node.states.length) bits.push('[' + node.states.join(',') + ']');
  if (node.children_count && !node.children?.length) bits.push(`(+${node.children_count} внутри)`);
  if (node.ref_id) bits.push(node.ref_id);
  out.push(bits.join(' '));
  for (const c of node.children || []) formatTree(c, depth + 1, out);
  return out;
}

function clip(s) {
  return s.length > MAX_TREE_CHARS ? s.slice(0, MAX_TREE_CHARS) + '\n… (дерево обрезано — сузьте: skeleton или root)' : s;
}

function errText(e) {
  const er = e.error || {};
  const retry = er.disposition?.retry === 'safe' ? ' Повтор безопасен.' : er.disposition ? ' Действие могло сработать — сначала проверьте снимком.' : '';
  const cands = er.details?.candidates || er.details?.windows;
  return `Ошибка ${er.code || ''}: ${er.message || 'неизвестно'}${er.suggestion ? ' — ' + er.suggestion : ''}${retry}` +
    (Array.isArray(cands) ? '\nКандидаты: ' + JSON.stringify(cands).slice(0, 1500) : '');
}

// ---- команды для Jarvis ----

async function windows() {
  const r = await run(['list-windows']);
  if (!r.ok) return { ok: false, text: errText(r) };
  const list = Array.isArray(r.data) ? r.data : r.data?.windows || [];
  return { ok: true, text: list.length ? list.map((w) => `${w.id} | ${w.app || w.app_name || '?'} | «${w.title || ''}»${w.minimized ? ' (свёрнуто)' : ''}`).join('\n') : 'Окон нет' };
}

async function snapshot(a = {}) {
  const args = ['snapshot', '-i', '--compact'];
  if (a.root) args.push('--root', String(a.root));
  else {
    if (a.window_id) args.push('--window-id', String(a.window_id));
    else if (a.app) args.push('--app', String(a.app));
    else if (a.surface) args.push('--surface', String(a.surface));
    if (a.skeleton) args.push('--skeleton');
  }
  args.push('--timeout-ms', String(Math.min(25000, Number(a.timeout_ms) || 6000)));
  const r = await run(args, { timeout: 40000 });
  if (!r.ok) return { ok: false, text: errText(r) };
  const d = r.data || {};
  const head = `Окно: ${d.app || ''}${d.window ? ` «${d.window.title || ''}» (${d.window.id})` : ''}; элементов с ref: ${d.ref_count ?? '?'}` +
    (d.complete === false ? '; дерево неполное — повторите с бо́льшим timeout_ms или сузьте через root' : '');
  return { ok: true, text: head + '\n' + clip(formatTree(d.tree).join('\n')) };
}

async function find(a = {}) {
  const args = ['find'];
  if (a.root) args.push('--root', String(a.root));
  else if (a.window_id) args.push('--window-id', String(a.window_id));
  else if (a.app) args.push('--app', String(a.app));
  if (a.role) args.push('--role', String(a.role));
  if (a.name) args.push('--name', String(a.name));
  if (a.text) args.push('--text', String(a.text));
  if (a.exact) args.push('--exact');
  args.push('--limit', String(Math.min(30, Number(a.limit) || 10)));
  const r = await run(args);
  if (!r.ok) return { ok: false, text: errText(r) };
  const m = r.data?.matches || [];
  return { ok: true, text: m.length ? m.map((x) => `${x.ref_id || '(без ref)'} ${x.role || ''} ${x.name ? JSON.stringify(x.name) : ''}${x.value ? ' =' + JSON.stringify(String(x.value).slice(0, 60)) : ''}${x.states?.length ? ' [' + x.states.join(',') + ']' : ''}`).join('\n') : 'Ничего не найдено' + (r.data?.roles_present ? '. Роли в дереве: ' + r.data.roles_present.join(', ') : '') };
}

async function act(a = {}) {
  const act = String(a.act || 'click');
  if (!REF_ACTS.has(act)) return { ok: false, text: 'Неизвестное действие ui_do: ' + act };
  if (!/^@s[\w-]+:e\d+$/.test(String(a.ref || ''))) return { ok: false, text: 'Нужен полный ref из снимка вида @s8f3k2p9:e12' };
  const args = HEADED.has(act) ? ['--headed', act, a.ref] : [act, a.ref];
  if (['type', 'set-value', 'select'].includes(act)) args.push(String(a.text ?? a.value ?? ''));
  if (act === 'scroll') args.push('--direction', a.direction === 'up' ? 'up' : 'down', '--amount', String(Math.max(1, Math.min(20, Number(a.amount) || 3))));
  const r = await run(args);
  if (!r.ok) return { ok: false, text: errText(r) };
  const disp = r.data?.disposition?.delivery || '';
  const surf = r.data?.surfaces?.length ? '\nОткрылось: ' + JSON.stringify(r.data.surfaces).slice(0, 500) : '';
  return { ok: true, text: `${act} ${a.ref} — выполнено${disp ? ' (' + disp + ')' : ''}${surf}` };
}

async function press(a = {}) {
  const args = ['press', String(a.keys || '')];
  if (a.app) args.push('--app', String(a.app));
  const r = await run(args);
  return r.ok ? { ok: true, text: 'Нажато: ' + a.keys } : { ok: false, text: errText(r) };
}

async function launch(a = {}) {
  const r = await run(['launch', String(a.path || a.app || '')], { timeout: 45000 });
  return r.ok ? { ok: true, text: 'Запущено: ' + (a.path || a.app) + (r.data?.window ? ` — окно ${r.data.window.id}` : '') } : { ok: false, text: errText(r) };
}

module.exports = { init, status, install, run, exe, formatTree, windows, snapshot, find, act, press, launch, REF_ACTS, HEADED };
