// Очистка временных файлов: удаляет только старые, свежие и папки с ними сохраняет.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { measure, clean, DAY } = require('../src/modules/disk/tempclean');

test('tempclean: старые удаляются, свежие остаются', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-clean-'));
  const old = (Date.now() - 3 * DAY) / 1000;
  const mk = (rel, size, aged) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.alloc(size));
    if (aged) fs.utimesSync(p, old, old);
  };
  mk('a.tmp', 1000, true);
  mk('sub/deep/b.log', 2000, true);
  mk('keep/fresh.txt', 500, false);
  mk('keep/old.txt', 300, true);

  const m = await measure(dir);
  assert.deepStrictEqual(m, { bytes: 3300, files: 3, recentBytes: 500, recentFiles: 1 });

  const r = await clean(dir);
  assert.deepStrictEqual(r, { freed: 3300, deleted: 3, failed: 0 });
  assert.ok(fs.existsSync(path.join(dir, 'keep', 'fresh.txt')));
  assert.ok(!fs.existsSync(path.join(dir, 'sub')), 'пустые папки удалены');
  assert.ok(!fs.existsSync(path.join(dir, 'a.tmp')));
  fs.rmSync(dir, { recursive: true, force: true });
});
