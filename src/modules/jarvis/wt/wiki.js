// База знаний War Thunder из официальной вики (wiki.warthunder.com): вся техника, история,
// характеристики, вооружение и снаряды, модификации и их описание, экономика.
// Страницы хранятся локально текстом; база обновляется по кнопке и раз в неделю.
const fs = require('fs');
const path = require('path');
const { decode, toText, fetchText, norm, dice } = require('./html');

const BASE = 'https://wiki.warthunder.com';
const CONCURRENCY = 3;
const CARD_LIMIT = 20000;
const NOISE = new Set(['Compare', 'Show in game', 'Search on WT Live', 'Specification', 'Features & Facts', 'Articles', 'Rating by players', 'Collections']);

let dir = '';
let index = { units: {}, ids: [], updated: 0, fullSync: 0, version: '' };
let job = null;

const unitFile = (id) => path.join(dir, 'units', id + '.txt');
const indexFile = () => path.join(dir, 'index.json');

function init(d) {
  dir = d;
  fs.mkdirSync(path.join(dir, 'units'), { recursive: true });
  try {
    index = { ...index, ...JSON.parse(fs.readFileSync(indexFile(), 'utf8')) };
  } catch { /* базы ещё нет */ }
}

function saveIndex() {
  const tmp = indexFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(index), 'utf8');
  fs.renameSync(tmp, indexFile());
}

function validId(id) {
  if (!/^[a-z0-9_-]{2,80}$/i.test(String(id))) throw new Error('Некорректный id техники');
  return String(id);
}

// Разбор страницы техники в текст «карточки» + краткие поля для каталога.
function parseUnit(html, id) {
  const name = decode((html.match(/class="game-unit_name"[^>]*>([^<]+)/) || [])[1] || id).trim();
  // Всплывающие подсказки: характеристики ракет, бомб, снарядов и описания модификаций.
  const details = new Map();
  for (const m of html.matchAll(/data-feature-popover="([^"]*)"/g)) {
    const t = toText(decode(m[1])).split('\n').map((s) => s.trim()).filter(Boolean);
    if (t.length < 2) continue;
    const key = t[0];
    if (!details.has(key)) details.set(key, `${key}: ${t.slice(1).join('; ')}`);
  }
  const start = html.indexOf('game-unit_name');
  let text = toText(html.slice(Math.max(0, start - 300)));
  const cut = text.search(/Rating by players\s*\nYou must play/);
  if (cut > 0) text = text.slice(0, cut);
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s && !NOISE.has(s) && !/\.png"/.test(s));
  const at = (label) => {
    const i = lines.indexOf(label);
    return i > 0 ? lines[i - 1] : '';
  };
  const nameIdx = lines.indexOf(name);
  const kind = nameIdx > 0 ? lines[nameIdx - 1] : '';
  const rank = nameIdx >= 0 ? lines[nameIdx + 1] : '';
  const br = (text.match(/AB\n([\d.]+|—)\nRB\n([\d.]+|—)\nSB\n([\d.]+|—)/) || []).slice(1, 4).map((x) => (x && x !== '—' ? +x : null));
  const version = (html.match(/>\s*(\d+\.\d+\.\d+\.\d+)\s*</) || [])[1] || '';
  // «Status»: Premium vehicle, Squadron vehicle и т.п.; у обычной исследуемой техники поля нет.
  const status = at('Status');
  const premium = /premium/i.test(status);
  const meta = { id, name, kind, rank, br, nation: at('Research country'), role: at('Main role'), status, premium, version };
  const card = [
    `${name} (id: ${id}) — ${kind}, ${meta.nation}, ранг ${rank}, БР АБ/РБ/СБ: ${br.map((x) => x ?? '—').join(' / ')}, роль: ${meta.role}${status ? ', ' + status : ''}`,
    `Источник: ${BASE}/unit/${id}${version ? ' · версия игры ' + version : ''}`,
    '',
    lines.join('\n'),
    details.size ? '\nДЕТАЛИ ВООРУЖЕНИЯ, СНАРЯДОВ И МОДИФИКАЦИЙ:\n' + [...details.values()].join('\n') : '',
    '\nПолные ТТХ из файлов игры (как в рентгене): вооружение и снаряды — wt_weapon, броня/модули/двигатель — wt_xray.',
  ].join('\n');
  return { meta, card };
}

async function listIds() {
  const xml = await fetchText(`${BASE}/sitemap-units.xml`);
  return [...xml.matchAll(/<loc>https:\/\/wiki\.warthunder\.com\/unit\/([^<]+)<\/loc>/g)].map((m) => m[1])
    .filter((id) => /^[a-z0-9_-]{2,80}$/i.test(id)); // id становится именем файла — никаких «..\»
}

async function fetchUnit(id) {
  const html = await fetchText(`${BASE}/unit/${encodeURIComponent(id)}`);
  const { meta, card } = parseUnit(html, id);
  fs.writeFileSync(unitFile(id), card, 'utf8');
  index.units[id] = { ...meta, fetched: Date.now() };
  if (meta.version) index.version = meta.version;
  return card;
}

// Карточка техники: из локальной базы (её актуальность поддерживают патчи), а если её нет — со страницы вики.
async function card(id) {
  validId(id);
  const fresh = index.units[id] && fs.existsSync(unitFile(id));
  let text;
  if (fresh) text = fs.readFileSync(unitFile(id), 'utf8');
  else {
    try {
      text = await fetchUnit(id);
      saveIndex();
    } catch (e) {
      if (fs.existsSync(unitFile(id))) text = fs.readFileSync(unitFile(id), 'utf8');
      else throw e;
    }
  }
  return text.length > CARD_LIMIT ? text.slice(0, CARD_LIMIT) + '\n…(карточка сокращена)' : text;
}

// Полное изучение вики: скачивает технику, которой ещё нет в базе (force — перекачать всё).
async function sync({ force = false, onProgress = () => {} } = {}) {
  if (job) throw new Error('Изучение вики уже идёт');
  job = { cancel: false, done: 0, total: 0, errors: 0 };
  try {
    const ids = await listIds();
    if (ids.length < 100) throw new Error('Вики вернула подозрительно короткий список техники');
    index.ids = ids;
    const todo = ids.filter((id) => force || !index.units[id] || !fs.existsSync(unitFile(id)));
    job.total = todo.length;
    onProgress({ done: 0, total: todo.length, all: ids.length });
    let next = 0;
    let lastSave = Date.now();
    const worker = async () => {
      while (!job.cancel && next < todo.length) {
        const id = todo[next++];
        try {
          await fetchUnit(id);
        } catch {
          job.errors++;
        }
        job.done++;
        if (Date.now() - lastSave > 10000) {
          lastSave = Date.now();
          saveIndex();
        }
        onProgress({ done: job.done, total: job.total, all: ids.length, current: index.units[id]?.name || id, errors: job.errors });
        await new Promise((r) => setTimeout(r, 120));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (!job.cancel) index.fullSync = Date.now();
    index.updated = Date.now();
    saveIndex();
    return { done: job.done, total: job.total, errors: job.errors, cancelled: job.cancel };
  } finally {
    job = null;
  }
}

function cancel() {
  if (job) job.cancel = true;
}

const NATIONS = {
  usa: ['usa', 'сша', 'америк'], germany: ['germany', 'герман'], ussr: ['ussr', 'ссср', 'росси', 'russia', 'совет'],
  'great britain': ['britain', 'uk', 'британ', 'англи'], japan: ['japan', 'япон'], china: ['china', 'китай', 'кнр'],
  italy: ['italy', 'итали'], france: ['france', 'франц'], sweden: ['sweden', 'швец'], israel: ['israel', 'израил'],
};

function nationKey(s) {
  const t = String(s || '').toLowerCase();
  for (const [k, words] of Object.entries(NATIONS)) if (words.some((w) => t.includes(w))) return k;
  return t;
}

// Варианты имени для поиска: название и id без префикса страны (us_m2a4 → m2a4).
function keys(id) {
  const u = index.units[id];
  const out = [norm(id), norm(id.replace(/^[a-z]{2,5}_/, ''))];
  if (u) out.push(norm(u.name));
  return out;
}

// filters: { nation, kind: 'aviation'|'ground'|'helicopter'|'fleet', role, br_min, br_max, mode: 'ab'|'rb'|'sb', premium }
function search(query = '', filters = {}, limit = 15) {
  const q = norm(query);
  const ids = index.ids.length ? index.ids : Object.keys(index.units);
  const mi = { ab: 0, rb: 1, sb: 2 }[String(filters.mode || 'rb').toLowerCase()] ?? 1;
  const nat = filters.nation ? nationKey(filters.nation) : '';
  const kind = String(filters.kind || '').toLowerCase().replace(/^heli.*/, 'heli').replace(/^(ship|boat|naval|fleet).*/, 'fleet').replace(/^(tank|ground).*/, 'ground').replace(/^(air|plane|aviation).*/, 'aviation');
  const res = [];
  for (const id of ids) {
    const u = index.units[id];
    if (nat && (!u || nationKey(u.nation) !== nat)) continue;
    if (kind && (!u || !(`${u.kind}`.toLowerCase().includes(kind) || (kind === 'fleet' && /fleet|naval|ship|boat/i.test(u.kind))))) continue;
    if (filters.role && (!u || !norm(u.role).includes(norm(filters.role)))) continue;
    if (filters.premium !== undefined && (!u || !!u.premium !== !!filters.premium)) continue;
    const b = u?.br?.[mi];
    if (filters.br_min !== undefined && !(b >= +filters.br_min)) continue;
    if (filters.br_max !== undefined && !(b <= +filters.br_max)) continue;
    let score = 1;
    if (q) {
      score = 0;
      for (const k of keys(id)) {
        if (!k) continue;
        let s = 0;
        if (k === q) s = 100;
        else if (k.startsWith(q)) s = 85 - Math.min(20, k.length - q.length);
        else if (k.includes(q)) s = 65 - Math.min(20, k.length - q.length);
        else s = dice(q, k) * 60;
        score = Math.max(score, s);
      }
      if (score < 25) continue;
    }
    res.push({ id, score, br: b ?? null, u });
  }
  res.sort((a, b) => b.score - a.score || (b.br ?? 0) - (a.br ?? 0));
  return res.slice(0, limit).map(({ id, u }) => (u
    ? { id, name: u.name, nation: u.nation, kind: u.kind, rank: u.rank, br: u.br, role: u.role, status: u.status || '' }
    : { id, name: id }));
}

function stats() {
  const cached = Object.keys(index.units).length;
  return { all: index.ids.length, cached, updated: index.updated, fullSync: index.fullSync, version: index.version, running: job ? { done: job.done, total: job.total, errors: job.errors } : null };
}

// База уже есть (хотя бы частично изучена) — значит, её стоит обновлять по патчам.
function hasBase() {
  return Object.keys(index.units).length > 0;
}

// Точечная перекачка выбранной техники (после патча).
async function refetch(ids, onProgress = () => {}) {
  const list = [...new Set(ids)].filter((id) => /^[a-z0-9_-]{2,80}$/i.test(id));
  let next = 0;
  let done = 0;
  let errors = 0;
  const worker = async () => {
    while (next < list.length) {
      const id = list[next++];
      try { await fetchUnit(id); } catch { errors++; }
      done++;
      onProgress({ done, total: list.length, current: index.units[id]?.name || id, errors, mode: 'patch' });
      await new Promise((r) => setTimeout(r, 120));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveIndex();
  return { done, errors };
}

// Техника, которой ещё нет в базе (добавлена обновлением): берём из карты сайта и скачиваем только её.
async function addNew(onProgress) {
  const ids = await listIds();
  if (ids.length < 100) return [];
  const known = new Set(index.ids);
  const fresh = index.ids.length ? ids.filter((id) => !known.has(id)) : [];
  index.ids = ids;
  if (fresh.length) await refetch(fresh, onProgress);
  else saveIndex();
  return fresh;
}

module.exports = {
  BASE, init, parseUnit, listIds, card, sync, cancel, search, stats, hasBase, refetch, addNew, nationKey,
  save: saveIndex, _index: () => index,
};
