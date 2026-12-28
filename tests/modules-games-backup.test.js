// Новые модули: Моменты (перенос роликов, лимит, страж диска), игра запущена?, монитор железа,
// журнал боёв, обновления winget, резервные копии с версиями.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) {
  return r === 'electron' ? { shell: {}, Notification: class { static isSupported() { return false; } }, BrowserWindow: class {}, screen: {}, globalShortcut: {} } : orig.call(this, r, ...a);
};

const moments = require('../src/modules/moments/logic');
const gamewatch = require('../src/main/gamewatch');
const hw = require('../src/modules/hwmon/logic');
const battles = require('../src/modules/battles/logic');
const updates = require('../src/modules/updates/main');
const snap = require('../src/modules/backup/snapshot');
const tempclean = require('../src/modules/disk/tempclean');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const GB = 1024 ** 3;

test('Моменты: готов ли ролик, путь назначения, лимит, предупреждение о месте', () => {
  const old = Date.now() - 5 * 60000;
  assert.ok(moments.ready('a.mp4', { size: 5, mtimeMs: old }));
  assert.ok(!moments.ready('a.mp4', { size: 5, mtimeMs: Date.now() - 10000 }), 'ещё пишется');
  assert.ok(!moments.ready('a.tmp', { size: 5, mtimeMs: old }));
  assert.ok(!moments.ready('a.mp4', { size: 0, mtimeMs: old }));
  const taken = new Set([path.join('E:', 'H', 'War Thunder', 'x.mp4'), path.join('E:', 'H', 'War Thunder', 'x (1).mp4')]);
  assert.strictEqual(moments.destFor(path.join('C:', 'T', 'Highlights'), path.join('C:', 'T', 'Highlights', 'War Thunder', 'x.mp4'), path.join('E:', 'H'), (p) => taken.has(p)), path.join('E:', 'H', 'War Thunder', 'x (2).mp4'));
  assert.throws(() => moments.destFor(path.join('C:', 'T'), path.join('C:', 'Other', 'x.mp4'), 'E:', () => false), /вне папки/);
  const clips = [{ rel: 'a', size: 4 * GB, mtime: 1 }, { rel: 'b', size: 4 * GB, mtime: 2 }, { rel: 'c', size: 4 * GB, mtime: 3 }];
  assert.deepStrictEqual(moments.overLimit(clips, 8 * GB).map((c) => c.rel), ['a']);
  assert.deepStrictEqual(moments.overLimit(clips, 8 * GB, new Set(['a'])).map((c) => c.rel), ['b'], 'избранное не трогается');
  let st = { warned: false };
  st = moments.guardStep(st, 5 * GB, 10);
  assert.deepStrictEqual(st, { alert: true, warned: true });
  assert.strictEqual(moments.guardStep(st, 4 * GB, 10).alert, false, 'не повторять');
  assert.deepStrictEqual(moments.guardStep(st, 12 * GB, 10), { alert: false, warned: false });
});

test('Очистка временных файлов не трогает ролики NVIDIA', async () => {
  const d = tmp('dp-temp-');
  fs.mkdirSync(path.join(d, 'Highlights', 'War Thunder'), { recursive: true });
  const clip = path.join(d, 'Highlights', 'War Thunder', 'old.mp4');
  const junk = path.join(d, 'junk.log');
  fs.writeFileSync(clip, 'video');
  fs.writeFileSync(junk, 'x');
  const past = new Date(Date.now() - 5 * 86400000);
  fs.utimesSync(clip, past, past);
  fs.utimesSync(junk, past, past);
  await tempclean.clean(d);
  assert.ok(fs.existsSync(clip), 'ролик цел');
  assert.ok(!fs.existsSync(junk), 'мусор удалён');
});

test('Игра запущена: aces.exe в списке процессов', () => {
  assert.deepStrictEqual(gamewatch.findGame([['explorer.exe', '10'], ['aces.exe', '4242', 'Console']]), { exe: 'aces.exe', name: 'War Thunder', pid: 4242 });
  assert.strictEqual(gamewatch.findGame([['launcher.exe', '1']]), null);
});

test('Монитор железа: nvidia-smi, загрузка процессора, предупреждения', () => {
  assert.deepStrictEqual(hw.parseGpu('NVIDIA GeForce RTX 4060, 37, 55, 1200, 8188, 45.12, 2610, 30'),
    { name: 'NVIDIA GeForce RTX 4060', util: 37, temp: 55, memUsed: 1200, memTotal: 8188, power: 45.12, clock: 2610, fan: 30 });
  assert.strictEqual(hw.parseGpu('RTX, 1, 2, 3, 4, [N/A], 5, [N/A]').power, null);
  assert.strictEqual(hw.parseGpu(''), null);
  const c = (u, i) => ({ times: { user: u, nice: 0, sys: 0, idle: i, irq: 0 } });
  assert.strictEqual(hw.cpuLoad([c(0, 0), c(0, 0)], [c(75, 25), c(25, 75)]), 50);
  let s = {};
  let r = hw.alertStep(s, 't', 85, 83);
  assert.ok(r.alert);
  r = hw.alertStep(r.state, 't', 86, 83);
  assert.ok(!r.alert, 'один раз');
  r = hw.alertStep(r.state, 't', 70, 83);
  assert.ok(hw.alertStep(r.state, 't', 84, 83).alert, 'после остывания — снова');
});

test('Журнал боёв: уничтожения и гибели по нику, теги полков, сводка по технике', () => {
  assert.deepStrictEqual(battles.classify('=TAG= Leyzyy (Су-27) сбил Enemy (F-15A)', 'Leyzyy'), { kill: true, death: false, vehicle: 'Су-27' });
  assert.deepStrictEqual(battles.classify('Enemy (F-15A) shot down Leyzyy (Su-27)', 'leyzyy'), { kill: false, death: true, vehicle: 'Su-27' });
  assert.deepStrictEqual(battles.classify('LeyzyyFan (T-80B) уничтожил Other (M1)', 'Leyzyy'), { kill: false, death: false, vehicle: '' }, 'похожий ник — не мой');
  assert.strictEqual(battles.classify('Leyzyy (Су-27) сбил X (Y)', '').kill, false, 'без ника не считаем');
  const day = 86400000;
  const now = Date.now();
  const list = [
    { start: now - 1000, end: now, vehicles: ['su_27'], kills: 3, deaths: 1, killsBy: { su_27: 3 }, deathsBy: { su_27: 1 } },
    { start: now - 3000, end: now - 2000, vehicles: ['su_27', 'mig_29'], kills: 2, deaths: 2, killsBy: { su_27: 1, mig_29: 1 }, deathsBy: { su_27: 1, mig_29: 1 } },
    { start: now - 10 * day, end: now - 10 * day + 1000, vehicles: ['t_80b'], kills: 5, deaths: 0, killsBy: { t_80b: 5 }, deathsBy: {} },
  ];
  const w = battles.summary(list, { since: now - 7 * day });
  assert.deepStrictEqual([w.total.battles, w.total.kills, w.total.deaths], [2, 5, 3]);
  assert.deepStrictEqual(w.vehicles.find((v) => v.vehicle === 'su_27'), { vehicle: 'su_27', battles: 2, kills: 4, deaths: 2, ms: 1500 });
  assert.strictEqual(battles.summary(list, { vehicle: 'T_80' }).total.kills, 5);
});

test('Обновления: таблица winget разбирается по столбцам (русские имена, «< версия»)', () => {
  const out = [
    '   - \r   \\ \rName                       Id                  Version     Available   Source',
    '--------------------------------------------------------------------------------------',
    'Git                        Git.Git             2.56.0      2.56.0.4    winget',
    'Happ - Proxy Utility 4.3.0 Happ.Happ           < 4.5.2     4.7.2       winget',
    'Терминал Windows           Microsoft.WindowsTerminal 1.24 1.25       winget',
    '2 upgrades available.',
    '',
  ].join('\r\n');
  const rows = updates._test.parseTable(out);
  assert.deepStrictEqual(rows.slice(0, 2).map((r) => [r.name, r.id, r.version, r.available]), [['Git', 'Git.Git', '2.56.0', '2.56.0.4'], ['Happ - Proxy Utility 4.3.0', 'Happ.Happ', '< 4.5.2', '4.7.2']]);
  assert.deepStrictEqual(updates._test.parseTable('Нет доступных обновлений.'), []);
});

test('Резервные копии: версии, неизменённое — жёсткой ссылкой, изменённое — копией, старые версии удаляются', async () => {
  const src = tmp('dp-bk-src-');
  const dst = tmp('dp-bk-dst-');
  fs.mkdirSync(path.join(src, 'sub'));
  fs.mkdirSync(path.join(src, 'bin'));
  fs.writeFileSync(path.join(src, 'a.txt'), 'AAA');
  fs.writeFileSync(path.join(src, 'sub', 'b.txt'), 'BBB');
  fs.writeFileSync(path.join(src, 'bin', 'big.bin'), 'skip me');
  const r1 = await snap.snapshot(src, dst, { exclude: ['bin'], now: new Date(2026, 10, 1, 10, 0, 0) });
  assert.deepStrictEqual([r1.copied, r1.linked, r1.failed], [2, 0, 0]);
  assert.ok(!fs.existsSync(path.join(dst, r1.name, 'bin')), 'исключённая папка не копируется');
  fs.writeFileSync(path.join(src, 'a.txt'), 'AAA changed');
  const r2 = await snap.snapshot(src, dst, { exclude: ['bin'], now: new Date(2026, 10, 2, 10, 0, 0) });
  assert.deepStrictEqual([r2.copied, r2.linked], [1, 1]);
  assert.strictEqual(fs.readFileSync(path.join(dst, r1.name, 'a.txt'), 'utf8'), 'AAA', 'старая версия не изменилась');
  assert.strictEqual(fs.readFileSync(path.join(dst, r2.name, 'a.txt'), 'utf8'), 'AAA changed');
  assert.strictEqual(fs.statSync(path.join(dst, r2.name, 'sub', 'b.txt')).nlink, 2, 'жёсткая ссылка на прошлую версию');
  await snap.snapshot(src, dst, { now: new Date(2026, 10, 3, 10, 0, 0) });
  const dropped = await snap.prune(dst, 2);
  assert.deepStrictEqual(dropped, [r1.name]);
  assert.strictEqual(fs.readFileSync(path.join(dst, r2.name, 'sub', 'b.txt'), 'utf8'), 'BBB', 'данные живы после удаления старой версии');
  // Один файл как источник (config.blk)
  const one = path.join(src, 'config.blk');
  fs.writeFileSync(one, 'cfg');
  const r4 = await snap.snapshot(one, path.join(dst, 'cfg'), {});
  assert.ok(fs.existsSync(path.join(dst, 'cfg', r4.name, 'config.blk')));
});
