// Данные самой игры (датамайн) для Jarvis: полные ТТХ ракет, снарядов, пушек и «рентген» техники.
// Фикстуры — обрезанные настоящие файлы игры (R-73, Т-80Б, 2А46М-1, строки локализации).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dm = require('../src/modules/jarvis/wt/datamine');
const fmt = require('../src/modules/jarvis/wt/dm-format');

const FX = path.join(__dirname, 'fixtures', 'datamine');
const GD = 'aces.vromfs.bin_u/gamedata/';
const FILES = {
  [GD + 'weapons/rocketguns/su_r_73.blkx']: 'su_r_73.blkx',
  [GD + 'units/tankmodels/ussr_t_80b.blkx']: 'ussr_t_80b.blkx',
  [GD + 'weapons/groundmodels_weapons/125mm_2a46_2_user_cannon.blkx']: '125mm_2a46_2_user_cannon.blkx',
  'lang.vromfs.bin_u/lang/units_weaponry.csv': 'units_weaponry.csv',
};

let sha = 'aaa111';
const requests = [];
function fakeFetch() {
  return async (url) => {
    requests.push(url);
    if (url.includes('api.github.com')) return { ok: true, status: 200, json: async () => ({ sha, commit: { message: '2.61.0.11', committer: { date: '2026-11-11T18:58:27Z' } } }) };
    const rel = url.replace('https://raw.githubusercontent.com/gszabi99/War-Thunder-Datamine/master/', '');
    const f = FILES[rel];
    if (!f) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => fs.readFileSync(path.join(FX, f), 'utf8') };
  };
}

const realFetch = global.fetch;
test.before(() => {
  global.fetch = fakeFetch();
  dm.init(fs.mkdtempSync(path.join(os.tmpdir(), 'dp-dm-')));
});
test.after(() => { global.fetch = realFetch; });

test('датамайн: названия из локализации игры — английские, русские и полные', async () => {
  await dm.head({ force: true });
  await dm.loadNames();
  for (const q of ['R-73', 'Р-73', 'r73', 'R-73 air-to-air missiles', 'Управляемая ракета воздух-воздух Р-73']) {
    assert.ok(dm.matchIds(q).some((id) => id === 'su_r_73'), q);
  }
  assert.strictEqual(dm.matchIds('3БМ42')[0], '125mm_3bm42');
  assert.strictEqual(dm.matchIds('3BM42')[0], '125mm_3bm42');
  assert.deepStrictEqual(dm.parseCsvLine('"a";"b ""c""";;"d"'), ['a', 'b "c"', '', 'd']);
});

test('датамайн: ракета R-73 — ГСН, двигатель, взрыватель, таблицы пуска; шум убран', async () => {
  const t = await dm.weapon('R-73');
  for (const re of [/Управляемая ракета воздух-воздух Р-73 \(id: su_r_73\)/, /поле зрения, °: 4\.5/, /обзор\), °: 75/, /скорость слежения, °\/с: 60/,
    /заднюю полусферу.*: 11000/, /всеракурсная дальность захвата, м: 3400/, /Время работы двигателя, с: 4\.8/, /Макс\. перегрузка, G: 60/,
    /Макс\. скорость, М: 2\.5/, /Неконтактный взрыватель: да/, /Масса ВВ, кг: 3\.75/, /высота 1000 м/, /Коэффициент сопротивления: 0\.015/,
    /ВСЕ ОСТАЛЬНЫЕ ПАРАМЕТРЫ/, /версия 2\.61\.0\.11/]) assert.match(t, re);
  assert.doesNotMatch(t, /sound|Effect|mesh =|guidanceSfx|pid0/i);
});

test('датамайн: снаряд 3БМ42 — бронепробитие по дистанциям; без техники снаряд не ищется', async () => {
  const t = await dm.weapon('3БМ42', 'ussr_t_80b');
  assert.match(t, /3БМ42 \(id: 125mm_3bm42\) — снаряд пушки/);
  assert.match(t, /Бронепробитие \(по нормали\), мм: 10 м — 457; 100 м — 454; 500 м — 445; 1000 м — 431/);
  assert.match(t, /Начальная скорость, м\/с: 1700/);
  assert.match(await dm.weapon('3БМ42'), /укажи технику/);
});

test('датамайн: рентген Т-80Б — броня, композит, двигатель, экипаж, пушка и снаряды', async () => {
  const t = await dm.xray('ussr_t_80b', 'all');
  for (const re of [/== БРОНЯ ==/, /superstructure front: 60 мм/, /Комбинированная броня/, /composite armor turret 01: слои/,
    /двигатель: 1100 л\.с\./, /gasturbine/, /gunner: роль tank_gunner/, /вертикаль \[-5,15\]/, /автомат заряжания/,
    /стабилизатор: горизонт вертикаль/, /3БМ42 \(apds_fs_tungsten_caliber_fins_tank\): 4\.85 кг, 1700 м\/с/, /пробитие струёй 440 мм/,
    /≈ 6 с между выстрелами/, /== МОДУЛИ/]) assert.match(t, re);
  const armor = await dm.xray('ussr_t_80b', 'armor');
  assert.match(armor, /== БРОНЯ ==/);
  assert.doesNotMatch(armor, /== ВООРУЖЕНИЕ ==/);
  assert.match(await dm.xray('no_such_tank'), /нет техники/);
});

test('датамайн: кэш — без повторных загрузок; новый патч (другой sha) — перекачивает', async () => {
  requests.length = 0;
  await dm.weapon('R-73');
  assert.ok(!requests.some((u) => u.includes('su_r_73.blkx')), 'из кэша');
  sha = 'bbb222';
  const h = await dm.head({ force: true });
  assert.strictEqual(h.changed, true);
  requests.length = 0;
  await dm.weapon('R-73');
  assert.ok(requests.some((u) => u.includes('su_r_73.blkx')), 'после патча — заново');
  assert.ok(dm.status().files > 0);
});

test('датамайн: безопасность путей и id', async () => {
  for (const bad of ['../x', '..\\x', 'a/../../b', '/etc/passwd', 'C:\\x', 'a b']) assert.throws(() => dm.safeRel(bad), bad);
  await assert.rejects(dm.vehicle('../evil'), /Некорректный id/);
  await assert.rejects(dm.vehicle('a/b'), /Некорректный id/);
});

test('датамайн: формат — шум отсекается, малые значения не теряются', () => {
  assert.ok(fmt.NOISE.test('rocket.explosionEffect') && fmt.NOISE.test('sound_path') && fmt.NOISE.test('rocket.mesh'));
  assert.ok(!fmt.NOISE.test('rocket.guidance.opticalSeeker.fov') && !fmt.NOISE.test('rocket.massEnd'));
  assert.match(fmt.penetration({ armorpower: { a: [431, 1000], b: [457, 10] } }), /10 м — 457; 1000 м — 431/);
  assert.strictEqual(fmt.penetration({}), '');
});
