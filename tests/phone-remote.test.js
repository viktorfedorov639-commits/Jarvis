const test = require('node:test');
const assert = require('node:assert');
const remote = require('../src/modules/phone/remote');
const page = require('../src/modules/phone/page');

test('пульт: разбор команд и границы', () => {
  assert.deepStrictEqual(remote.parse({ action: 'volume', level: 150 }), { action: 'volume', level: 100 });
  assert.deepStrictEqual(remote.parse({ action: 'volume', level: -5, muted: 1 }), { action: 'volume', level: 0, muted: true });
  assert.deepStrictEqual(remote.parse({ action: 'shutdown' }), { action: 'shutdown', delay: 30 });
  assert.deepStrictEqual(remote.parse({ action: 'restart', delay: 99999 }), { action: 'restart', delay: 3600 });
  assert.deepStrictEqual(remote.parse({ action: 'shutdown', delay: 'abc' }), { action: 'shutdown', delay: 30 });
  assert.deepStrictEqual(remote.parse({ action: 'type', text: 'привет' }), { action: 'type', text: 'привет', enter: false });
  assert.deepStrictEqual(remote.parse({ action: 'mouse_move', x: 12.6, y: -4, relative: true }), { action: 'mouse_move', x: 13, y: -4, relative: true });
  assert.deepStrictEqual(remote.parse({ action: 'mouse_button', button: 'left', down: true }), { action: 'mouse_button', button: 'left', down: true });
  assert.deepStrictEqual(remote.parse({ action: 'click', x: 100, y: 200, double: true }), { action: 'click', x: 100, y: 200, button: 'left', double: true });
  assert.deepStrictEqual(remote.parse({ action: 'scroll', x: 1, y: 2, amount: 100 }).amount, 20);
  assert.deepStrictEqual(remote.parse({ action: 'keys', keys: 'ctrl+c' }), { action: 'keys', keys: 'ctrl+c' });
  for (const bad of [null, {}, { action: 'format_c' }, { action: 'media', key: 'x' }, { action: 'volume' }, { action: 'mouse_move', x: 'x', y: 1 }, { action: 'mouse_button', button: 'left' }, { action: 'click', x: -1, y: 0 }, { action: 'keys', keys: 'ctrl+c;calc' },
    { action: 'volume', level: 'громко' }, { action: 'type', text: '' }, { action: 'type', text: 'x'.repeat(5001) }]) {
    assert.throws(() => remote.parse(bad), JSON.stringify(bad));
  }
});

test('пульт: команды доходят до помощника Windows', async () => {
  const calls = [];
  remote.init({
    winhelper: {
      mediaKey: async (vk) => calls.push(['key', vk]),
      setVolume: async (v) => { calls.push(['vol', v]); return { level: v.level ?? 10, muted: !!v.muted }; },
      typeText: async (t) => calls.push(['type', t]),
      volume: async () => ({ level: 42, muted: false }),
      foreground: async () => ({ title: 'Окно', desc: 'Блокнот' }),
    },
  });
  await remote.exec(remote.parse({ action: 'media', key: 'play_pause' }));
  assert.deepStrictEqual(await remote.exec(remote.parse({ action: 'volume', level: 33 })), { level: 33, muted: false });
  await remote.exec(remote.parse({ action: 'type', text: 'abc', enter: true }));
  assert.deepStrictEqual(calls, [['key', 0xB3], ['vol', { level: 33, muted: undefined }], ['type', 'abc\n']]);
  const st = await remote.status();
  assert.strictEqual(st.volume.level, 42);
  assert.strictEqual(st.window, 'Блокнот');
  assert.ok(st.cpu >= 0 && st.cpu <= 100 && st.ram > 0 && st.ram <= 100);
  assert.strictEqual(st.pending, null);
  remote._reset();
});

test('пульт: мышь, прокрутка и клавиши доходят до Windows', async () => {
  const calls = [];
  remote.init({
    winhelper: {
      moveMouse: async (...a) => calls.push(['move', ...a]),
      mouseButton: async (...a) => calls.push(['button', ...a]),
      click: async (...a) => calls.push(['click', ...a]),
      scroll: async (...a) => calls.push(['scroll', ...a]),
      keys: async (...a) => calls.push(['keys', ...a]),
    },
  });
  await remote.exec(remote.parse({ action: 'mouse_move', x: 10, y: -5, relative: true }));
  await remote.exec(remote.parse({ action: 'mouse_button', button: 'left', down: true }));
  await remote.exec(remote.parse({ action: 'click', x: 300, y: 200, button: 'right' }));
  await remote.exec(remote.parse({ action: 'scroll', x: 300, y: 200, amount: -2 }));
  await remote.exec(remote.parse({ action: 'keys', keys: 'alt+tab' }));
  assert.deepStrictEqual(calls, [
    ['move', 10, -5, true], ['button', 'left', true], ['click', 300, 200, 'right', false],
    ['scroll', 300, 200, -2], ['keys', 'alt+tab'],
  ]);
  remote._reset();
});

test('пульт: загрузка процессора по разнице замеров', () => {
  remote._reset();
  const t = (idle, user) => [{ times: { user, nice: 0, sys: 0, irq: 0, idle } }];
  remote.cpuPercent(t(100, 100));
  assert.strictEqual(remote.cpuPercent(t(150, 250)), 75); // +50 простоя, +150 работы
  remote._reset();
});

test('страница телефона: скрипт разбирается, есть вкладка пульта', () => {
  const html = page.app();
  assert.ok(html.includes('id="t2"') && html.includes('/api/remote'));
  const js = html.split('<script>')[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(js));
});
