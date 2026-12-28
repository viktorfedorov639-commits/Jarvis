// Новости и события с официального сайта War Thunder (warthunder.com): список, поиск, текст статьи.
const { decode, toText, fetchText } = require('./html');

const SITE = 'https://warthunder.com';
const CACHE_MS = 20 * 60000;
const cache = new Map(); // url → { ts, items }

function parseList(html, lang) {
  const items = [];
  for (const block of html.split('showcase__item widget').slice(1)) {
    const href = (block.match(/class="widget__link"\s+href="([^"]+)"/) || [])[1];
    if (!href || !/\/news\/\d+/.test(href)) continue;
    const title = toText((block.match(/class="widget__title"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '');
    const summary = toText((block.match(/class="widget__comment"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '');
    const metas = [...block.matchAll(/class="widget-meta__item[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => toText(m[1])).filter(Boolean);
    const id = +(href.match(/\/news\/(\d+)/) || [])[1];
    items.push({ id, title: decode(title), summary: decode(summary), date: metas[metas.length - 1] || '', url: new URL(href, SITE).toString(), lang });
  }
  return items;
}

async function page(lang, n) {
  const url = `${SITE}/${lang}/news/${n > 1 ? `?page=${n}` : ''}`;
  const c = cache.get(url);
  if (c && Date.now() - c.ts < CACHE_MS) return c.items;
  const items = parseList(await fetchText(url), lang);
  cache.set(url, { ts: Date.now(), items });
  return items;
}

async function latest({ lang = 'ru', pages = 1 } = {}) {
  const out = [];
  for (let n = 1; n <= Math.max(1, Math.min(10, pages)); n++) out.push(...(await page(lang, n)));
  const seen = new Set();
  // На первой странице сверху бывают закреплённые старые новости — сортируем по свежести.
  return out.filter((x) => !seen.has(x.id) && seen.add(x.id)).sort((a, b) => b.id - a.id);
}

// Поиск по заголовкам и анонсам последних страниц новостей (по умолчанию ~90 новостей).
async function find(query = '', { lang = 'ru', pages = 5, limit = 12 } = {}) {
  const items = await latest({ lang, pages: query ? pages : 1 });
  const words = String(query).toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((w) => w.length >= 3);
  if (!words.length) return items.slice(0, limit);
  const stem = (w) => (w.length > 5 ? w.slice(0, w.length - 2) : w); // «событие» ~ «события»
  return items
    .map((x) => {
      const t = `${x.title} ${x.summary}`.toLowerCase();
      return { x, s: words.reduce((a, w) => a + (t.includes(stem(w)) ? 1 : 0), 0) };
    })
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || b.x.id - a.x.id)
    .slice(0, limit)
    .map((r) => r.x);
}

async function article(url, limit = 12000) {
  const u = new URL(String(url));
  if (u.hostname !== 'warthunder.com' || !/^\/(ru|en|de|fr|pl|cs|es|it|zh|ja|ko|pt|tr|uk)\/(news\/\d+|game\/changelog\/current\/\d+)/.test(u.pathname)) {
    throw new Error('Можно открывать только новости и патчи warthunder.com');
  }
  const html = await fetchText(u.toString());
  const a = html.indexOf('content__title');
  let b = html.indexOf('article-also');
  if (b < 0) b = html.indexOf('Patch notes reflect only');
  const text = toText(html.slice(a > 0 ? a - 50 : 0, b > a ? b : undefined)).replace(/^[^>]*>/, '');
  return `${text.slice(0, limit)}${text.length > limit ? '\n…(статья сокращена)' : ''}\nИсточник: ${u}`;
}

module.exports = { SITE, parseList, latest, find, article };
