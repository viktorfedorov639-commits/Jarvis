// Чистая логика истории буфера: добавление, дубли, очистка. Без Electron — легко тестировать.
const crypto = require('crypto');

const LINK_RE = /^(https?:\/\/|www\.)\S+$/i;

function hashOf(data) {
  return crypto.createHash('sha1').update(data).digest('hex');
}

function classifyText(text) {
  return LINK_RE.test(text.trim()) ? 'link' : 'text';
}

// Мусор: пустые строки, только пробелы, короче минимальной длины.
function isJunk(text, minLength = 1) {
  const t = (text || '').trim();
  return t.length === 0 || t.length < minLength;
}

// Добавляет запись; дубль поднимается наверх вместо создания новой.
function addItem(items, item) {
  const idx = items.findIndex((i) => i.hash === item.hash);
  if (idx >= 0) {
    const [existing] = items.splice(idx, 1);
    existing.ts = item.ts;
    existing.count = (existing.count || 1) + 1;
    items.unshift(existing);
    return { items, added: false, item: existing };
  }
  items.unshift(item);
  return { items, added: true, item };
}

// Удаляет старые и лишние незакреплённые записи. Возвращает { items, removed }.
function cleanup(items, { maxItems = 500, keepDays = 30 }, now = Date.now()) {
  const minTs = keepDays > 0 ? now - keepDays * 86400000 : -Infinity;
  const kept = [];
  const removed = [];
  let unpinned = 0;
  for (const it of items) {
    if (it.pinned) {
      kept.push(it);
    } else if (it.ts < minTs || unpinned >= maxItems) {
      removed.push(it);
    } else {
      unpinned++;
      kept.push(it);
    }
  }
  return { items: kept, removed };
}

// Порядок избранного: по полю order (задаёт пользователь), без него — свежие выше.
function byOrder(a, b) {
  const ao = Number.isFinite(a.order) ? a.order : Infinity;
  const bo = Number.isFinite(b.order) ? b.order : Infinity;
  if (ao !== bo) return ao - bo;
  return (b.ts || 0) - (a.ts || 0);
}

function favorites(items) {
  return items.filter((i) => i.pinned).sort(byOrder);
}

function search(items, query) {
  const q = (query || '').trim().toLowerCase();
  const hit = (i) => (i.text || '').toLowerCase().includes(q) || (i.app || '').toLowerCase().includes(q)
    || (i.title || '').toLowerCase().includes(q);
  const list = q ? items.filter(hit) : items;
  // Избранное всегда сверху и в своём порядке.
  return [...favorites(list), ...list.filter((i) => !i.pinned)];
}

// Закрепить: запись встаёт в конец избранного. Открепить: порядок и название сбрасываются.
function setPinned(items, item, pinned) {
  if (pinned && !item.pinned) {
    const max = favorites(items).reduce((m, i) => (Number.isFinite(i.order) ? Math.max(m, i.order) : m), -1);
    item.order = max + 1;
  }
  if (!pinned) delete item.order;
  item.pinned = !!pinned;
  return item;
}

// Перенумеровывает избранное по текущему порядку (0, 1, 2…), чтобы позиции были плотными.
function renumber(items) {
  favorites(items).forEach((it, i) => { it.order = i; });
}

// Сдвиг в избранном: dir = -1 выше, +1 ниже. Возвращает true, если позиция изменилась.
function move(items, id, dir) {
  renumber(items);
  const fav = favorites(items);
  const i = fav.findIndex((it) => it.id === id);
  const j = i + Math.sign(dir);
  if (i < 0 || j < 0 || j >= fav.length) return false;
  [fav[i].order, fav[j].order] = [fav[j].order, fav[i].order];
  return true;
}

// Правка текста записи: тип и отпечаток пересчитываются, чтобы дубль из буфера нашёл эту запись.
// Если такой же текст уже есть в истории — возвращает ту запись (conflict), ничего не меняя.
function editText(items, item, text) {
  const t = String(text || '');
  if (!t.trim()) throw new Error('Текст пустой');
  const hash = hashOf('t:' + t);
  const other = items.find((i) => i.hash === hash && i !== item);
  if (other) return { item, conflict: other };
  item.text = t;
  item.type = classifyText(t);
  item.hash = hash;
  return { item, conflict: null };
}

module.exports = { hashOf, classifyText, isJunk, addItem, cleanup, search, favorites, setPinned, move, renumber, editText };
