// agent-desktop в Jarvis: установка с проверкой SHA-256, дерево для нейросети, проверка ref,
// действия ui_* без автоматического снимка экрана.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { clipboard: {}, shell: {} } : orig.call(this, r, ...a); };
const uia = require('../src/modules/jarvis/uia');
const actions = require('../src/modules/jarvis/actions');
const setup = require('../src/modules/jarvis/setup');

const ASSET = 'agent-desktop-v1.2.0-x86_64-pc-windows-msvc.tar.gz';

function fakeRelease(archive, sum) {
  return async (url) => {
    if (url.includes('/releases/latest')) {
      return { ok: true, json: async () => ({ tag_name: 'v1.2.0', assets: [
        { name: 'agent-desktop-ffi-v1.2.0-x86_64-pc-windows-msvc.zip', browser_download_url: 'x://ffi' },
        { name: ASSET, browser_download_url: 'x://archive' },
        { name: 'checksums.txt', browser_download_url: 'x://sums' },
      ] }) };
    }
    if (url === 'x://sums') return { ok: true, text: async () => `${sum}  ${ASSET}\nffff  other.zip\n` };
    throw new Error('unexpected ' + url);
  };
}

test('agent-desktop: установка из релиза, сумма сверяется, битый архив отвергается', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-uia-'));
  const src = path.join(tmp, 'src', 'agent-desktop-v1.2.0');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'agent-desktop.exe'), 'MZ fake');
  const archive = path.join(tmp, ASSET);
  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-czf', archive, '-C', path.join(tmp, 'src'), 'agent-desktop-v1.2.0']);
  const good = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const download = async (url, dest) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(archive, dest); };
  const realFetch = global.fetch;
  try {
    uia.init(path.join(tmp, 'bin'));
    assert.deepStrictEqual(uia.status(), { installed: false, version: '', busy: false });
    const r0 = await uia.run(['status']);
    assert.strictEqual(r0.error.code, 'NOT_INSTALLED');

    global.fetch = fakeRelease(archive, 'deadbeef'.repeat(8));
    await assert.rejects(uia.install({ download, unzip: setup.unzip }), /Контрольная сумма/);
    assert.strictEqual(uia.status().installed, false);

    global.fetch = fakeRelease(archive, good);
    const st = await uia.install({ download, unzip: setup.unzip });
    assert.deepStrictEqual([st.installed, st.version], [true, 'v1.2.0']);
    assert.ok(uia.exe().endsWith('agent-desktop.exe'));
  } finally {
    global.fetch = realFetch;
  }
});

test('agent-desktop: дерево окна → компактный текст с ref', () => {
  const lines = uia.formatTree({ role: 'window', name: 'Блокнот', children: [
    { role: 'button', name: 'Сохранить', ref_id: '@s1:e1', states: ['enabled'] },
    { role: 'textfield', value: 'привет', ref_id: '@s1:e2' },
    { role: 'group', name: 'Меню', children_count: 12 },
  ] });
  assert.deepStrictEqual(lines, [
    'window "Блокнот"',
    '  button "Сохранить" [enabled] @s1:e1',
    '  textfield ="привет" @s1:e2',
    '  group "Меню" (+12 внутри)',
  ]);
});

test('agent-desktop: неверный ref и неизвестное действие отклоняются до запуска', async () => {
  assert.match((await uia.act({ ref: '@e8', act: 'click' })).text, /полный ref/);
  assert.match((await uia.act({ ref: '@s1:e1', act: 'format-disk' })).text, /Неизвестное действие/);
});

test('Jarvis: действия ui_* идут в agent-desktop и не требуют снимка экрана', async () => {
  const calls = [];
  const fake = {};
  for (const m of ['windows', 'snapshot', 'find', 'act', 'press', 'launch']) fake[m] = async (a) => { calls.push([m, a]); return { ok: true, text: m + ' ok' }; };
  const env = { uia: fake };
  const r = await actions.run({ type: 'ui_do', ref: '@s1:e3', act: 'click' }, env);
  assert.deepStrictEqual([r.ok, r.report, r.text], [true, true, 'act ok']);
  await actions.run({ type: 'ui_snapshot', app: 'notepad' }, env);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['act', 'snapshot']);
  for (const t of ['ui_windows', 'ui_snapshot', 'ui_find', 'ui_do', 'ui_press', 'ui_launch']) {
    assert.ok(actions.AGENT.has(t), t + ' — действие агента');
    assert.ok(!actions.PIXEL.has(t), t + ' — без автоматического снимка');
  }
  assert.ok(actions.PIXEL.has('click') && actions.PIXEL.has('wait'));
});
