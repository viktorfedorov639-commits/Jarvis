const test = require('node:test');
const assert = require('node:assert');
const report = require('../src/modules/timeline/report');
const { CATEGORIES } = require('../src/modules/timeline/categories');

const H = 3600000;
const M = 60000;
const at = (key, hh, mm = 0) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm).getTime();
};
const seg = (key, h1, h2, exe, cat, title = '') => ({ s: at(key, h1), e: at(key, h2), exe, name: exe.replace('.exe', ''), cat, title });
const empty = (start) => report.weekDays(start).map((date) => ({ date, segments: [] }));

test('отчёт: границы недели — с понедельника', () => {
  assert.strictEqual(report.weekStart('2026-11-15'), '2026-11-09'); // воскресенье → понедельник
  assert.strictEqual(report.weekStart('2026-11-09'), '2026-11-09');
  assert.strictEqual(report.weekStart('2026-11-11'), '2026-11-09');
  assert.deepStrictEqual(report.weekDays('2026-11-09').slice(-1), ['2026-11-15']);
  assert.strictEqual(report.addDays('2026-12-28', 7), '2027-01-04');
});

test('отчёт: итоги, сравнение, сессии, ночь', () => {
  const start = '2026-11-09';
  const days = empty(start);
  days[0].segments.push(seg('2026-11-09', 10, 12, 'code.exe', 'dev'), seg('2026-11-09', 12, 13, 'chrome.exe', 'browser', '(2) YouTube - Google Chrome'));
  days[2].segments.push(seg('2026-11-11', 20, 23, 'aces.exe', 'games'));
  days[3].segments.push(seg('2026-11-12', 1, 2, 'chrome.exe', 'browser', 'YouTube - Google Chrome')); // ночь
  const prev = empty('2026-11-02');
  prev[0].segments.push(seg('2026-11-02', 10, 11, 'code.exe', 'dev'));

  const r = report.build(start, days, prev);
  assert.strictEqual(r.total, 7 * H);
  assert.strictEqual(r.activeDays, 3);
  assert.strictEqual(r.late, 1 * H);
  assert.strictEqual(r.longestSession.ms, 3 * H); // 10–13 без перерыва
  assert.strictEqual(r.longestApp.name, 'aces');
  assert.strictEqual(r.busiest.date, '2026-11-09');
  assert.deepStrictEqual(r.topSites[0], { title: 'YouTube', ms: 2 * H });
  assert.strictEqual(r.topApps.find((a) => a.exe === 'code.exe').prevMs, 1 * H);
  assert.deepStrictEqual(r.catDelta.find((c) => c.cat === 'dev'), { cat: 'dev', ms: 2 * H, prevMs: 1 * H });
  assert.strictEqual(r.prev.total, 1 * H);

  const quick = report.quickInsights(r, CATEGORIES);
  assert.ok(quick[0].includes('7 ч'), quick[0]);
  assert.ok(quick.some((t) => t.includes('больше')), 'есть сравнение с прошлой неделей');
  assert.ok(quick.some((t) => t.includes('Ночью')));

  const msgs = report.prompt(r, CATEGORIES);
  assert.strictEqual(msgs.length, 2);
  assert.ok(msgs[1].content.includes('Разработка: 2 ч / 1 ч'));
  assert.ok(msgs[1].content.includes('«Советы»'));
});

test('отчёт: пустая неделя и ответ модели', () => {
  const r = report.build('2026-11-09', empty('2026-11-09'), empty('2026-11-02'));
  assert.strictEqual(r.total, 0);
  assert.deepStrictEqual(report.quickInsights(r, CATEGORIES), ['За эту неделю записей нет.']);
  assert.strictEqual(report.cleanAnswer('<think>хм</think>\nГлавное\n- раз'), 'Главное\n- раз');
  assert.strictEqual(report.cleanAnswer('рассуждения</think>Ответ'), 'Ответ');
  assert.strictEqual(report.cleanTitle('Почта — Яндекс | Brave'), 'Почта — Яндекс');
  assert.strictEqual(report.lateMs(at('2026-11-12', 4), at('2026-11-12', 6)), H);
  assert.strictEqual(report.fmtDur(90 * M), '1 ч 30 мин');
});
