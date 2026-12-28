// Простые помощники для разбора HTML сайтов War Thunder (без сторонних библиотек).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DeskPilot-Jarvis/1.0';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#039': "'", '#39': "'", mdash: '—', ndash: '–', laquo: '«', raquo: '»', hellip: '…' };

function decode(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z#0-9]+);/gi, (m, n) => (n.toLowerCase() in ENT ? ENT[n.toLowerCase()] : m));
}

function toText(html) {
  return decode(String(html)
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>|<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<(div|p|li|h\d|tr|br|ul|ol|table|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

async function fetchText(url, { timeout = 30000, retries = 2 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.8' }, signal: AbortSignal.timeout(timeout) });
      if (res.status === 404) throw Object.assign(new Error('Страница не найдена: ' + url), { notFound: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
      return await res.text();
    } catch (e) {
      last = e;
      if (e.notFound) throw e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw last;
}

const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

// «Су-27» → «su27», «Т-80Б» → «t80b»: для поиска техники по названию на любом языке.
function norm(s) {
  return String(s || '').toLowerCase().replace(/[а-яё]/g, (c) => CYR[c] ?? c).replace(/[^a-z0-9]/g, '');
}

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    out.set(b, (out.get(b) || 0) + 1);
  }
  return out;
}

// Похожесть строк (коэффициент Дайса по биграммам), 0..1.
function dice(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const x = bigrams(a);
  const y = bigrams(b);
  let inter = 0;
  for (const [k, v] of x) inter += Math.min(v, y.get(k) || 0);
  return (2 * inter) / (a.length - 1 + b.length - 1);
}

module.exports = { UA, decode, toText, fetchText, norm, dice };
