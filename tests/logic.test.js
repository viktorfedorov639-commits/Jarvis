// Unit-тесты чистой логики модулей: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const history = require('../src/modules/clipboard/history');
const habits = require('../src/modules/habits/logic');
const { categorize } = require('../src/modules/timeline/categories');
const { exeFromCommand, estimate } = require('../src/modules/startup/impact');
const { scan } = require('../src/modules/disk/scanner');
const { merge } = require('../src/main/settings');

test('буфер: дубль поднимается наверх, а не добавляется', () => {
  let items = [];
  history.addItem(items, { id: 'a', hash: '1', ts: 1 });
  history.addItem(items, { id: 'b', hash: '2', ts: 2 });
  const r = history.addItem(items, { id: 'c', hash: '1', ts: 3 });
  assert.strictEqual(r.added, false);
  assert.deepStrictEqual(items.map((i) => i.id), ['a', 'b']);
  assert.strictEqual(items[0].count, 2);
});

test('буфер: мусор и ссылки', () => {
  assert.ok(history.isJunk('   \n'));
  assert.ok(history.isJunk('a', 2));
  assert.ok(!history.isJunk('ok'));
  assert.strictEqual(history.classifyText('https://example.com/x?y=1'), 'link');
  assert.strictEqual(history.classifyText('просто текст'), 'text');
});

test('буфер: очистка не трогает закреплённые', () => {
  const now = 100 * 86400000;
  const items = [
    { id: 'new', ts: now },
    { id: 'pinned-old', ts: 0, pinned: true },
    { id: 'old', ts: 0 },
    { id: 'n2', ts: now },
    { id: 'n3', ts: now },
  ];
  const r = history.cleanup(items, { maxItems: 2, keepDays: 30 }, now);
  assert.deepStrictEqual(r.items.map((i) => i.id), ['new', 'pinned-old', 'n2']);
  assert.deepStrictEqual(r.removed.map((i) => i.id).sort(), ['n3', 'old']);
});

test('буфер: поиск, закреплённые сверху', () => {
  const items = [{ text: 'alpha' }, { text: 'beta', pinned: true }, { text: 'alphabet' }];
  assert.deepStrictEqual(history.search(items, 'alp').map((i) => i.text), ['alpha', 'alphabet']);
  assert.strictEqual(history.search(items, '')[0].text, 'beta');
});

test('привычки: цепочки', () => {
  const t = '2026-03-02';
  assert.strictEqual(habits.addDays('2026-03-01', -1), '2026-02-28');
  assert.strictEqual(habits.currentStreak(['2026-02-28', '2026-03-01', '2026-03-02'], t), 3);
  // сегодня ещё не отмечено — цепочка до вчера сохраняется
  assert.strictEqual(habits.currentStreak(['2026-02-28', '2026-03-01'], t), 2);
  assert.strictEqual(habits.currentStreak(['2026-02-27'], t), 0);
  assert.strictEqual(habits.bestStreak(['2026-01-01', '2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07']), 3);
});

test('привычки: достижения и тепловая карта', () => {
  const created = new Date(2026, 0, 1).getTime();
  const hs = [{ id: 'h1', created }];
  const checks = { h1: ['2026-01-01', '2026-01-02', '2026-01-03'] };
  const ach = habits.achievements(hs, checks, '2026-01-03');
  assert.ok(ach.find((a) => a.id === 'streak3').unlocked);
  assert.ok(!ach.find((a) => a.id === 'streak7').unlocked);
  const map = habits.heatmap(hs, checks, '2026-01-03', 3);
  assert.deepStrictEqual(map.map((d) => d.ratio), [1, 1, 1]);
});

test('таймлайн: категории', () => {
  assert.strictEqual(categorize('chrome.exe', ''), 'browser');
  assert.strictEqual(categorize('code.exe', ''), 'dev');
  assert.strictEqual(categorize('game.exe', 'D:\\Steam\\steamapps\\common\\x\\game.exe'), 'games');
  assert.strictEqual(categorize('chrome.exe', '', { 'chrome.exe': 'office' }), 'office');
  assert.strictEqual(categorize('unknown.exe', ''), 'other');
});

test('автозагрузка: путь к exe из командной строки', () => {
  assert.strictEqual(exeFromCommand('"C:\\Program Files\\App\\a.exe" --min'), 'C:\\Program Files\\App\\a.exe');
  assert.strictEqual(exeFromCommand('C:\\Tools\\b.exe /silent'), 'C:\\Tools\\b.exe');
  assert.strictEqual(estimate({ name: 'Discord', command: 'X:\\nope\\Discord.exe', source: 'registry' }).level, 'high');
  assert.strictEqual(estimate({ name: 'SecurityHealth', command: 'X:\\nope\\SecurityHealthSystray.exe', source: 'registry' }).level, 'low');
});

test('диск: сканер считает размеры и топ файлов', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-scan-'));
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'big.bin'), Buffer.alloc(5000));
  fs.writeFileSync(path.join(dir, 'a', 'b', 'small.txt'), 'hello');
  fs.writeFileSync(path.join(dir, 'root.txt'), Buffer.alloc(100));
  const r = scan(dir);
  assert.strictEqual(r.root.s, 5105);
  assert.strictEqual(r.root.f, 3);
  assert.strictEqual(r.root.c[0].n, 'a');
  assert.strictEqual(r.root.c[0].s, 5005);
  assert.strictEqual(path.basename(r.topFiles[0].path), 'big.bin');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('настройки: глубокое слияние с умолчаниями', () => {
  const m = merge({ a: 1, b: { c: 2, d: 3 }, list: [1] }, { b: { c: 5 }, list: [] });
  assert.deepStrictEqual(m, { a: 1, b: { c: 5, d: 3 }, list: [] });
});

test('буфер: избранное — порядок, сдвиг, открепление', () => {
  const items = [
    { id: 'a', hash: '1', ts: 3, text: 'a' },
    { id: 'b', hash: '2', ts: 2, text: 'b' },
    { id: 'c', hash: '3', ts: 1, text: 'c' },
  ];
  history.setPinned(items, items[2], true); // c — первым
  history.setPinned(items, items[0], true); // a — вторым
  assert.deepStrictEqual(history.favorites(items).map((i) => i.id), ['c', 'a']);
  assert.ok(history.move(items, 'a', -1));
  assert.deepStrictEqual(history.favorites(items).map((i) => i.id), ['a', 'c']);
  assert.ok(!history.move(items, 'a', -1), 'выше первого не сдвигается');
  assert.deepStrictEqual(history.search(items, '').map((i) => i.id), ['a', 'c', 'b']);
  history.setPinned(items, items[0], false);
  assert.strictEqual(items[0].order, undefined);
  history.setPinned(items, items[1], true);
  assert.deepStrictEqual(history.favorites(items).map((i) => i.id), ['c', 'b']);
});

test('буфер: правка текста пересчитывает отпечаток и ловит дубль', () => {
  const items = [
    { id: 'a', hash: history.hashOf('t:x'), text: 'x', type: 'text' },
    { id: 'b', hash: history.hashOf('t:y'), text: 'y', type: 'text' },
  ];
  const r = history.editText(items, items[0], 'https://example.com');
  assert.strictEqual(r.conflict, null);
  assert.strictEqual(items[0].type, 'link');
  assert.strictEqual(items[0].hash, history.hashOf('t:https://example.com'));
  assert.strictEqual(history.editText(items, items[0], 'y').conflict, items[1]);
  assert.throws(() => history.editText(items, items[0], '  '));
  // Поиск находит по названию.
  items[1].title = 'Реквизиты';
  assert.deepStrictEqual(history.search(items, 'реквиз').map((i) => i.id), ['b']);
});
