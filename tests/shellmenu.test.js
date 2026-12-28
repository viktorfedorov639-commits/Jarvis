const test = require('node:test');
const assert = require('node:assert');
const sm = require('../src/main/shellmenu');

test('меню Проводника: разбор командной строки', () => {
  const exe = 'C:\\Users\\U\\AppData\\Local\\Programs\\DeskPilot\\DeskPilot.exe';
  assert.deepStrictEqual(sm.parseArgs([exe, '--send-to-phone', 'D:\\Фото\\a b.jpg']), ['D:\\Фото\\a b.jpg']);
  assert.deepStrictEqual(sm.parseArgs([exe, '--hidden']), null);
  assert.deepStrictEqual(sm.parseArgs([exe, '--allow-file-access', '--send-to-phone', 'C:\\x.apk']), ['C:\\x.apk']);
  assert.strictEqual(sm.commandLine(exe), `"${exe}" --send-to-phone "%1"`);
  assert.ok(sm.KEY.startsWith('HKCU\\'), 'только раздел текущего пользователя');
});

test('меню Проводника: файлы от нескольких запусков собираются в одну пачку', async () => {
  const batches = [];
  const push = sm.batcher((b) => batches.push(b), 50);
  push(['a']);
  push(['b']);
  push(['a']);
  await new Promise((r) => setTimeout(r, 120));
  push(['c']);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepStrictEqual(batches, [['a', 'b'], ['c']]);
});

test('Shift+C в Проводнике: разбор вывода перехватчика', () => {
  const eh = require('../src/main/explorerhook');
  const line = JSON.stringify({ send: ['C:\\Фото\\a.jpg', 'D:\\b.apk'] });
  assert.deepStrictEqual(eh.parseLine(line), { send: ['C:\\Фото\\a.jpg', 'D:\\b.apk'] });
  assert.deepStrictEqual(eh.parseLine('{"ready":true}'), null);
  assert.deepStrictEqual(eh.parseLine('мусор'), null);
  assert.deepStrictEqual(eh.parseLine('{"error":"x"}'), { error: 'x' });
});
