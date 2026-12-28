// Тесты обновления базы War Thunder по патчам: разбор списка изменений, поиск затронутой техники,
// полный цикл проверки (с подменой сети): первая проверка — без загрузок, новый патч — только упомянутая техника.
const test = require('node:test');
const assert = require('node:assert');
const patches = require('../src/modules/jarvis/wt/patches');

const UNITS = {
  hawk: { name: 'Hawk T Mk 1A' },
  hawk_frp: { name: 'Hawk T Mk 1A (FRP)' },
  f102: { name: 'F-102A' },
  f102_late: { name: 'F-102A Late' },
  yak3u: { name: 'Yak-3U' },
  typhoon: { name: 'Typhoon (AESA)' },
  su27: { name: 'Su-27' },
  su27sm: { name: 'Su-27SM' },
  ho: { name: 'Ho' },
};

const PATCH_TEXT = `Battle Ratings
F-16A MLU (China) : BR in Air Simulator Battles has been reduced from 14.0 to 13.7.
Hawk T Mk 1A, Hawk T Mk 1A (FRP) — BR in all Air Battles modes has been reduced from 7.7 to 7.3.
N1K2-J , Yak-3U — BR in Ground Realistic Battles has been reduced from 6.7 to 6.3.
Aircraft
F-102A (all variants) — a limitation on the concurrent use of AIM-26B and FFAR has been added.
How the planes behave now.`;

test('затронутая техника: точные названия, «all variants», без ложных совпадений', () => {
  const ids = patches.affected(PATCH_TEXT + '\nTyphoon (AESA),14.7,15.0', UNITS).sort();
  assert.deepStrictEqual(ids, ['f102', 'f102_late', 'hawk', 'hawk_frp', 'typhoon', 'yak3u']);
  // Su-27 не упомянут, а «Su-27SM» не должен зацепить «Su-27» и наоборот.
  assert.deepStrictEqual(patches.affected('Su-27SM: flight model updated', UNITS), ['su27sm']);
  // Слишком короткие названия (Ho) не ищутся — иначе ложные срабатывания на каждом слове.
  assert.deepStrictEqual(patches.affected('Ho ho ho', UNITS), []);
});

test('сравнение версий игры', () => {
  assert.ok(patches.verCmp('2.59.0.92', '2.59.0.100') < 0);
  assert.ok(patches.verCmp('2.61.0.1', '2.59.0.92') > 0);
  assert.strictEqual(patches.verCmp('2.59.0.92', '2.59.0.92'), 0);
});

const item = (id, title, date) => `<div class="showcase__item widget  "><a class="widget__link" href="/en/game/changelog/current/${id}"></a>
<div class="widget__content"><div class="widget__title">${title}</div><div class="widget__comment">text</div>
<ul class="widget__meta widget-meta"><li class="widget-meta__item widget-meta__item--right">${date}</li></ul></div></div>`;

test('разбор списка патчей', () => {
  const list = patches.parseList(item(1914, 'Server Update 30.10.2026', '30 October 2026') + item(1913, 'Update 2.59.0.92', '29 October 2026'));
  assert.deepStrictEqual(list.map((p) => [p.id, p.version, p.date]), [[1913, '2.59.0.92', '29 October 2026'], [1914, '', '30 October 2026']]);
  assert.strictEqual(list[1].url, 'https://warthunder.com/en/game/changelog/current/1914');
});

test('цикл проверки: базовая линия, новый патч, повторная проверка', async () => {
  const pages = {
    list: item(1913, 'Update 2.59.0.92', '29 October 2026'),
  };
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    let body = '';
    if (u === patches.LIST) body = pages.list;
    else if (u.endsWith('/1915')) body = `<div class="content__title">Update 2.59.0.95</div><p>${PATCH_TEXT}</p><p>Patch notes reflect only key changes</p>`;
    else return new Response('nf', { status: 404 });
    return new Response(body, { status: 200 });
  };
  const idx = { units: Object.fromEntries(Object.entries(UNITS).map(([id, u]) => [id, { ...u, fetched: 0, version: '2.59.0.92' }])), ids: [] };
  const calls = { refetch: [], addNew: 0, save: 0 };
  const wiki = {
    _index: () => idx,
    save: () => { calls.save++; },
    addNew: async () => { calls.addNew++; return []; },
    refetch: async (ids) => {
      calls.refetch.push([...ids].sort());
      for (const id of ids) idx.units[id].fetched = t;
      return { done: ids.length, errors: 0 };
    },
  };
  let t = 1_000_000_000_000;
  try {
    // 1. Первая проверка: всё, что уже есть в списке, считается учтённым — ничего не качаем.
    const r1 = await patches.check(wiki, { now: t });
    assert.strictEqual(r1.baseline, true);
    assert.deepStrictEqual(calls.refetch, []);
    // 2. Ничего нового — ничего не качаем.
    t += 3600000;
    await patches.check(wiki, { now: t });
    assert.deepStrictEqual(calls.refetch, []);
    assert.strictEqual(calls.addNew, 0);
    // 3. Вышел патч — перекачиваем только упомянутую технику и проверяем новую.
    pages.list += item(1915, 'Update 2.59.0.95', '6 November 2026');
    t += 3600000;
    const r3 = await patches.check(wiki, { now: t });
    assert.deepStrictEqual(r3.patches, [{ title: 'Update 2.59.0.95', units: 5 }]);
    assert.deepStrictEqual(calls.refetch, [['f102', 'f102_late', 'hawk', 'hawk_frp', 'yak3u']]);
    assert.strictEqual(calls.addNew, 1);
    // 4. Через 20+ часов — одна повторная проверка (вики могла обновиться позже патча).
    for (const id of calls.refetch[0]) idx.units[id].version = '2.59.0.95';
    t += 21 * 3600000;
    const r4 = await patches.check(wiki, { now: t });
    assert.strictEqual(r4.rechecked.length, 5);
    assert.strictEqual(patches.status(wiki).pending, 0);
    // 5. Дальше — тишина: ни одной лишней загрузки.
    t += 21 * 3600000;
    await patches.check(wiki, { now: t });
    assert.strictEqual(calls.refetch.length, 2);
  } finally {
    global.fetch = realFetch;
  }
});
