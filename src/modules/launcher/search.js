// Чистая логика лаунчера (без Electron): оценка совпадения, калькулятор, ранжирование.

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

// Раскладка: «ыщтп» → «song». Ищем сразу в обеих, как Punto Switcher.
const RU = 'йцукенгшщзхъфывапролджэячсмитьбю.ЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,';
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,./QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?";
function swapLayout(s) {
  let out = '';
  for (const ch of String(s)) {
    const i = RU.indexOf(ch);
    if (i >= 0) { out += EN[i]; continue; }
    const j = EN.indexOf(ch);
    out += j >= 0 ? RU[j] : ch;
  }
  return out;
}

// Оценка 0…100: точное > начало > начало слова > подстрока > буквы по порядку (как в Raycast).
function score(query, text) {
  const q = norm(query).trim();
  const t = norm(text);
  if (!q) return 1;
  if (!t) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 90 - Math.min(20, t.length - q.length) / 2;
  const words = t.split(/[\s\-_.()[\]\\/]+/);
  if (words.some((w) => w.startsWith(q))) return 75;
  // Аббревиатура: «vsc» → «Visual Studio Code».
  const initials = words.filter(Boolean).map((w) => w[0]).join('');
  if (q.length >= 2 && initials.startsWith(q)) return 70;
  const idx = t.indexOf(q);
  if (idx >= 0) return 60 - Math.min(20, idx);
  let pos = 0;
  for (const ch of q) {
    pos = t.indexOf(ch, pos);
    if (pos < 0) return 0;
    pos++;
  }
  return q.length >= 3 ? 25 : 0;
}

// Лучшая оценка с учётом неправильной раскладки.
function best(query, text) {
  return Math.max(score(query, text), score(swapLayout(query), text) * 0.95);
}

// ---------- калькулятор ----------

function tokenize(src) {
  const out = [];
  const s = src.replace(/,/g, '.').replace(/\s+/g, '').replace(/[×х]/g, '*').replace(/÷/g, '/');
  for (let i = 0; i < s.length;) {
    const m = s.slice(i).match(/^(\d+(?:\.\d+)?|\.\d+)/);
    if (m) { out.push({ n: parseFloat(m[1]) }); i += m[1].length; continue; }
    if ('+-*/^()%'.includes(s[i])) { out.push({ op: s[i] }); i++; continue; }
    return null;
  }
  return out;
}

// Безопасный разбор выражения (без eval): + − × ÷ ^ скобки; «%» после числа — проценты (50% = 0.5).
function calc(src) {
  const raw = String(src || '').trim().replace(/=$/, '');
  if (!/^[-+(]?[\d.,(]/.test(raw) || !/[+\-*/^×÷%х]/.test(raw.replace(/^[-+]/, ''))) return null;
  const toks = tokenize(raw);
  if (!toks || !toks.length) return null;
  let i = 0;
  const peek = () => toks[i];
  function primary() {
    const t = toks[i++];
    if (!t) throw new Error('end');
    if (t.op === '-') return -power();
    if (t.op === '+') return power();
    if (t.op === '(') {
      const v = expr();
      if (!peek() || peek().op !== ')') throw new Error(')');
      i++;
      return v;
    }
    if (t.n === undefined) throw new Error('num');
    let v = t.n;
    if (peek() && peek().op === '%') { i++; v /= 100; }
    return v;
  }
  function power() {
    const b = primary();
    if (peek() && peek().op === '^') { i++; return b ** power(); }
    return b;
  }
  function term() {
    let v = power();
    while (peek() && (peek().op === '*' || peek().op === '/')) {
      const op = toks[i++].op;
      const r = power();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function expr() {
    let v = term();
    while (peek() && (peek().op === '+' || peek().op === '-')) {
      const op = toks[i++].op;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  try {
    const v = expr();
    if (i !== toks.length || !Number.isFinite(v)) return null;
    return Math.round(v * 1e10) / 1e10;
  } catch {
    return null;
  }
}

function fmtNum(v) {
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 10 }).replace(/ /g, ' ');
}

// items: [{ title, subtitle, kind, keywords?, boost? }] → отсортированные с оценкой.
// usage: { key: count } — что выбирали раньше, поднимается выше.
function rank(query, items, usage = {}, limit = 30) {
  const out = [];
  for (const it of items) {
    const s = Math.max(best(query, it.title), it.keywords ? best(query, it.keywords) * 0.9 : 0);
    if (s <= 0) continue;
    const used = usage[it.key] || 0;
    out.push({ ...it, score: s + Math.min(25, used * 5) + (it.boost || 0) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

module.exports = { score, best, swapLayout, calc, fmtNum, rank, norm };
