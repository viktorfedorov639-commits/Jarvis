// DeepSeek и свой OpenAI-совместимый API в Jarvis: интернет-поиск, отключение размышлений,
// учёт токенов (usage) и баланс DeepSeek.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const orig = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { session: {} } : orig.call(this, r, ...a); };
const providers = require('../src/modules/jarvis/providers');
const usage = require('../src/modules/jarvis/usage');
const store = require('../src/main/store');

function server(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const out = handler(req, body);
        res.statusCode = out.status || 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(out.json));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

test('DeepSeek: deepseek-flash идёт без размышлений, с серверным поиском и отдаёт usage', async () => {
  const seen = [];
  const { srv, base } = await server((req, body) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
    return {
      json: {
        choices: [{ message: { content: 'ответ модели' } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 20 },
      },
    };
  });
  try {
    const got = [];
    const text = await providers.chat('deepseek', {
      key: 'sk-test', model: 'deepseek-flash', system: 'система', base,
      messages: [{ role: 'user', content: 'привет' }],
      onUsage: (u) => got.push(u),
    });
    assert.strictEqual(text, 'ответ модели');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].url, '/chat/completions');
    assert.strictEqual(seen[0].auth, 'Bearer sk-test');
    assert.strictEqual(seen[0].body.model, 'deepseek-flash');
    assert.deepStrictEqual(seen[0].body.thinking, { type: 'disabled' });
    assert.deepStrictEqual(seen[0].body.tools, [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]);
    assert.strictEqual(seen[0].body.messages[0].role, 'system');
    assert.strictEqual(seen[0].body.messages[0].content, 'система');
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].provider, 'deepseek');
    assert.strictEqual(got[0].model, 'deepseek-flash');
    assert.strictEqual(got[0].usage.total_tokens, 150);

    // Перевод/проверка связи: поиск не объявляем; старые модели и pro — без thinking и без веб-инструментов.
    seen.length = 0;
    await providers.chat('deepseek', { key: 'k', model: 'deepseek-flash', system: 's', messages: [{ role: 'user', content: 'x' }], base, webSearch: false });
    await providers.chat('deepseek', { key: 'k', model: 'deepseek-chat', system: 's', messages: [{ role: 'user', content: 'x' }], base });
    await providers.chat('deepseek', { key: 'k', model: 'deepseek-v4-pro', system: 's', messages: [{ role: 'user', content: 'x' }], base });
    assert.strictEqual(seen[0].body.tools, undefined);
    assert.deepStrictEqual(seen[0].body.thinking, { type: 'disabled' });
    assert.strictEqual(seen[1].body.tools, undefined);
    assert.strictEqual(seen[1].body.thinking, undefined);
    assert.strictEqual(seen[2].body.tools, undefined);
    assert.deepStrictEqual(seen[2].body.thinking, { type: 'disabled' });
  } finally { srv.close(); }
});

test('Свой API (custom): Base URL из настроек, проверка адреса и модели', async () => {
  const seen = [];
  const { srv, base } = await server((req, body) => {
    seen.push({ url: req.url, body: JSON.parse(body || '{}') });
    return { json: { choices: [{ message: { content: 'шлюз ответил' } }] } };
  });
  try {
    const text = await providers.chat('custom', {
      key: 'key-gw', model: 'deepseek-flash', system: 's', base: `${base}/v1/`,
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.strictEqual(text, 'шлюз ответил');
    assert.strictEqual(seen[0].url, '/v1/chat/completions');
    assert.strictEqual(seen[0].body.model, 'deepseek-flash');
    assert.strictEqual(seen[0].body.thinking, undefined);
    assert.strictEqual(seen[0].body.tools, undefined);

    await assert.rejects(() => providers.chat('custom', { key: 'k', model: 'm', system: 's', messages: [{ role: 'user', content: 'x' }] }), /Не указан адрес API/);
    await assert.rejects(() => providers.chat('custom', { key: 'k', model: 'm', system: 's', base: 'ftp://bad', messages: [{ role: 'user', content: 'x' }] }), /http:\/\//);
    await assert.rejects(() => providers.chat('custom', { key: 'k', model: '', system: 's', base, messages: [{ role: 'user', content: 'x' }] }), /Не указана модель/);
    const c = providers.catalog().find((x) => x.id === 'custom');
    assert.ok(c && c.needBase === true, 'custom есть в каталоге с признаком needBase');
  } finally { srv.close(); }
});

test('Баланс DeepSeek: GET /user/balance (корень без /v1)', async () => {
  const seen = [];
  const { srv, base } = await server((req) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    return { json: { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.34', granted_balance: '0.00', topped_up_balance: '12.34' }] } };
  });
  try {
    const b = await providers.balance('deepseek', { key: 'sk-bal', base: `${base}/v1` });
    assert.deepStrictEqual(seen, [{ url: '/user/balance', auth: 'Bearer sk-bal' }]);
    assert.deepStrictEqual(b, { available: true, infos: [{ currency: 'USD', total: 12.34, granted: 0, toppedUp: 12.34 }] });
    assert.strictEqual(await providers.balance('openai', { key: 'k' }), null);
  } finally { srv.close(); }
});

test('Учёт токенов: сегодня/месяц, рубли по 1 ₽ за 1 млн, отсутствие usage и сохранение', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-usage-'));
  try {
    store.init(tmp);
    usage.init(store);
    const t = Date.now();
    usage.record('deepseek', 'deepseek-flash', {
      prompt_tokens: 11362, completion_tokens: 420, total_tokens: 11782,
      prompt_cache_hit_tokens: 8000, prompt_cache_miss_tokens: 3362,
      server_tool_use: { web_search_requests: 2 },
    }, t);
    usage.record('deepseek', 'deepseek-flash', null, t); // шлюз не вернул usage
    const s = usage.summary();
    assert.strictEqual(s.today.requests, 2);
    assert.strictEqual(s.today.noUsage, 1);
    assert.strictEqual(s.today.prompt, 11362);
    assert.strictEqual(s.today.completion, 420);
    assert.strictEqual(s.today.total, 11782);
    assert.strictEqual(s.today.cacheHit, 8000);
    assert.strictEqual(s.today.cacheMiss, 3362);
    assert.strictEqual(s.today.searches, 2);
    assert.strictEqual(s.today.rub, 0.011782);
    assert.strictEqual(s.month.total, 11782);
    assert.strictEqual(s.total.total, 11782);
    assert.strictEqual(s.last.noUsage, true);
    assert.strictEqual(s.rate, 1);

    usage.flush();
    usage.init(store); // читаем с диска
    const again = usage.summary();
    assert.strictEqual(again.total.total, 11782);
    assert.strictEqual(again.today.cacheHit, 8000);

    // Anthropic-формат usage и токены размышлений.
    assert.deepStrictEqual(usage.normalize({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 40 }), {
      prompt: 100, completion: 50, total: 150, cacheHit: 40, cacheMiss: 60, reasoning: 0, searches: 0, fetches: 0,
    });
    assert.strictEqual(usage.normalize({ prompt_tokens: 10, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 7 } }).reasoning, 7);
    assert.strictEqual(usage.normalize(null), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
