// Обновление базы техники по патчам: Jarvis следит за списком изменений на warthunder.com,
// находит в новом патче упомянутую технику (включая таблицы БР по ссылкам) и перекачивает
// из вики только её + технику, добавленную в игру. Больше база сама ничего не проверяет.
const { toText, fetchText, decode } = require('./html');

const LIST = 'https://warthunder.com/en/game/changelog/';
const RECHECK_MS = 20 * 3600000; // вики обновляется не мгновенно — затронутую технику перепроверяем ещё раз
const PENDING_MAX_MS = 3 * 86400000;
const MAX_SHEETS = 5;
const MAX_NEWS = 3;

function parseList(html) {
  const out = [];
  for (const raw of html.split('showcase__item widget').slice(1)) {
    const block = raw.replace(/<[^>]*$/, ''); // обрывок тега следующей карточки
    const href = (block.match(/href="([^"]*\/game\/changelog\/current\/(\d+))"/) || []);
    if (!href[1]) continue;
    const t = toText(block.replace(/^[^>]*>/, '')).split('\n').map((s) => s.trim()).filter(Boolean);
    const title = decode((block.match(/class="widget__title"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || t[0] || '').trim();
    const date = t.find((s) => /^\d{1,2} [A-Za-z]+ \d{4}$/.test(s)) || '';
    const version = (title.match(/\b(\d+\.\d+\.\d+\.\d+)\b/) || [])[1] || '';
    out.push({ id: +href[2], title: toText(title), date, version, url: new URL(href[1], LIST).toString() });
  }
  return out.sort((a, b) => a.id - b.id);
}

// Тело патча до служебного хвоста + ссылки внутри него.
function patchBody(html) {
  const a = html.indexOf('content__title');
  let b = html.indexOf('Patch notes reflect only', a);
  if (b < 0) b = html.indexOf('Discuss on the Forums', a);
  const body = html.slice(a > 0 ? a : 0, b > a ? b : undefined);
  const links = [...body.matchAll(/href="([^"]+)"/g)].map((m) => decode(m[1]));
  return { text: toText(body.replace(/^[^>]*>/, '')), links };
}

// Опубликованная Google-таблица (таблицы изменений БР): все листы в CSV.
async function sheetText(url) {
  const m = url.match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/e\/([\w-]+)\//);
  if (!m) return '';
  const base = `https://docs.google.com/spreadsheets/d/e/${m[1]}/`;
  const html = await fetchText(base + 'pubhtml');
  const gids = [...new Set([...html.matchAll(/gid[=:"]+(\d+)/g)].map((x) => x[1]))].slice(0, MAX_SHEETS);
  const parts = [];
  for (const gid of gids.length ? gids : ['0']) {
    try { parts.push(await fetchText(`${base}pub?gid=${gid}&single=true&output=csv`)); } catch { /* лист недоступен */ }
  }
  return parts.join('\n');
}

async function linkedText(links) {
  const out = [];
  let news = 0;
  for (const l of [...new Set(links)]) {
    try {
      if (/^https:\/\/docs\.google\.com\/spreadsheets\//.test(l)) out.push(await sheetText(l));
      else if (/^https:\/\/warthunder\.com\/[a-z]{2}\/news\/\d+/.test(l) && news++ < MAX_NEWS) out.push(toText(await fetchText(l)));
    } catch { /* ссылка недоступна — работаем с тем, что есть */ }
  }
  return out.join('\n');
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Какая техника из базы упомянута в тексте патча. units: { id: { name } }.
function affected(text, units) {
  const t = '\n' + String(text).toLowerCase().replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ') + '\n';
  const names = Object.entries(units)
    .map(([id, u]) => [id, String(u.name || '').toLowerCase().replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').trim()])
    .filter(([, n]) => n.length >= 3);
  const ids = new Set();
  const families = [];
  for (const [id, name] of names) {
    const re = new RegExp(`(^|[^a-z0-9а-яё])${esc(name)}($|[^a-z0-9а-яё])`);
    if (!re.test(t)) continue;
    ids.add(id);
    // «F-102A (all variants)» — все модификации семейства: F-102A Late и т.д.
    if (new RegExp(`${esc(name)}\\s*\\((?:all variants|all modifications|all versions|все модификации|все варианты)\\)`).test(t)) families.push(name);
  }
  for (const [id, name] of names) if (families.some((f) => name.startsWith(f + ' ') || name.startsWith(f + '-'))) ids.add(id);
  return [...ids];
}

function verCmp(a, b) {
  const x = String(a || '').split('.').map(Number);
  const y = String(b || '').split('.').map(Number);
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// Проверка патчей. wiki — модуль wiki.js; onProgress — ход перекачки.
async function check(wiki, { onProgress = () => {}, now = Date.now() } = {}) {
  const idx = wiki._index();
  const st = idx.patches || (idx.patches = { seen: {}, log: [], pending: {}, baseline: 0, checked: 0 });
  const list = parseList(await fetchText(LIST));
  if (!list.length) throw new Error('Не удалось прочитать список изменений War Thunder');
  st.checked = now;
  const report = { baseline: false, patches: [], updated: [], added: [], rechecked: [] };

  // Первая проверка: база собрана по текущей вики, прошлые патчи уже учтены.
  if (!st.baseline) {
    for (const p of list) st.seen[p.id] = { title: p.title, date: p.date, units: 0, at: now };
    st.baseline = now;
    report.baseline = true;
    wiki.save();
    return report;
  }

  const fresh = list.filter((p) => !st.seen[p.id]);
  const toFetch = new Set();
  for (const p of fresh) {
    const { text, links } = patchBody(await fetchText(p.url));
    const ids = affected(text + '\n' + (await linkedText(links)), idx.units);
    ids.forEach((id) => toFetch.add(id));
    for (const id of ids) st.pending[id] = { since: now, version: p.version || st.pending[id]?.version || '' };
    st.seen[p.id] = { title: p.title, date: p.date, units: ids.length, at: now };
    st.log.unshift({ id: p.id, title: p.title, date: p.date, url: p.url, units: ids.map((id) => idx.units[id]?.name || id), at: now });
    report.patches.push({ title: p.title, units: ids.length });
  }
  st.log = st.log.slice(0, 30);

  // Новая техника появляется в карте сайта вики — докачиваем только её.
  if (fresh.length) report.added = await wiki.addNew(onProgress);

  // Повторная проверка затронутой техники: вики могла ещё не успеть обновиться.
  for (const [id, p] of Object.entries(st.pending)) {
    if (toFetch.has(id)) continue;
    const u = idx.units[id];
    if (!u || now - p.since > PENDING_MAX_MS) { delete st.pending[id]; continue; }
    if (now - u.fetched >= RECHECK_MS) {
      toFetch.add(id);
      report.rechecked.push(id);
    }
  }
  if (toFetch.size) {
    await wiki.refetch([...toFetch], onProgress);
    report.updated = [...toFetch];
  }
  // Готово, если страница вики уже на версии патча (или версии нет) и повторная проверка была.
  for (const id of report.rechecked) {
    const p = st.pending[id];
    const u = idx.units[id];
    if (p && (!p.version || verCmp(u?.version, p.version) >= 0)) delete st.pending[id];
  }
  wiki.save();
  return report;
}

function status(wiki) {
  const st = wiki._index().patches || {};
  return { baseline: st.baseline || 0, checked: st.checked || 0, pending: Object.keys(st.pending || {}).length, log: (st.log || []).slice(0, 8) };
}

// Последние патчи для Jarvis («что изменили в последнем патче»).
async function latest(n = 3) {
  const list = parseList(await fetchText(LIST)).reverse().slice(0, Math.max(1, Math.min(12, n)));
  return list;
}

module.exports = { LIST, parseList, patchBody, affected, verCmp, check, status, latest, sheetText };
