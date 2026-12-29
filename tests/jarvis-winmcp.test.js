// Windows-MCP в Jarvis: клиент stdio MCP, Snapshot всегда без скриншота,
// опасные инструменты отключены, действие wmc уходит в сервер.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { clipboard: {}, shell: {} } : orig.call(this, r, ...a); };
const winmcp = require('../src/modules/jarvis/winmcp');
const actions = require('../src/modules/jarvis/actions');

test('Windows-MCP: без установленного сервера статус и понятная ошибка', async () => {
  winmcp.init({ server: false });
  assert.strictEqual(winmcp.status().installed, false);
  const r = await winmcp.callTool('Snapshot', {});
  assert.strictEqual(r.ok, false);
  assert.match(r.text, /не установлен/i);
});

test('Windows-MCP: Snapshot всегда без скриншота, опасные инструменты не в списке', async () => {
  const a = winmcp.sanitizeArgs('Snapshot', { use_vision: true, save_path: 'C:\\x.png', width_reference_line: 100, use_dom: true });
  assert.strictEqual(a.use_vision, false);
  assert.strictEqual(a.save_path, undefined);
  assert.strictEqual(a.width_reference_line, undefined);
  assert.strictEqual(a.use_dom, true);
  assert.strictEqual(a.use_ui_tree, true);
  for (const bad of ['PowerShell', 'FileSystem', 'Registry', 'Process', 'Screenshot']) {
    assert.ok(!winmcp.TOOLS.has(bad), bad + ' не должен быть доступен');
  }
  assert.ok(winmcp.EXCLUDED.includes('Screenshot') && winmcp.EXCLUDED.includes('PowerShell'));
  assert.strictEqual(winmcp.sanitizeArgs('Wait', { duration: 999 }).duration, 30);
});

test('Windows-MCP: extractText разворачивает JSON-массив строк и обычный текст', () => {
  assert.strictEqual(winmcp.extractText({ content: [{ type: 'text', text: '["a\\nb","c"]' }] }), 'a\nb\nc');
  assert.strictEqual(winmcp.extractText({ content: [{ type: 'text', text: 'просто текст' }] }), 'просто текст');
  assert.strictEqual(winmcp.extractText({ content: [{ type: 'image', data: 'xxx' }] }), '');
});

test('Windows-MCP: stdio-клиент здоровается, вызывает инструменты и фильтрует аргументы', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-wmc-'));
  const script = path.join(tmp, 'fake-mcp.js');
  fs.writeFileSync(script, `
let buf = '';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } });
    else if (m.method === 'tools/call') {
      const text = m.params.name === 'Snapshot' ? JSON.stringify(['ARGS:' + JSON.stringify(m.params.arguments)]) : 'plain ok';
      send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } });
    }
  }
});
`, 'utf8');
  winmcp.init({ server: { file: process.execPath, args: [script], label: 'fake' } });
  try {
    const r = await winmcp.callTool('Snapshot', { use_vision: true, save_path: 'C:\\x.png', use_dom: true });
    assert.strictEqual(r.ok, true);
    assert.match(r.text, /^ARGS:/);
    const sent = JSON.parse(r.text.slice(5));
    assert.strictEqual(sent.use_vision, false);
    assert.strictEqual(sent.use_dom, true);
    assert.strictEqual(sent.save_path, undefined);
    const click = await winmcp.callTool('Click', { label: 5 });
    assert.deepStrictEqual([click.ok, click.text], [true, 'plain ok']);
    const blocked = await winmcp.callTool('PowerShell', { command: 'whoami' });
    assert.strictEqual(blocked.ok, false);
    assert.match(blocked.text, /отключён/i);
    assert.strictEqual(winmcp.status().running, true);
  } finally {
    winmcp.stop();
  }
  assert.strictEqual(winmcp.status().running, false);
});

test('Jarvis: действие wmc вызывает Windows-MCP и считается агентским без снимка', async () => {
  const calls = [];
  const fake = { callTool: async (tool, args) => { calls.push([tool, args]); return { ok: true, text: 'UI Tree:\n[#1] кнопка "OK"' }; } };
  const r = await actions.run({ type: 'wmc', tool: 'Snapshot', args: { use_dom: true } }, { winmcp: fake });
  assert.deepStrictEqual([r.ok, r.report, r.text], [true, true, 'UI Tree:\n[#1] кнопка "OK"']);
  assert.deepStrictEqual(calls, [['Snapshot', { use_dom: true }]]);
  assert.ok(actions.AGENT.has('wmc'));
  assert.ok(!actions.PIXEL.has('wmc'));
});
