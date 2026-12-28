const test = require('node:test');
const assert = require('node:assert');
const { cropRect } = require('../src/modules/screentext/logic');
const net = require('../src/modules/network/logic');
const s = require('../src/modules/launcher/search');

test('текст с экрана: выделение → пиксели снимка (масштаб 125%, тянули влево-вверх)', () => {
  const r = cropRect({ x: 400, y: 300, w: -200, h: -100, vw: 1536, vh: 864 }, { width: 1920, height: 1080 });
  assert.deepStrictEqual(r, { x: 250, y: 250, width: 250, height: 125 });
  const edge = cropRect({ x: 1500, y: 800, w: 500, h: 500, vw: 1536, vh: 864 }, { width: 1920, height: 1080 });
  assert.strictEqual(edge.x + edge.width, 1920, 'не выходит за край');
  assert.strictEqual(edge.y + edge.height, 1080);
});

test('сеть: статистика, оценка, разбор адреса', () => {
  const st = net.stats([{ ms: 10 }, { ms: 20 }, { ms: null }, { ms: 30 }]);
  assert.deepStrictEqual({ avg: st.avg, min: st.min, max: st.max, jitter: st.jitter, loss: st.loss, last: st.last }, { avg: 20, min: 10, max: 30, jitter: 10, loss: 25, last: 30 });
  assert.strictEqual(net.stats([]).count, 0);
  assert.strictEqual(net.stats([{ ms: null }]).avg, null);
  assert.strictEqual(net.grade(net.stats([{ ms: 20 }, { ms: 22 }])), 'good');
  assert.strictEqual(net.grade(net.stats([{ ms: 90 }, { ms: 95 }])), 'warn');
  assert.strictEqual(net.grade(net.stats(Array.from({ length: 10 }, (_, i) => ({ ms: i ? 20 : null })))), 'bad'); // 10% потерь
  assert.deepStrictEqual(net.parseTarget('1.1.1.1'), { kind: 'icmp', host: '1.1.1.1', name: '1.1.1.1' });
  assert.deepStrictEqual(net.parseTarget('http://ya.ru'), { kind: 'http', host: 'http://ya.ru/', name: 'ya.ru' });
  assert.throws(() => net.parseTarget('rm -rf /'));
  assert.throws(() => net.parseTarget(''));
});

test('сеть: сводка трассы', () => {
  const rounds = [
    [{ ttl: 1, status: 'TtlExpired', addr: '192.168.1.1' }, { ttl: 2, status: 'TimedOut', addr: '0.0.0.0' }, { ttl: 3, status: 'Success', addr: '8.8.8.8' }, { ttl: 4, status: 'Success', addr: '8.8.8.8' }],
    [{ ttl: 1, status: 'TtlExpired', addr: '192.168.1.1' }, { ttl: 2, status: 'TtlExpired', addr: '10.0.0.1' }, { ttl: 3, status: 'Success', addr: '8.8.8.8' }],
  ];
  const r = net.traceHops(rounds, { '192.168.1.1': [1, 1, 2], '10.0.0.1': [5, null], '8.8.8.8': [20, 22] });
  assert.ok(r.reached);
  assert.deepStrictEqual(r.hops.map((h) => h.addr), ['192.168.1.1', '10.0.0.1', '8.8.8.8']);
  assert.strictEqual(r.hops[1].loss, 50);
  assert.strictEqual(r.hops[2].avg, 21);
});

test('лаунчер: калькулятор без eval', () => {
  assert.strictEqual(s.calc('2+2*3'), 8);
  assert.strictEqual(s.calc('(2+2)*3'), 12);
  assert.strictEqual(s.calc('2^10'), 1024);
  assert.strictEqual(s.calc('1500*15%'), 225);
  assert.strictEqual(s.calc('10/4'), 2.5);
  assert.strictEqual(s.calc('1,5+1,5'), 3);
  assert.strictEqual(s.calc('-3+5'), 2);
  assert.strictEqual(s.calc('7×6'), 42);
  for (const bad of ['steam', '1.1.1.1', '2+', 'process.exit()', '42', '(1+2', '1/0']) assert.strictEqual(s.calc(bad), null, bad);
});

test('лаунчер: оценка совпадений и раскладка', () => {
  assert.ok(s.score('steam', 'Steam') > s.score('steam', 'Steam Support Center'));
  assert.ok(s.score('vsc', 'Visual Studio Code') >= 70, 'аббревиатура');
  assert.ok(s.score('code', 'Visual Studio Code') >= 75, 'начало слова');
  assert.strictEqual(s.score('xyz', 'Steam'), 0);
  assert.strictEqual(s.swapLayout('ыеуфь'), 'steam');
  assert.strictEqual(s.swapLayout('ghbdtn'), 'привет');
  assert.ok(s.best('ыеуфь', 'Steam') > 80, 'неправильная раскладка');
  const r = s.rank('war', [
    { key: 'a', title: 'War Thunder' }, { key: 'b', title: 'Warframe' }, { key: 'c', title: 'Notepad' },
  ], { b: 10 });
  assert.deepStrictEqual(r.map((x) => x.key), ['b', 'a'], 'частое выбранное выше, лишнее отсеяно');
});
