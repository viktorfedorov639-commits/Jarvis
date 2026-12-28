// Подписки с привязкой к устройствам (Remnawave): DeskPilot шлёт свой x-hwid, а заглушку
// «Вы достигли лимита устройств» объясняет отдельно от «приложение не поддерживается».
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? {} : orig.call(this, r, ...a); };
const core = require('../src/modules/vpn/core');
const links = require('../src/modules/vpn/links');

const stub = (name) => 'vless://00000000-0000-0000-0000-000000000000@0.0.0.0:1?type=tcp&security=none#' + encodeURIComponent(name);

test('заглушка «лимит устройств» распознаётся и объясняется', () => {
  const p = links.parseSubscription(Buffer.from(stub('Вы достигли лимита устройств!')).toString('base64'));
  assert.strictEqual(p.servers.length, 0);
  assert.deepStrictEqual([p.skipped[0].placeholder, p.skipped[0].deviceLimit], [true, true]);
  const q = links.parseSubscription(stub('App not supported'));
  assert.deepStrictEqual([q.skipped[0].placeholder, q.skipped[0].deviceLimit], [true, false]);
});

test('подписка: x-hwid постоянный, сервер видит заголовки устройства', async () => {
  let seen = null;
  const srv = http.createServer((req, res) => {
    seen = req.headers;
    res.end(req.headers['x-hwid'] ? stub('Вы достигли лимита устройств!') : stub('App not supported'));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/sub`;
    await assert.rejects(core.fetchSubscription(url), (e) => e.message === core.DEVICE_LIMIT_HELP);
    assert.match(seen['x-hwid'], /^dp[0-9a-f]{30}$/);
    assert.strictEqual(seen['x-hwid'], core.hwid());
    assert.strictEqual(seen['x-device-os'], 'Windows');
    assert.match(seen['user-agent'], /^DeskPilot\//);
  } finally {
    srv.close();
  }
});
