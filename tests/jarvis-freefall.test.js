// Freefall — агент Jarvis для задач внутри запущенных программ: статус, проверки аргументов,
// разбор результата и действие freefall без подмены на agent-desktop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { clipboard: {}, shell: {} } : orig.call(this, r, ...a); };
const freefall = require('../src/modules/jarvis/freefall');
const actions = require('../src/modules/jarvis/actions');

test('Freefall: статус берёт установленный exe или сообщает об отсутствии', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-ff-'));
  freefall.init({ exePath: path.join(tmp, 'missing.exe'), getKey: () => '' });
  assert.deepStrictEqual(freefall.status(), { installed: false, version: '', busy: false, exe: '' });
  freefall.init({ exePath: process.execPath, getKey: () => '' });
  const st = freefall.status();
  assert.strictEqual(st.installed, true);
  assert.strictEqual(st.exe, process.execPath);
});

test('Freefall: runTask проверяет текст, app, установку и ключ DeepSeek до запуска', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-ff-'));
  freefall.init({ exePath: path.join(tmp, 'missing.exe'), getKey: () => 'sk-test' });
  assert.match((await freefall.runTask({ text: '' })).text, /не указан текст/i);
  assert.match((await freefall.runTask({ text: 'x', app: 'notepad' })).text, /не установлен/i);

  freefall.init({ exePath: process.execPath, getKey: () => 'sk-test' });
  assert.match((await freefall.runTask({ text: 'x' })).text, /укажи app/i);
  assert.match((await freefall.runTask({ text: 'x', app: 'bad/app' })).text, /недопустимое имя/i);

  freefall.init({ exePath: process.execPath, getKey: () => '' });
  assert.match((await freefall.runTask({ text: 'x', app: 'notepad' })).text, /нужен ключ DeepSeek/i);
});

test('Freefall: parseOutput считает команды, ошибки и шум запуска', () => {
  const ok = freefall.parseOutput({
    code: 0,
    stdout: [
      'session s_abc with freefall/0.2',
      'brain verified: it is the brain this launch started',
      'hosted services the brain sends screen, text or audio to: DeepSeek (planner)',
      'consent: accepted on an earlier run for these recipients',
      'Freefall is sharing your full screen (display 1) with the brain at ws://127.0.0.1:8795/v1/session until this run ends.',
      'c_000000000001 ok=true ',
      'c_000000000002 ok=true ',
    ].join('\n'),
  });
  assert.strictEqual(ok.ok, true);
  assert.match(ok.text, /команд: 2/);
  assert.ok(!/session s_|sharing your full screen/.test(ok.text));

  const bad = freefall.parseOutput({ code: 0, stdout: 'c_1 ok=true\nc_2 ok=false stale\n' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.text, /Не все команды удались/);
  assert.match(bad.text, /c_2 ok=false/);

  const fail = freefall.parseOutput({ code: 1, stderr: 'brain: fatal error\n' });
  assert.strictEqual(fail.ok, false);
  assert.match(fail.text, /код 1/);
  assert.match(fail.text, /fatal error/);

  const timeout = freefall.parseOutput({ killed: true });
  assert.strictEqual(timeout.ok, false);
  assert.match(timeout.text, /вовремя/);
});

test('Jarvis: действие freefall уходит в агента Freefall и считается агентским', async () => {
  const calls = [];
  const fake = { runTask: async (a) => { calls.push(a); return { ok: true, text: 'Freefall выполнил задачу (команд: 1).' }; } };
  const r = await actions.run({ type: 'freefall', text: 'напечатай привет', app: 'notepad', mode: 'background' }, { freefall: fake });
  assert.deepStrictEqual([r.ok, r.report, r.text], [true, true, 'Freefall выполнил задачу (команд: 1).']);
  assert.deepStrictEqual(calls.map((c) => c.app), ['notepad']);
  assert.ok(actions.AGENT.has('freefall'));
  assert.ok(!actions.PIXEL.has('freefall'));
  for (const old of ['ui_windows', 'ui_snapshot', 'ui_find', 'ui_do', 'ui_press', 'ui_launch']) {
    assert.ok(!actions.AGENT.has(old), old + ' больше не должен поддерживаться');
  }
});
