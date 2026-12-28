// «Моменты» War Thunder и страж диска.
// NVIDIA (Моменты / Highlights) пишет ролики во временную папку на C: — однажды они заняли 21 ГБ и
// диск кончился. Модуль сам переносит готовые ролики на выбранный диск, показывает их галереей
// (избранное, удаление, на телефон), а страж следит за местом на дисках и чистит безопасные кэши.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell, Notification } = require('electron');
const logic = require('./logic');
const tempclean = require('../disk/tempclean');

const MOVE_MS = 2 * 60000;
const GUARD_MS = 10 * 60000;
const LIST_MAX = 400;

let ctx = null;
let moveTimer = null;
let guardTimer = null;
let moving = false;
let lastMove = null; // { ts, count, bytes, errors }
let guard = { warned: false };
let favorites = new Set();

const cfg = () => ctx.settings.get().moments;
const patch = (p) => ctx.settings.update({ moments: p });
const local = () => process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const favFile = () => ctx.store.dataPath('moments', 'favorites.json');
const emit = () => ctx.emit('moments', 'state', null);

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
}

// Откуда забирать: стандартная временная папка NVIDIA + свои папки из настроек.
function sources() {
  return [...new Set([path.join(local(), 'Temp', 'Highlights'), ...(cfg().sources || [])])].filter((d) => fs.existsSync(d));
}

async function walk(root, onFile) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let list;
    try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try { await onFile(full, await fs.promises.stat(full)); } catch { /* файл исчез */ }
      }
    }
  }
}

// Файл ещё пишется (NVIDIA держит его открытым) — открыть на запись не даст.
function locked(file) {
  try {
    fs.closeSync(fs.openSync(file, 'r+'));
    return false;
  } catch {
    return true;
  }
}

async function moveOne(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fs.promises.rename(src, dest); // тот же диск — мгновенно
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const tmp = dest + '.part';
    await fs.promises.copyFile(src, tmp);
    const [a, b] = await Promise.all([fs.promises.stat(src), fs.promises.stat(tmp)]);
    if (a.size !== b.size) { await fs.promises.rm(tmp, { force: true }); throw new Error('копия не совпала по размеру'); }
    await fs.promises.rename(tmp, dest);
    await fs.promises.rm(src, { force: true });
  }
}

async function moveNow({ quiet = false } = {}) {
  const target = cfg().target;
  if (!target) throw new Error('Не выбрана папка для роликов');
  if (moving) return lastMove;
  moving = true;
  const res = { ts: Date.now(), count: 0, bytes: 0, errors: [] };
  try {
    fs.mkdirSync(target, { recursive: true });
    for (const root of sources()) {
      if (path.resolve(root).toLowerCase() === path.resolve(target).toLowerCase()) continue;
      await walk(root, async (file, st) => {
        if (!logic.ready(file, st) || locked(file)) return;
        try {
          await moveOne(file, logic.destFor(root, file, target, fs.existsSync));
          res.count++;
          res.bytes += st.size;
        } catch (e) {
          res.errors.push(`${path.basename(file)}: ${e.message}`);
        }
      });
    }
  } finally {
    moving = false;
  }
  lastMove = res;
  if (res.count && !quiet) notify('🎬 Моменты перенесены', `${res.count} шт., ${(res.bytes / 1024 ** 3).toFixed(1)} ГБ → ${target}`);
  emit();
  return res;
}

async function clips() {
  const target = cfg().target;
  const out = [];
  if (!target || !fs.existsSync(target)) return out;
  await walk(target, (file, st) => {
    if (!logic.MEDIA.test(file) || file.endsWith('.part')) return;
    const rel = path.relative(target, file);
    out.push({ rel, name: path.basename(file), game: rel.includes(path.sep) ? rel.split(path.sep)[0] : '', size: st.size, mtime: st.mtimeMs, fav: favorites.has(rel), video: !/\.(png|jpe?g)$/i.test(file) });
  });
  return out.sort((a, b) => b.mtime - a.mtime);
}

const abs = (rel) => {
  const target = cfg().target;
  if (!target) throw new Error('Не выбрана папка для роликов');
  const p = path.resolve(target, String(rel || ''));
  if (!p.toLowerCase().startsWith(path.resolve(target).toLowerCase() + path.sep)) throw new Error('Файл вне папки роликов');
  return p;
};

// ---- страж диска ----

function drives() {
  const out = [];
  for (const l of 'CDEFGHIJ') {
    try {
      const s = fs.statfsSync(`${l}:\\`);
      out.push({ letter: l, free: s.bavail * s.bsize, total: s.blocks * s.bsize });
    } catch { /* нет такого диска */ }
  }
  return out;
}

function guardCheck() {
  const c = cfg();
  if (!c.guard) return;
  const sys = drives().find((d) => d.letter === 'C');
  if (!sys) return;
  const r = logic.guardStep(guard, sys.free, c.minFreeGB);
  guard = { warned: r.warned };
  if (r.alert) {
    notify('⚠ Мало места на диске C:', `Свободно ${(sys.free / 1024 ** 3).toFixed(1)} ГБ. Откройте DeskPilot → «Моменты»: перенос роликов и очистка кэшей.`);
    // Сначала уносим ролики — это обычно самое тяжёлое.
    if (c.autoMove) moveNow({ quiet: true }).catch(() => {});
  }
}

// Безопасные для удаления кэши: программы скачают их заново при необходимости.
function cacheList() {
  return [
    { id: 'temp', title: 'Временные файлы старше суток (кроме роликов NVIDIA)', dir: path.join(local(), 'Temp') },
    { id: 'npm', title: 'Кэш npm (скачанные пакеты)', dir: path.join(local(), 'npm-cache', '_cacache') },
    { id: 'eb', title: 'Кэш electron-builder', dir: path.join(local(), 'electron-builder', 'Cache') },
  ].filter((x) => fs.existsSync(x.dir));
}

async function measure(dir, skip) {
  let bytes = 0;
  await walk(dir, (f, st) => { if (!skip || !skip(f)) bytes += st.size; });
  return bytes;
}

const api = {
  async overview() {
    const c = cfg();
    const list = await clips();
    return {
      settings: c, sources: sources(), lastMove, drives: drives(),
      total: list.reduce((s, x) => s + x.size, 0), count: list.length, clips: list.slice(0, LIST_MAX),
    };
  },
  moveNow: () => moveNow(),
  open: (rel) => shell.openPath(abs(rel)),
  reveal: (rel) => { shell.showItemInFolder(abs(rel)); return true; },
  favorite(rel, on) {
    abs(rel);
    if (on) favorites.add(rel); else favorites.delete(rel);
    ctx.store.writeJSON(favFile(), { favorites: [...favorites] });
    return true;
  },
  async trash(rels) {
    let n = 0;
    for (const rel of [].concat(rels || [])) {
      await shell.trashItem(abs(rel));
      favorites.delete(rel);
      n++;
    }
    ctx.store.writeJSON(favFile(), { favorites: [...favorites] });
    emit();
    return n;
  },
  async trashAll() {
    // Всё в корзину, кроме избранного: оно везде в модуле защищено.
    const all = await clips();
    const doomed = all.filter((c) => !c.fav);
    let bytes = 0;
    for (const c of doomed) {
      await shell.trashItem(abs(c.rel));
      bytes += c.size;
    }
    ctx.store.writeJSON(favFile(), { favorites: [...favorites] });
    emit();
    return { n: doomed.length, bytes };
  },
  async overLimit() {
    return logic.overLimit(await clips(), cfg().limitGB * 1024 ** 3, favorites);
  },

  async sendToPhone(rels) {
    const phone = ctx.module('phone');
    if (!phone) throw new Error('Модуль «Телефон» выключен');
    await phone.api.shareFiles([].concat(rels).map(abs));
    return true;
  },
  async caches() {
    const out = [];
    for (const x of cacheList()) out.push({ id: x.id, title: x.title, bytes: x.id === 'temp' ? (await tempclean.measure(x.dir)).bytes : await measure(x.dir) });
    return out;
  },
  async cleanCaches(ids) {
    // Ролики в Temp сначала переносим, чтобы очистка временных файлов их не задела.
    if (cfg().target) await moveNow({ quiet: true }).catch(() => {});
    let freed = 0;
    for (const x of cacheList().filter((c) => [].concat(ids).includes(c.id))) {
      if (x.id === 'temp') freed += (await tempclean.clean(x.dir)).freed;
      else {
        const b = await measure(x.dir);
        await fs.promises.rm(x.dir, { recursive: true, force: true }).catch(() => {});
        freed += b;
      }
    }
    emit();
    return freed;
  },
};

module.exports = {
  id: 'moments',
  api,
  _test: { moveNow, clips, sources },
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('moments');
    favorites = new Set(ctx.store.readJSON(favFile(), { favorites: [] }).favorites || []);
    moveTimer = setInterval(() => { if (cfg().autoMove) moveNow().catch(() => {}); }, MOVE_MS);
    guardTimer = setInterval(guardCheck, GUARD_MS);
    setTimeout(() => { guardCheck(); if (cfg().autoMove) moveNow().catch(() => {}); }, 20000).unref();
  },
  async stop() {
    clearInterval(moveTimer);
    clearInterval(guardTimer);
  },
};
