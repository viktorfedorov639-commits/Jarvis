// OmniRoute в списке нейросетей Jarvis: локальный шлюз, ключ необязателен, запросы — напрямую на 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { session: {} } : orig.call(this, r, ...a); };
const providers = require('../src/modules/jarvis/providers');

test('OmniRoute: в каталоге, модель auto, ключ необязателен', () => {
  const c = providers.catalog().find((x) => x.id === 'omniroute');
  assert.ok(c, 'есть в каталоге');
  assert.deepStrictEqual([c.model, c.optionalKey, c.noKey], ['auto', true, false]);
});

test('OmniRoute: запрос без ключа уходит на шлюз; с ключом — с заголовком Bearer', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization || '', model: JSON.parse(body).model });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'работает' } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const p = providers.PROVIDERS ? providers.PROVIDERS.omniroute : null;
  const base = p ? p.base : null;
  try {
    if (p) p.base = `http://127.0.0.1:${srv.address().port}/v1`;
    const a = await providers.chat('omniroute', { key: '', model: 'auto', system: 's', messages: [{ role: 'user', content: 'hi' }] });
    assert.match(JSON.stringify(a), /работает/);
    await providers.chat('omniroute', { key: 'omni-key', model: 'auto', system: 's', messages: [{ role: 'user', content: 'hi' }] });
    assert.deepStrictEqual(seen.map((x) => [x.url, x.auth, x.model]), [['/v1/chat/completions', '', 'auto'], ['/v1/chat/completions', 'Bearer omni-key', 'auto']]);
  } finally {
    if (p) p.base = base;
    srv.close();
  }
});
