// Тесты интеграции Jarvis с War Thunder: разбор вики и новостей, поиск техники, сокращение истории.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { norm, dice, toText } = require('../src/modules/jarvis/wt/html');
const wiki = require('../src/modules/jarvis/wt/wiki');
const news = require('../src/modules/jarvis/wt/news');
const brain = require('../src/modules/jarvis/brain');

const UNIT_HTML = `<html><body><div class="game-unit_nation"> Ground Vehicles </div><h1 class="game-unit_name">IS-6</h1>
<div class="game-unit_card-info"><div><div class="game-unit_card-info_value">V</div><div class="game-unit_card-info_title">Rank</div></div>
<div class="game-unit_br-item"><div class="mode">AB</div><div class="value">7.7</div></div>
<div class="game-unit_br-item"><div class="mode">RB</div><div class="value">7.7</div></div>
<div class="game-unit_br-item"><div class="mode">SB</div><div class="value">8.0</div></div><div>Battle rating</div>
<div><div class="text-truncate">USSR</div><div>Research country</div></div>
<div><div>Heavy tank</div><div>Main role</div></div>
<div><div class="text-truncate">Premium vehicle</div><div>Status</div></div></div>
<button>Compare</button><div>General information</div><p>The IS-6 &quot;Object 253&quot; was a Soviet heavy tank prototype.</p>
<button class="game-unit_mod" data-feature-popover="&lt;div&gt;&lt;span&gt;Tracks&lt;/span&gt;&lt;/div&gt;&lt;div&gt;Improves mobility.&lt;/div&gt;&lt;div&gt;&lt;span&gt;Research:&lt;/span&gt;&lt;span&gt;2,300&lt;/span&gt;&lt;/div&gt;">Tracks</button>
<button data-feature-popover="&lt;div&gt;&lt;span&gt;BR-471&lt;/span&gt;&lt;/div&gt;&lt;div&gt;Penetration 175 mm&lt;/div&gt;">BR-471</button>
<div>Rating by players</div><div>You must play more than 3 battles</div><div>comments junk</div><div>2.59.0.92</div></body></html>`;

const NEWS_HTML = `<div class="showcase__item widget  "><a class="widget__link" href="/ru/news/100-old-pinned-ru"></a>
<div class="widget__title">Закреплённая</div><div class="widget__comment">Старая</div><ul><li class="widget-meta__item widget-meta__item--right">1 января 2026</li></ul></div>
<div class="showcase__item widget  "><a class="widget__link" href="/ru/news/200-sobytie-ru"></a>
<div class="widget__title">Событие «Mistel 2»</div><div class="widget__comment">Получите &laquo;Папу и сына&raquo;</div><ul><li class="widget-meta__item widget-meta__item--right">26 октября 2026</li></ul></div>`;

test('нормализация названий: кириллица → латиница, без знаков', () => {
  assert.strictEqual(norm('Су-27'), 'su27');
  assert.strictEqual(norm('Т-80Б'), 't80b');
  assert.strictEqual(norm('Leopard 2A6'), 'leopard2a6');
  assert.strictEqual(norm('Леопард 2А6'), 'leopard2a6');
  assert.ok(dice('tigr', 'tiger') > 0.5);
  assert.strictEqual(toText('<p>A&nbsp;&amp;&nbsp;B</p><div>C</div>'), 'A & B\nC');
});

test('разбор страницы техники из вики', () => {
  const { meta, card } = wiki.parseUnit(UNIT_HTML, 'ussr_is_6');
  assert.deepStrictEqual(
    { name: meta.name, kind: meta.kind, rank: meta.rank, br: meta.br, nation: meta.nation, role: meta.role, premium: meta.premium, version: meta.version },
    { name: 'IS-6', kind: 'Ground Vehicles', rank: 'V', br: [7.7, 7.7, 8], nation: 'USSR', role: 'Heavy tank', premium: true, version: '2.59.0.92' },
  );
  assert.match(card, /Object 253/);
  assert.match(card, /Tracks: Improves mobility\.; Research: 2,300/);
  assert.match(card, /BR-471: Penetration 175 mm/);
  assert.doesNotMatch(card, /comments junk/); // хвост страницы с отзывами отрезан
  assert.doesNotMatch(card, /\nCompare\n/);
});

test('поиск техники: по-русски, по id, фильтры по нации и БР', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  wiki.init(tmp);
  const idx = wiki._index();
  const add = (id, name, nation, kind, br, role) => { idx.units[id] = { id, name, nation, kind, br, role, rank: 'VII', fetched: Date.now() }; };
  idx.ids = ['su_27', 'su_27sm', 'ussr_t_80b', 'germ_leopard_2a6', 'us_f_16a', 'us_m2a4'];
  add('su_27', 'Su-27', 'USSR', 'Aviation', [13.3, 13, 13.3], 'Fighter');
  add('su_27sm', 'Su-27SM', 'USSR', 'Aviation', [13.7, 13.7, 13.7], 'Fighter');
  add('ussr_t_80b', 'T-80B', 'USSR', 'Ground Vehicles', [11, 11, 11], 'Medium tank');
  add('germ_leopard_2a6', 'Leopard 2A6', 'Germany', 'Ground Vehicles', [12, 12, 12], 'Medium tank');
  add('us_f_16a', 'F-16A', 'USA', 'Aviation', [12.3, 12.3, 12.3], 'Fighter');
  // us_m2a4 ещё не изучен — находится по id из карты сайта.
  assert.strictEqual(wiki.search('Су-27')[0].id, 'su_27');
  assert.strictEqual(wiki.search('Т-80Б')[0].id, 'ussr_t_80b');
  assert.strictEqual(wiki.search('Леопард 2А6')[0].id, 'germ_leopard_2a6');
  assert.strictEqual(wiki.search('m2a4')[0].id, 'us_m2a4');
  const fighters = wiki.search('', { nation: 'ссср', kind: 'aviation', br_min: 13, br_max: 13.7 });
  assert.deepStrictEqual(fighters.map((x) => x.id).sort(), ['su_27', 'su_27sm']);
  assert.deepStrictEqual(wiki.search('', { kind: 'ground', br_max: 11.3 }).map((x) => x.id), ['ussr_t_80b']);
  assert.strictEqual(wiki.nationKey('Великобритания'), 'great britain');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('новости Gaijin: разбор списка, свежие сверху', () => {
  const items = news.parseList(NEWS_HTML, 'ru');
  assert.strictEqual(items.length, 2);
  assert.deepStrictEqual(items[1], {
    id: 200, title: 'Событие «Mistel 2»', summary: 'Получите «Папу и сына»', date: '26 октября 2026',
    url: 'https://warthunder.com/ru/news/200-sobytie-ru', lang: 'ru',
  });
  return assert.rejects(news.article('https://evil.example.com/ru/news/1'), /warthunder\.com/);
});

test('история диалога: старые длинные сообщения сокращаются', () => {
  const hst = new brain.History(24);
  hst.push('user', 'расскажи про Су-27');
  hst.push('assistant', '{"say":"Секунду"}');
  hst.push('user', 'РЕЗУЛЬТАТЫ: ' + 'x'.repeat(10000));
  for (let i = 0; i < 4; i++) hst.push(i % 2 ? 'user' : 'assistant', 'ok ' + i);
  const msgs = hst.messages();
  assert.ok(msgs[2].content.length < 1700);
  hst.push('user', 'y'.repeat(5000));
  assert.ok(hst.messages().at(-1).content.endsWith('y'.repeat(5000))); // свежее сообщение не сокращается
});
