// Данные самой игры War Thunder — публичный датамайн github.com/gszabi99/War-Thunder-Datamine
// (распакованные файлы игры, обновляются с каждым патчем). Отсюда Jarvis берёт полные ТТХ «как в
// рентгене»: ГСН ракет, снаряды и их бронепробитие, пушки и приводы, броню, двигатель, модули.
// Файлы качаются по запросу и кэшируются; при выходе патча кэш считается устаревшим (head()).
const fs = require('fs');
const path = require('path');
const { fetchText, norm, dice } = require('./html');
const fmt = require('./dm-format');

const REPO = 'gszabi99/War-Thunder-Datamine';
const RAW = `https://raw.githubusercontent.com/${REPO}/master/`;
const HEAD = `https://api.github.com/repos/${REPO}/commits/master`;
const GD = 'aces.vromfs.bin_u/gamedata/';
const LANG = 'lang.vromfs.bin_u/lang/units_weaponry.csv';
const STALE_CHECK_MS = 3 * 86400000; // без патчей — сверяем версию датамайна не чаще раза в 3 дня
const MAX_FILES = 14; // сколько файлов вооружения подгружать на один запрос

let dir = '';
let meta = { sha: '', version: '', date: '', checked: 0 };
let names = null; // id → { en, ru, fen, fru }
let nameIdx = null; // [{ id, keys: [норм. названия] }]

function init(d) {
  dir = path.join(d, 'dm');
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  try { meta = { ...meta, ...JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) }; } catch { /* первый запуск */ }
}

function saveMeta() {
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta), 'utf8');
}

// Пути и id — только безопасные символы: они превращаются в URL и имена файлов кэша.
function safeRel(rel) {
  const r = String(rel || '').toLowerCase();
  if (!/^[a-z0-9_./-]+$/.test(r) || r.includes('..') || r.startsWith('/')) throw new Error('Некорректный путь датамайна: ' + rel);
  return r;
}
const safeId = (id) => {
  const s = String(id || '').toLowerCase();
  if (!/^[a-z0-9_-]{2,100}$/.test(s)) throw new Error('Некорректный id: ' + id);
  return s;
};
const cacheFile = (rel) => path.join(dir, 'files', rel.replace(/[/\\]/g, '__'));

// Версия датамайна (= версия игры). Новый коммит — старые файлы кэша считаются устаревшими.
async function head({ force = false } = {}) {
  if (!force && Date.now() - meta.checked < 10 * 60000) return status();
  const res = await fetch(HEAD, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('GitHub не ответил: HTTP ' + res.status);
  const j = await res.json();
  const changed = j.sha && j.sha !== meta.sha;
  meta = { ...meta, sha: j.sha || meta.sha, version: String(j.commit?.message || '').split('\n')[0].slice(0, 40), date: j.commit?.committer?.date || '', checked: Date.now() };
  if (changed) { names = null; nameIdx = null; }
  saveMeta();
  return { ...status(), changed };
}

// JSON-файл датамайна: из кэша, если он той же версии; иначе с GitHub. null — файла нет в игре.
async function getJson(rel) {
  rel = safeRel(rel);
  if (Date.now() - meta.checked > STALE_CHECK_MS) await head().catch(() => {});
  const file = cacheFile(rel);
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* нет в кэше */ }
  if (cached && (!meta.sha || cached.sha === meta.sha)) return cached.data;
  try {
    const text = await fetchText(RAW + rel, { timeout: 60000 });
    const data = rel.endsWith('.csv') ? text : JSON.parse(text);
    fs.writeFileSync(file, JSON.stringify({ sha: meta.sha, data }), 'utf8');
    return data;
  } catch (e) {
    if (e.notFound) {
      fs.writeFileSync(file, JSON.stringify({ sha: meta.sha, data: null }), 'utf8');
      return null;
    }
    if (cached) return cached.data; // нет сети — отдаём прошлую версию
    throw e;
  }
}

// ---- названия (локализация игры) ----

function parseCsvLine(line) {
  const out = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let v = '';
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') { v += '"'; i += 2; } else if (line[i] === '"') { i++; break; } else v += line[i++];
      }
      out.push(v);
      if (line[i] === ';') i++;
      else break;
    } else {
      const j = line.indexOf(';', i);
      out.push(j < 0 ? line.slice(i) : line.slice(i, j));
      if (j < 0) break;
      i = j + 1;
    }
  }
  return out;
}

// Колонки: 0 — id, 1 — English, 6 — Russian. «weapons/<id>» — полное название («R-73 air-to-air missiles»).
function parseNames(csv) {
  const map = {};
  for (const line of String(csv).split(/\r?\n/)) {
    if (!line.startsWith('"')) continue;
    const c = parseCsvLine(line);
    const key = String(c[0] || '').toLowerCase();
    if (!key || key.startsWith('<') || key.includes('/short') || key.includes('/desc')) continue;
    const full = key.startsWith('weapons/');
    const id = full ? key.slice(8) : key;
    if (!/^[a-z0-9_-]+$/.test(id)) continue;
    const e = map[id] || (map[id] = {});
    if (full) { e.fen = c[1] || ''; e.fru = c[6] || ''; } else { e.en = c[1] || ''; e.ru = c[6] || ''; }
  }
  return map;
}

async function loadNames() {
  if (names) return names;
  const csv = await getJson(LANG);
  names = csv ? parseNames(csv) : {};
  nameIdx = Object.entries(names).map(([id, n]) => ({ id, keys: [...new Set([n.en, n.ru, n.fen, n.fru, id].filter(Boolean).map(norm))] }));
  return names;
}

const display = (id) => {
  const n = names?.[id] || {};
  return n.fru || n.ru || n.fen || n.en || id;
};

// id оружия/снаряда по названию на любом языке; лучшие совпадения первыми.
function matchIds(query, pool = null, limit = 8) {
  const q = norm(query);
  if (!q) return [];
  const list = pool ? nameIdx.filter((x) => pool.has(x.id)) : nameIdx;
  const scored = [];
  for (const x of list) {
    let best = 0;
    for (const k of x.keys) {
      if (!k) continue;
      // Полное название часто длиннее запроса: «30-мм пушка ГШ-30-1» содержит «ГШ-30-1».
      const s = k === q ? 2 : k.startsWith(q) || q.startsWith(k) ? 1.2 + Math.min(k.length, q.length) / Math.max(k.length, q.length) / 2
        : q.length >= 4 && k.includes(q) ? 1 + q.length / k.length / 2 : dice(k, q);
      if (s > best) best = s;
    }
    if (best >= 0.75) scored.push({ id: x.id, score: best - (x.id.endsWith('_default') ? 0.01 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.id);
}

// ---- техника ----

async function vehicle(id) {
  id = safeId(id);
  for (const [kind, rel] of [['tank', `units/tankmodels/${id}.blkx`], ['air', `flightmodels/${id}.blkx`], ['ship', `units/shipmodels/${id}.blkx`]]) {
    const data = await getJson(GD + rel);
    if (data) return { id, kind, data };
  }
  return null;
}

// Все ссылки техники на файлы вооружения и датчиков (с пресетами подвесок и контейнерами).
function refsIn(obj, re = /gamedata\/(?:weapons|sensors|flightmodels\/weaponpresets)\/[a-z0-9_/]+\.blk/gi) {
  return [...new Set((JSON.stringify(obj).match(re) || []).map((r) => 'aces.vromfs.bin_u/' + r.toLowerCase() + 'x'))];
}

async function vehicleRefs(v) {
  let refs = refsIn(v.data);
  const extra = refs.filter((r) => /weaponpresets\/|weapons\/containers\//.test(r)).slice(0, 40);
  for (const r of extra) {
    const d = await getJson(r).catch(() => null);
    if (d) refs.push(...refsIn(d));
  }
  refs = [...new Set(refs)].filter((r) => !/weaponpresets\/|containers\/|dummy_weapon|countermeasure/.test(r));
  return refs;
}

const baseId = (rel) => path.posix.basename(rel, '.blkx');
const isGun = (rel) => /groundmodels_weapons\/|weapons\/[a-z0-9_]*(cannon|gun|mg)[a-z0-9_]*\.blkx$|navalmodels_weapons\//.test(rel) && !/rocketguns\//.test(rel);

// ---- для Jarvis ----

async function xray(id, section = 'all') {
  const v = await vehicle(id);
  if (!v) return `В файлах игры нет техники с id «${id}» (в датамайне ${meta.version || 'текущей версии'}).`;
  await loadNames().catch(() => {});
  const refs = await vehicleRefs(v);
  const guns = [];
  for (const r of refs.filter(isGun).slice(0, 6)) {
    const d = await getJson(r).catch(() => null);
    if (d) guns.push({ id: baseId(r), data: d });
  }
  const sensors = [];
  for (const r of refs.filter((x) => x.includes('/sensors/')).slice(0, 4)) {
    const d = await getJson(r).catch(() => null);
    if (d) sensors.push({ id: baseId(r), data: d });
  }
  let fm = null;
  if (v.kind === 'air' && typeof v.data.fmFile === 'string') fm = await getJson(`${GD}flightmodels/${safeRel(v.data.fmFile)}x`).catch(() => null);
  const ordnance = refs.filter((r) => !isGun(r) && !r.includes('/sensors/')).map(baseId);
  return fmt.formatVehicle({ ...v, guns, sensors, fm, ordnance, names: names || {}, version: meta.version, section });
}

async function weapon(query, vehicleId = '') {
  await loadNames();
  if (vehicleId) {
    const v = await vehicle(vehicleId);
    if (!v) return `В файлах игры нет техники с id «${vehicleId}».`;
    const refs = await vehicleRefs(v);
    // Ракеты и бомбы — по названию файла; снаряды — внутри файлов пушек.
    const byId = new Map(refs.filter((r) => !isGun(r) && !r.includes('/sensors/')).map((r) => [baseId(r), r]));
    const hit = matchIds(query, new Set(byId.keys()), 1)[0] || [...byId.keys()].find((k) => norm(k).includes(norm(query)));
    if (hit) {
      const d = await getJson(byId.get(hit));
      if (d) return fmt.formatWeapon(d, { id: hit, name: display(hit), version: meta.version });
    }
    for (const r of refs.filter(isGun).slice(0, MAX_FILES)) {
      const d = await getJson(r).catch(() => null);
      if (!d) continue;
      const shells = fmt.shellsOf(d);
      const pool = new Set(shells.map((s) => s.bulletName).filter(Boolean));
      const sid = matchIds(query, pool, 1)[0];
      if (sid) return fmt.formatShell(shells.find((s) => s.bulletName === sid), { id: sid, name: display(sid), gun: display(baseId(r)), version: meta.version });
      if (matchIds(query, new Set([baseId(r)]), 1)[0]) return fmt.formatGun(d, { id: baseId(r), name: display(baseId(r)), names, version: meta.version });
    }
    return `У техники ${vehicleId} не нашёл вооружения «${query}». Есть: ${[...byId.keys()].slice(0, 40).map(display).join(', ')}`;
  }
  for (const id of matchIds(query, null, 6)) {
    for (const folder of ['rocketguns', 'bombguns', 'torpedoes']) {
      const d = await getJson(`${GD}weapons/${folder}/${safeId(id)}.blkx`).catch(() => null);
      if (d) return fmt.formatWeapon(d, { id, name: display(id), version: meta.version });
    }
  }
  return `Не нашёл «${query}» среди ракет, бомб и торпед. Если это снаряд или пушка — укажи технику (vehicle), у которой оно стоит.`;
}

function status() {
  let files = 0;
  try { files = fs.readdirSync(path.join(dir, 'files')).length; } catch { /* пусто */ }
  return { version: meta.version, date: meta.date, sha: meta.sha.slice(0, 7), files };
}

function clearCache() {
  fs.rmSync(path.join(dir, 'files'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  names = null;
  nameIdx = null;
  return status();
}

module.exports = { init, head, getJson, vehicle, vehicleRefs, xray, weapon, status, clearCache, parseNames, parseCsvLine, matchIds, loadNames, safeRel };
