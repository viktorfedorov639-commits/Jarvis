// Скорость сети для оверлея: выбор адаптера, прирост счётчиков, формат.
const test = require('node:test');
const assert = require('node:assert');
const netstat = require('../src/modules/hwmon/netstat');

test('сеть: виртуальные адаптеры не суммируем, берём самый нагруженный физический', () => {
  const list = [
    { name: 'WireGuard Tunnel', rx: 9000, tx: 9000 },
    { name: 'Ethernet', rx: 1000, tx: 500 },
    { name: 'Wi-Fi', rx: 700, tx: 300 },
    { name: 'vEthernet (WSL)', rx: 5000, tx: 5000 },
  ];
  assert.strictEqual(netstat.pickAdapter(list).name, 'Ethernet');
  assert.strictEqual(netstat.pickAdapter([]), null);
  assert.strictEqual(netstat.pickAdapter([{ name: 'VPN', rx: 10, tx: 20 }]).name, 'VPN', 'если физических нет — берём любой');
});

test('сеть: скорость по разнице счётчиков, сброс не даёт минус', () => {
  const prev = { name: 'Ethernet', rx: 1000, tx: 500 };
  const now = { name: 'Ethernet', rx: 3000, tx: 1500 };
  assert.deepStrictEqual(netstat.rate(now, prev, 2000), { down: 1000, up: 500 });
  assert.deepStrictEqual(netstat.rate({ name: 'Ethernet', rx: 10, tx: 10 }, prev, 1000), { down: 0, up: 0 });
  assert.deepStrictEqual(netstat.rate(now, prev, 0), { down: 0, up: 0 });
  assert.deepStrictEqual(netstat.rate({ ...now, name: 'Wi-Fi' }, prev, 1000), { down: 0, up: 0 }, 'смена адаптера');
});

test('сеть: компактный формат скорости', () => {
  assert.strictEqual(netstat.fmtSpeed(0), '0 КБ/с');
  assert.strictEqual(netstat.fmtSpeed(512), '1 КБ/с');
  assert.strictEqual(netstat.fmtSpeed(1536), '2 КБ/с');
  assert.strictEqual(netstat.fmtSpeed(5 * 1024 ** 2), '5.0 МБ/с');
  assert.strictEqual(netstat.fmtSpeed(50 * 1024 ** 2), '50 МБ/с');
});
