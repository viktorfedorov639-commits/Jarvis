const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ins = require('../src/modules/disk/insights');
const { scan } = require('../src/modules/disk/scanner');

const DAY = 86400000;
const MB = 1024 * 1024;

test('диск: забытые большие файлы', () => {
  const now = Date.UTC(2026, 10, 15);
  const big = [
    { path: 'D:\\Видео\\old.mkv', size: 900 * MB, mtime: now - 400 * DAY, atime: now - 300 * DAY },
    { path: 'D:\\Видео\\fresh.mkv', size: 800 * MB, mtime: now - 400 * DAY, atime: now - 2 * DAY },
    { path: 'C:\\Program Files\\Game\\data.pak', size: 2000 * MB, mtime: now - 500 * DAY, atime: 0 },
  ];
  const r = ins.forgotten(big, { days: 180, now });
  assert.deepStrictEqual(r.map((f) => f.path), ['C:\\Program Files\\Game\\data.pak', 'D:\\Видео\\old.mkv']);
  assert.strictEqual(r[1].idleDays, 300);
  assert.strictEqual(r[0].app, true);
  assert.strictEqual(r[1].app, false);
});

test('диск: дубликаты — по содержимому, без жёстких ссылок', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-dups-'));
  try {
    const a = Buffer.alloc(300 * 1024, 7);
    const b = Buffer.from(a);
    b[150 * 1024] = 8; // тот же размер, те же края, другая середина
    fs.writeFileSync(path.join(dir, 'a1.bin'), a);
    fs.writeFileSync(path.join(dir, 'a2.bin'), a);
    fs.writeFileSync(path.join(dir, 'b.bin'), b);
    fs.writeFileSync(path.join(dir, 'other.bin'), Buffer.alloc(100 * 1024, 1));
    fs.linkSync(path.join(dir, 'a1.bin'), path.join(dir, 'a1-link.bin'));
    const cands = fs.readdirSync(dir).map((n) => [path.join(dir, n), fs.statSync(path.join(dir, n)).size]);
    const r = ins.findDuplicates(cands);
    assert.strictEqual(r.total, 1, JSON.stringify(r.groups));
    const names = r.groups[0].files.map((f) => path.basename(f.path)).sort();
    assert.strictEqual(names.length, 2);
    assert.ok(names.includes('a2.bin'));
    assert.ok(!names.includes('b.bin'));
    assert.strictEqual(r.wasted, a.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('диск: сканер собирает кандидатов в дубликаты и большие файлы', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-scan-'));
  try {
    fs.writeFileSync(path.join(dir, 'small.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'big.bin'), Buffer.alloc(2 * MB));
    const r = scan(dir);
    assert.deepStrictEqual(r.dupCands.map(([p]) => path.basename(p)), ['big.bin']);
    assert.strictEqual(r.big.length, 0); // меньше 50 МБ
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('диск: точки свободного места и прогноз', () => {
  const GB = 1024 * MB;
  const t0 = Date.UTC(2026, 10, 1, 12);
  const hist = {};
  ins.record(hist, 'C:\\', { ts: t0, free: 100 * GB, size: 500 * GB });
  ins.record(hist, 'C:\\', { ts: t0 + 3600000, free: 99 * GB, size: 500 * GB }); // тот же день — перезапись
  assert.strictEqual(hist['C:\\'].length, 1);
  assert.strictEqual(hist['C:\\'][0].free, 99 * GB);
  assert.strictEqual(ins.forecast(hist['C:\\'], { now: t0 }).status, 'collecting');

  for (let i = 1; i <= 9; i++) ins.record(hist, 'C:\\', { ts: t0 + i * DAY, free: (99 - 2 * i) * GB, size: 500 * GB });
  const f = ins.forecast(hist['C:\\'], { now: t0 + 9 * DAY });
  assert.strictEqual(f.status, 'shrinking');
  assert.ok(Math.abs(f.perDay + 2 * GB) < 0.01 * GB, String(f.perDay)); // первая точка сдвинута на час
  assert.strictEqual(f.days, 40); // 81 ГБ / 2 ГБ в день
  assert.strictEqual(f.free, 81 * GB);

  const flat = {};
  for (let i = 0; i < 6; i++) ins.record(flat, 'D:\\', { ts: t0 + i * DAY, free: 50 * GB + (i % 2) * 10 * MB, size: 1000 * GB });
  assert.strictEqual(ins.forecast(flat['D:\\'], { now: t0 + 5 * DAY }).status, 'stable');

  // Старше 180 дней — выбрасывается.
  ins.record(hist, 'C:\\', { ts: t0 + 200 * DAY, free: 10 * GB, size: 500 * GB });
  assert.strictEqual(hist['C:\\'].length, 1);
});
