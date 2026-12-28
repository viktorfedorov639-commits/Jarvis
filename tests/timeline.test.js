// Запись таймлайна с подставным активным окном (без Electron).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../src/main/store');
const settings = require('../src/main/settings');
const timeline = require('../src/modules/timeline/main');

test('таймлайн: пишет окна, учитывает простой и исключения', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-tl-'));
  store.init(dir);
  settings.load();
  let fg = { hwnd: 1, title: 'Документ', path: 'C:\\Apps\\code.exe', desc: 'VS Code', idleMs: 0 };
  const ctx = { store, settings, winhelper: { foreground: async () => fg }, emit() {} };

  await timeline.start(ctx);
  await new Promise((r) => setTimeout(r, 50));
  fg = { ...fg, idleMs: 10 * 60000 }; // простой — не записывается
  await new Promise((r) => setTimeout(r, 2100));
  settings.update({ timeline: { ...settings.get().timeline, exclusions: ['secret.exe'] } });
  fg = { hwnd: 2, title: 'tajna', path: 'C:\\x\\secret.exe', desc: '', idleMs: 0 };
  await new Promise((r) => setTimeout(r, 2100));
  await timeline.stop();

  const day = timeline.api.getDay();
  const raw = store.readJSON(path.join(dir, 'timeline', `${day.date}.json`), { segments: [] });
  assert.strictEqual(raw.segments.length, 1);
  assert.strictEqual(raw.segments[0].exe, 'code.exe');
  assert.strictEqual(raw.segments[0].name, 'VS Code');
  assert.ok(!JSON.stringify(raw).includes('secret'));
  assert.strictEqual(timeline.api.getStatus().mode, 'excluded');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('таймлайн: при старте удаляет дневные файлы старше 30 дней', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-tl-'));
  store.init(dir);
  settings.load();
  const tl = path.join(dir, 'timeline');
  fs.mkdirSync(tl, { recursive: true });
  const key = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const old = key(Date.now() - 45 * 86400000);
  const fresh = key(Date.now() - 2 * 86400000);
  fs.writeFileSync(path.join(tl, `${old}.json`), '{"segments":[]}');
  fs.writeFileSync(path.join(tl, `${fresh}.json`), '{"segments":[]}');
  fs.writeFileSync(path.join(tl, 'отчёт.json'), '{}');
  const ctx = { store, settings, winhelper: { foreground: async () => ({ hwnd: 1, title: 'x', path: 'C:\\x\\a.exe', desc: 'A', idleMs: 0 }) }, emit() {} };

  await timeline.start(ctx);
  await timeline.stop();

  assert.ok(!fs.existsSync(path.join(tl, `${old}.json`)), 'старый день удалён');
  assert.ok(fs.existsSync(path.join(tl, `${fresh}.json`)), 'свежий день оставлен');
  assert.ok(fs.existsSync(path.join(tl, 'отчёт.json')), 'посторонние файлы не тронуты');
  fs.rmSync(dir, { recursive: true, force: true });
});
