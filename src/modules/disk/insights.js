// Логика «умного» диска без Electron: забытые большие файлы, поиск дубликатов, прогноз заполнения.
const fs = require('fs');
const crypto = require('crypto');

const DAY = 86400000;

// ---------- Забытые большие файлы ----------

// Папки программ и игр: файлы оттуда удаляют через «Установку и удаление программ», а не по одному.
const APP_DIR_RE = /\\(program files( \(x86\))?|programdata|steamapps|epic games|windowsapps|appdata\\local\\programs)\\/i;

// «Последнее использование» — позднее из изменения и открытия (Windows часто не обновляет дату открытия,
// поэтому дата может быть старше реальной — в интерфейсе об этом сказано).
function forgotten(big, { days = 180, now = Date.now(), limit = 200 } = {}) {
  const border = now - days * DAY;
  return big
    .map((f) => ({ ...f, used: Math.max(f.mtime || 0, f.atime || 0) }))
    .filter((f) => f.used && f.used < border)
    .map((f) => ({ ...f, idleDays: Math.floor((now - f.used) / DAY), app: APP_DIR_RE.test(f.path) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, limit);
}

// ---------- Дубликаты ----------

function sizeGroups(cands) {
  const by = new Map();
  for (const [p, size] of cands) {
    const g = by.get(size);
    if (g) g.push(p);
    else by.set(size, [p]);
  }
  const out = [];
  for (const [size, paths] of by) if (paths.length > 1) out.push({ size, paths });
  return out;
}

const CHUNK = 1024 * 1024;
const EDGE = 64 * 1024;

function hashRange(fd, h, start, length, buf) {
  let pos = start;
  const end = start + length;
  while (pos < end) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos);
    if (n <= 0) break;
    h.update(buf.subarray(0, n));
    pos += n;
  }
}

// Быстрый отпечаток: начало и конец файла.
function edgeHash(p, size, buf) {
  const fd = fs.openSync(p, 'r');
  try {
    const h = crypto.createHash('sha1');
    if (size <= EDGE * 2) hashRange(fd, h, 0, size, buf);
    else { hashRange(fd, h, 0, EDGE, buf); hashRange(fd, h, size - EDGE, EDGE, buf); }
    return h.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function fullHash(p, size, buf, onBytes) {
  const fd = fs.openSync(p, 'r');
  try {
    const h = crypto.createHash('sha1');
    let pos = 0;
    while (pos < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
      if (onBytes) onBytes(n);
    }
    return h.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function regroup(items, keyFn) {
  const by = new Map();
  for (const it of items) {
    let k;
    try { k = keyFn(it); } catch { continue; } // файл занят или удалён — пропускаем
    const g = by.get(k);
    if (g) g.push(it);
    else by.set(k, [it]);
  }
  return [...by.values()].filter((g) => g.length > 1);
}

// Настоящие дубликаты: одинаковый размер → одинаковые края → одинаковое содержимое целиком.
// Жёсткие ссылки на один и тот же файл (одинаковый идентификатор NTFS) дубликатами не считаются.
function findDuplicates(cands, { onProgress, limit = 500 } = {}) {
  const buf = Buffer.allocUnsafe(CHUNK);
  const groups = sizeGroups(cands);
  let bytesTotal = 0;
  let bytesDone = 0;
  let checked = 0;
  const stage1 = [];
  for (const g of groups) {
    const items = [];
    const seen = new Set();
    for (const p of g.paths) {
      try {
        const st = fs.statSync(p, { bigint: true });
        const id = `${st.dev}:${st.ino}`;
        if (st.ino && seen.has(id)) continue;
        seen.add(id);
        items.push({ path: p, size: g.size, mtime: Number(st.mtimeMs) });
      } catch { /* нет доступа */ }
    }
    if (items.length > 1) stage1.push(items);
  }
  const stage2 = [];
  for (const items of stage1) {
    for (const g of regroup(items, (it) => edgeHash(it.path, it.size, buf))) {
      stage2.push(g);
      bytesTotal += g.length * g[0].size;
    }
    checked += items.length;
    if (onProgress) onProgress({ stage: 'quick', checked, bytesDone, bytesTotal });
  }
  const out = [];
  let last = 0;
  for (const items of stage2) {
    for (const g of regroup(items, (it) => fullHash(it.path, it.size, buf, (n) => {
      bytesDone += n;
      const now = Date.now();
      if (onProgress && now - last > 300) { last = now; onProgress({ stage: 'full', checked, bytesDone, bytesTotal }); }
    }))) {
      g.sort((a, b) => a.mtime - b.mtime); // первым — самый старый (обычно оригинал)
      out.push({ size: g[0].size, wasted: g[0].size * (g.length - 1), files: g });
    }
  }
  out.sort((a, b) => b.wasted - a.wasted);
  return { groups: out.slice(0, limit), total: out.length, wasted: out.reduce((a, g) => a + g.wasted, 0) };
}

// ---------- Прогноз заполнения ----------

const KEEP_DAYS = 180;

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// history: { 'C:\\': [{ d: '2026-11-15', ts, free, size }] } — одна точка в день (последняя за день).
function record(history, root, { ts = Date.now(), free, size }) {
  const list = history[root] || (history[root] = []);
  const d = dayKey(ts);
  const lastPt = list[list.length - 1];
  if (lastPt && lastPt.d === d) Object.assign(lastPt, { ts, free, size });
  else list.push({ d, ts, free, size });
  const border = ts - KEEP_DAYS * DAY;
  while (list.length && list[0].ts < border) list.shift();
  return history;
}

// Линейный тренд свободного места за последние `window` дней.
function forecast(points, { now = Date.now(), window = 30 } = {}) {
  const pts = (points || []).filter((p) => p.ts >= now - window * DAY);
  const last = pts[pts.length - 1] || (points || [])[points.length - 1];
  const base = { points: pts.length, free: last ? last.free : null, size: last ? last.size : null };
  if (pts.length < 4 || pts[pts.length - 1].ts - pts[0].ts < 3 * DAY) return { ...base, status: 'collecting' };
  const xs = pts.map((p) => (p.ts - pts[0].ts) / DAY);
  const ys = pts.map((p) => p.free);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  const perDay = den ? num / den : 0; // байт в день (минус — место тратится)
  const out = { ...base, perDay: Math.round(perDay) };
  // Меньше 50 МБ в день — шум (обновления, кэши), считаем, что место стабильно.
  if (perDay > -50 * 1024 * 1024) return { ...out, status: perDay > 50 * 1024 * 1024 ? 'growing' : 'stable' };
  const days = Math.floor(last.free / -perDay);
  return { ...out, status: 'shrinking', days, date: dayKey(now + days * DAY) };
}

module.exports = { forgotten, sizeGroups, findDuplicates, record, forecast, edgeHash, APP_DIR_RE };
