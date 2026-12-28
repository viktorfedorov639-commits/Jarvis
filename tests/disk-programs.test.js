// Анализ неиспользуемых программ: фильтр системного, типовой мусор, давность запуска.
const test = require('node:test');
const assert = require('node:assert');
const prog = require('../src/modules/disk/programs');

const DAY = 86400000;
const GB = 1024 ** 3;
const now = Date.UTC(2026, 10, 20);

test('программы: системное не предлагаем, мусор помечаем, давность считаем', () => {
  const entries = [
    { name: 'Microsoft Visual C++ 2022 Redistributable', publisher: 'Microsoft', sizeKb: 30000, location: 'C:\\Program Files\\VC' },
    { name: 'WildTangent Games', publisher: 'WildTangent', sizeKb: 500000, location: 'C:\\Program Files\\WT' },
    { name: 'Candy Crush Saga', publisher: 'king.com', sizeKb: 200000, location: '' },
    { name: 'Some Big Game', publisher: 'Game Studio', sizeKb: 20 * 1024 * 1024, location: 'C:\\Program Files\\BigGame' }, // ~20 ГБ
    { name: 'Tiny Tool', publisher: 'Dev', sizeKb: 2000, location: 'C:\\Program Files\\Tiny' },
    { name: 'Hidden System', publisher: 'X', sizeKb: 999999, system: true, location: 'C:\\Program Files\\Hidden' },
  ];
  const lastRun = { 'c:\\program files\\biggame': now - 400 * DAY };
  const r = prog.analyze(entries, { lastRun, now });
  const byName = Object.fromEntries(r.programs.map((p) => [p.name, p]));

  assert.strictEqual(byName['Microsoft Visual C++ 2022 Redistributable'], undefined, 'рантаймы не предлагаем');
  assert.strictEqual(byName['Hidden System'], undefined, 'SystemComponent не предлагаем');
  assert.ok(byName['WildTangent Games'].reasons[0].includes('WildTangent'), 'пометка типового мусора');
  assert.ok(byName['Candy Crush Saga'], 'казуалка-плитка в списке');
  assert.ok(byName['Some Big Game'].reasons.some((x) => x.includes('не запускалась')), 'давность по UserAssist');
  assert.ok(byName['Some Big Game'].reasons.some((x) => x.includes('ГБ')), 'большой размер — причина');
  assert.strictEqual(byName['Tiny Tool'], undefined, 'маленькая и без сигналов — пропускаем');
  assert.strictEqual(r.scanned, 6);
  assert.strictEqual(r.skipped, 3, 'без сигналов тоже не предлагаем');
});

test('программы: UWP-запуски сопоставляем по имени, осторожность с вендорами', () => {
  const entries = [
    { name: 'Windows Feedback Hub', publisher: 'Microsoft Corporation', sizeKb: 10000, location: '' },
    { name: 'NVIDIA GeForce Experience', publisher: 'NVIDIA Corporation', sizeKb: 1000000, location: 'C:\\Program Files\\NVIDIA' },
  ];
  const appRuns = { 'microsoft.windowsfeedbackhub': now - 500 * DAY };
  const folderMtime = { 'c:\\program files\\nvidia': now - 200 * DAY };
  const r = prog.analyze(entries, { appRuns, folderMtime, now });
  const hub = r.programs.find((p) => p.name === 'Windows Feedback Hub');
  const nv = r.programs.find((p) => p.name === 'NVIDIA GeForce Experience');
  assert.ok(hub && hub.idleDays >= 499, 'UWP-запуск найден по имени');
  assert.ok(nv && nv.caution, 'вендорное ПО — только с пометкой «осторожно»');
  assert.ok(nv.reasons.some((x) => x.includes('мес')));
});

test('программы: даты установки из реестра', () => {
  assert.strictEqual(prog.normDate('20261002'), Date.UTC(2026, 9, 2));
  assert.strictEqual(prog.normDate('2026-10-02'), Date.UTC(2026, 9, 2));
  assert.strictEqual(prog.normDate(''), null);
  assert.strictEqual(prog.normDate('blah'), null);
});
