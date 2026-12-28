// Обновление программ через winget (встроен в Windows): список устаревших и обновление по одной или все сразу.
// Отката у winget нет: если обновление не удалось, программа остаётся прежней версии — это и показываем.
const { execFile } = require('child_process');
const { Notification } = require('electron');

let ctx = null;
let list = null; // [{ name, id, version, available, source }]
let checkedAt = 0;
let busy = null; // id обновляемой программы или 'check'
let results = {}; // id → { ok, text, ts }

const emit = () => ctx.emit('updates', 'state', overview());

function winget(args, timeout) {
  return new Promise((resolve) => {
    execFile('winget', [...args, '--accept-source-agreements', '--disable-interactivity'], { windowsHide: true, timeout, maxBuffer: 16 << 20 }, (err, out, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, out: String(out || ''), err: String(stderr || '') });
    });
  });
}

// Таблица winget: позиции столбцов — по заголовку над строкой из дефисов.
function parseTable(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.split('\r').pop());
  const dash = lines.findIndex((l) => /^-{10,}\s*$/.test(l));
  if (dash < 1) return [];
  const head = lines[dash - 1];
  const cols = [...head.matchAll(/\S+/g)].map((m) => m.index);
  if (cols.length < 4) return [];
  const out = [];
  for (const line of lines.slice(dash + 1)) {
    if (!line.trim() || /^\d+\s+\S/.test(line.trim()) && !/\s{2,}/.test(line.trim())) break;
    const cell = (i) => line.slice(cols[i], i + 1 < cols.length ? cols[i + 1] : undefined).trim();
    const row = { name: cell(0), id: cell(1), version: cell(2), available: cell(3), source: cols.length > 4 ? cell(4) : '' };
    if (!row.id || !/^[\w.+-]+$/.test(row.id)) continue;
    out.push(row);
  }
  return out;
}

async function check() {
  if (busy) throw new Error('Уже выполняется');
  busy = 'check';
  emit();
  try {
    const r = await winget(['upgrade', '--include-unknown'], 3 * 60000);
    if (!r.ok && !r.out) throw new Error(r.code === 'ENOENT' ? 'winget не найден: установите «Установщик приложений» из Microsoft Store' : (r.err || 'winget не ответил'));
    list = parseTable(r.out);
    checkedAt = Date.now();
    return overview();
  } finally {
    busy = null;
    emit();
  }
}

async function upgrade(id) {
  if (!/^[\w.+-]{2,120}$/.test(String(id))) throw new Error('Некорректный id программы');
  if (busy) throw new Error('Уже выполняется: ' + busy);
  busy = id;
  emit();
  try {
    const r = await winget(['upgrade', '--id', id, '-e', '--silent', '--accept-package-agreements'], 30 * 60000);
    const tail = (r.out + '\n' + r.err).split(/\r?\n/).map((l) => l.split('\r').pop().trim()).filter(Boolean).slice(-3).join(' · ');
    results[id] = { ok: r.ok, text: r.ok ? 'Обновлено' : `Не удалось (код ${r.code}): ${tail}`, ts: Date.now() };
    if (r.ok && list) list = list.filter((x) => x.id !== id);
    return results[id];
  } finally {
    busy = null;
    emit();
  }
}

async function upgradeAll() {
  if (!list) await check();
  let ok = 0;
  let fail = 0;
  for (const p of [...list]) {
    const r = await upgrade(p.id).catch((e) => ({ ok: false, text: e.message }));
    if (r.ok) ok++; else fail++;
  }
  if (Notification.isSupported()) new Notification({ title: '⬆ Обновление программ', body: `Обновлено: ${ok}${fail ? `, не удалось: ${fail}` : ''}`, silent: true }).show();
  return { ok, fail };
}

function overview() {
  return { list, checkedAt, busy, results };
}

module.exports = {
  id: 'updates',
  api: { overview, check, upgrade, upgradeAll },
  _test: { parseTable },
  async start(c) { ctx = c; },
  async stop() {},
};
