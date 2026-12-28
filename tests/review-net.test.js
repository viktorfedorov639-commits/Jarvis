// Ревью сетевых правок: сервер обмена с телефоном, мост Riff, заглушки подписок VPN, снятие системного прокси.
// Только 127.0.0.1 и свои порты (не 47900 / 47831 настоящего приложения). Electron подменён.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

const PHONE_PORT = 47984;
const RIFF_PORT = 47983;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-revnet-'));
const downloads = path.join(root, 'dl');
fs.mkdirSync(downloads);
const inboxPath = path.join(downloads, 'DeskPilot');
let clipText = '';
const electron = {
  app: { getPath: () => downloads },
  clipboard: { readText: async () => clipText, writeText: async (t) => { clipText = t; } },
  dialog: {}, shell: {}, Notification: class { static isSupported() { return false; } },
  BrowserWindow: class {}, screen: {}, globalShortcut: {},
  Tray: class {}, Menu: {}, nativeImage: {},
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};

// Перехватываем http.createServer, чтобы добраться до объекта сервера (requestTimeout).
const servers = [];
const origCreate = http.createServer;
http.createServer = function (...a) { const s = origCreate.apply(this, a); servers.push(s); return s; };

let uncaught = 0;
const onUncaught = () => { uncaught++; };
process.on('uncaughtException', onUncaught);

function makeCtx(settings, counter) {
  const S = settings;
  return {
    settings: {
      get: () => S,
      update(p) { if (counter) counter.n++; for (const [k, v] of Object.entries(p)) S[k] = { ...S[k], ...v }; return S; },
    },
    emit() {}, showMain() {},
  };
}

// Низкоуровневый запрос (можно задать Host/Origin).
function raw(port, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { Connection: 'close', ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tree = (dir) => {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tree(p)); else out.push(p);
  }
  return out;
};

// ───────────────────────── 1. Телефон ─────────────────────────

test('телефон: блокировка подбора, настройки не переписываются на каждый запрос', async () => {
  const phone = require('../src/modules/phone/main');
  const auth = require('../src/modules/phone/auth');
  const S = { phone: { enabled: true, port: PHONE_PORT, pin: '246810', qrKey: 'k'.repeat(48), devices: [], fails: 0, lockedUntil: 0 } };
  const counter = { n: 0 };
  await phone.start(makeCtx(S, counter));
  await sleep(200);
  const login = (pin) => raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: JSON.stringify({ pin, name: 'T' }) });
  try {
    // сервер задан на requestTimeout = 0
    const srv = servers.find((s) => s.listening && s.address().port === PHONE_PORT);
    assert.ok(srv, 'сервер телефона найден');
    assert.strictEqual(srv.requestTimeout, 0, 'requestTimeout должен быть 0');

    const base = counter.n; // start() мог писать pin/qrKey — не считаем
    for (let i = 0; i < auth.MAX_FAILS - 1; i++) assert.strictEqual((await login('000000')).status, 403);
    assert.strictEqual(counter.n - base, auth.MAX_FAILS - 1, 'неверные PIN до блокировки считаются и сохраняются');
    assert.strictEqual(S.phone.fails, auth.MAX_FAILS - 1);
    assert.strictEqual((await login('000000')).status, 403); // 10-й → блокировка
    assert.ok(S.phone.lockedUntil > Date.now());
    const afterLock = counter.n;
    for (let i = 0; i < 30; i++) {
      const r = await login(i % 2 ? '000000' : '246810'); // и неверный, и верный PIN при блокировке
      assert.strictEqual(r.status, 403);
      assert.match(JSON.parse(r.body).error, /подождите/);
    }
    assert.strictEqual(counter.n, afterLock, 'при блокировке настройки не пишутся');
    assert.strictEqual(S.phone.devices.length, 0, 'за время блокировки устройства не добавлены');
    // блокировка истекла → верный PIN работает
    S.phone.lockedUntil = Date.now() - 1;
    const ok = await login('246810');
    assert.strictEqual(ok.status, 200);
    assert.match(String(ok.headers['set-cookie']), /^dp=[0-9a-f]{48};/);
    assert.strictEqual(S.phone.devices.length, 1);
    assert.strictEqual(S.phone.fails, 0);
    // после истечения неверный PIN снова считается
    const n0 = counter.n;
    await login('111111');
    assert.strictEqual(counter.n, n0 + 1);
    assert.strictEqual(S.phone.fails, 1);
  } finally {
    await phone.stop();
  }
});

test('телефон: загрузка, обрыв, безопасность, лимит устройств, скачивание', async (t) => {
  const phone = require('../src/modules/phone/main');
  const auth = require('../src/modules/phone/auth');
  const S = { phone: { enabled: true, port: PHONE_PORT, pin: '135790', qrKey: 'q'.repeat(48), devices: [], fails: 0, lockedUntil: 0 } };
  await phone.start(makeCtx(S));
  await sleep(200);
  const base = '/api';
  const lg = await raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: JSON.stringify({ pin: '135790', name: 'T' }) });
  assert.strictEqual(lg.status, 200);
  const cookie = lg.headers['set-cookie'][0].split(';')[0];
  const key = cookie.slice(3);
  const H = { cookie };
  const alive = async () => assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: H })).status, 200, 'сервер жив');
  const inboxFiles = () => (fs.existsSync(inboxPath) ? fs.readdirSync(inboxPath) : []);
  try {
    await t.test('обычная загрузка и уникальные имена', async () => {
      const up = (n, b) => raw(PHONE_PORT, { method: 'POST', url: `${base}/upload?name=${encodeURIComponent(n)}`, headers: H, body: b });
      assert.strictEqual((await up('a.txt', 'one')).status, 200);
      assert.strictEqual((await up('a.txt', 'two')).status, 200);
      assert.strictEqual((await up('a.txt', 'three')).status, 200);
      assert.strictEqual(fs.readFileSync(path.join(inboxPath, 'a.txt'), 'utf8'), 'one');
      assert.strictEqual(fs.readFileSync(path.join(inboxPath, 'a (1).txt'), 'utf8'), 'two');
      assert.strictEqual(fs.readFileSync(path.join(inboxPath, 'a (2).txt'), 'utf8'), 'three');
      assert.strictEqual((await up('empty.bin', '')).status, 200);
      assert.strictEqual(fs.statSync(path.join(inboxPath, 'empty.bin')).size, 0);
    });

    await t.test('обрыв загрузки: недокачанного файла нет, сервер жив', async () => {
      for (const name of ['abort1.bin', 'abort2.bin', 'abort3.bin']) {
        await new Promise((resolve) => {
          const s = net.connect(PHONE_PORT, '127.0.0.1', () => {
            s.write(`POST /api/upload?name=${name} HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: 5000000\r\n\r\n`);
            s.write(Buffer.alloc(300000, 1));
            setTimeout(() => { s.destroy(); resolve(); }, 150);
          });
          s.on('error', () => {});
        });
      }
      await sleep(800);
      const left = inboxFiles().filter((f) => f.startsWith('abort'));
      assert.deepStrictEqual(left, [], 'после обрыва остались файлы: ' + left.join(', '));
      await alive();
      // обрыв до первого байта тела
      await new Promise((resolve) => {
        const s = net.connect(PHONE_PORT, '127.0.0.1', () => {
          s.write(`POST /api/upload?name=abort4.bin HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: 100\r\n\r\n`);
          setTimeout(() => { s.destroy(); resolve(); }, 100);
        });
        s.on('error', () => {});
      });
      await sleep(600);
      assert.deepStrictEqual(inboxFiles().filter((f) => f.startsWith('abort')), []);
      assert.strictEqual((await raw(PHONE_PORT, { method: 'POST', url: `${base}/upload?name=after.txt`, headers: H, body: 'ok' })).status, 200);
    });

    await t.test('/api/file: удалённый после раздачи файл и обрыв скачивания', async () => {
      const before = uncaught;
      const f1 = path.join(root, 'gone.txt');
      const f2 = path.join(root, 'big.bin');
      fs.writeFileSync(f1, 'data');
      fs.writeFileSync(f2, Buffer.alloc(40 * 1024 * 1024, 7));
      await phone.api.shareFiles([f1, f2]);
      const files = (await (await raw(PHONE_PORT, { url: '/api/state', headers: H })).body.toString()) && JSON.parse((await raw(PHONE_PORT, { url: '/api/state', headers: H })).body).files;
      const gone = files.find((x) => x.name === 'gone.txt');
      const big = files.find((x) => x.name === 'big.bin');
      fs.rmSync(f1);
      const r = await raw(PHONE_PORT, { url: `${base}/file?id=${gone.id}`, headers: H });
      assert.strictEqual(r.status, 404);
      await alive();
      // обрыв посреди скачивания (несколько раз)
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => {
          const s = net.connect(PHONE_PORT, '127.0.0.1', () => s.write(`GET /api/file?id=${big.id} HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\n\r\n`));
          let got = 0;
          s.on('data', (c) => { got += c.length; if (got > 100000) { s.destroy(); resolve(); } });
          s.on('error', () => resolve());
        });
      }
      await sleep(300);
      await alive();
      // файл удалили посреди раздачи (на Windows может быть занят — тогда rmSync бросит, это не баг сервера)
      const full = await raw(PHONE_PORT, { url: `${base}/file?id=${big.id}`, headers: H });
      assert.strictEqual(full.body.length, 40 * 1024 * 1024);
      assert.strictEqual(uncaught, before, 'необработанные исключения');
      fs.rmSync(f2, { force: true });
    });

    await t.test('без cookie все /api/* кроме login → 401', async () => {
      const routes = [['GET', '/api/state'], ['GET', '/api/clipimage'], ['POST', '/api/text'], ['POST', '/api/upload?name=x'], ['GET', '/api/file?id=1'], ['GET', '/api/file?inline=1&id=1'], ['GET', '/api/unknown'], ['DELETE', '/api/state'], ['PUT', '/api/upload?name=x'], ['GET', '/api/login'], ['GET', '/api/'], ['GET', '/api']];
      for (const [m, u] of routes) {
        const r = await raw(PHONE_PORT, { method: m, url: u, body: m === 'POST' ? '{}' : undefined });
        assert.strictEqual(r.status, 401, `${m} ${u} → ${r.status}`);
      }
      // и с мусорной cookie
      assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: 'dp=' } })).status, 401);
      assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: 'dp=undefined; x=1' } })).status, 401);
    });

    await t.test('неверные ключи в cookie → 401', async () => {
      const bad = {
        'неизвестный (48 hex)': 'a'.repeat(48),
        'короткий': key.slice(0, 47),
        'очень короткий': key.slice(0, 8),
        'верхний регистр': key.toUpperCase(),
        'смешанный регистр': key.slice(0, 47) + key[47].toUpperCase().replace(/[^A-F]/, 'Z'),
        'длинный +1': key + 'a',
        'длинный +100': key + 'a'.repeat(100),
        'с префиксом': 'x' + key,
        'в кавычках': `"${key}"`,
        'нулевой': '0'.repeat(48),
      };
      const accepted = [];
      for (const [what, v] of Object.entries(bad)) {
        const r = await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: 'dp=' + v } });
        if (r.status !== 401) accepted.push(`${what} → ${r.status}`);
      }
      assert.deepStrictEqual(accepted, [], 'приняты неверные cookie (ключ + лишние символы проходит по префиксу из 48 hex)');
      // и верный всё ещё работает; ключ в другом месте списка cookie тоже
      assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: 'a=1; ' + cookie } })).status, 200);
    });

    await t.test('имена загрузки с путями не выходят из папки', async () => {
      const names = ['..\\..\\x1.txt', '../x2.txt', '../../../x3.txt', 'C:\\Windows\\x4.txt', 'C:/Windows/x5.txt', '/etc/x6', '....//x7', 'a:b.txt', 'a\u0000b.txt', 'sub/dir/x8.txt', '..', '.', '', '   ', 'con', 'NUL', 'aux.txt', 'COM1', 'x'.repeat(400) + '.txt', '..%2f..%2fx9.txt', 'trail. ', '<>|?*.txt'];
      const snapshot = () => tree(root).filter((p) => !p.startsWith(inboxPath + path.sep) && !p.includes(path.sep + 'gone') && !/big\.bin$/.test(p));
      const outsideBefore = snapshot();
      for (const n of names) {
        const r = await raw(PHONE_PORT, { method: 'POST', url: `${base}/upload?name=${encodeURIComponent(n)}`, headers: H, body: 'payload-' + n.length }).catch((e) => ({ status: 'ERR ' + e.message }));
        assert.ok(r.status === 200 || r.status === 500, `имя ${JSON.stringify(n)} → ${r.status}`);
      }
      const nameless = await raw(PHONE_PORT, { method: 'POST', url: `${base}/upload`, headers: H, body: 'zz' });
      assert.strictEqual(nameless.status, 200);
      await sleep(300);
      assert.deepStrictEqual(snapshot(), outsideBefore, 'файлы за пределами папки приёма');
      for (const p of tree(inboxPath)) assert.strictEqual(path.dirname(p), inboxPath, 'вложенный путь: ' + p);
      // «con»/«nul» не должны превращаться в устройство: в папке — настоящий файл с содержимым
      for (const dev of ['con', 'NUL', 'aux.txt', 'COM1']) {
        const f = inboxFiles().find((x) => x.toLowerCase().startsWith(dev.toLowerCase().replace(/\..*/, '')));
        assert.ok(f, `файл для имени ${dev} не создан в папке приёма (имя зарезервировано в Windows, данные могли уйти в устройство)`);
      }
      await alive();
    });

    await t.test('огромные JSON-тела не роняют сервер', async () => {
      const huge = JSON.stringify({ text: 'a'.repeat(6 * 1024 * 1024) });
      await raw(PHONE_PORT, { method: 'POST', url: '/api/text', headers: H, body: huge }).catch(() => {});
      await alive();
      await raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: JSON.stringify({ pin: 'x'.repeat(5 * 1024 * 1024) }) }).catch(() => {});
      await alive();
      await raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: '{"pin":' }).catch(() => {});
      await raw(PHONE_PORT, { method: 'POST', url: '/api/text', headers: H, body: 'не json' }).catch(() => {});
      await raw(PHONE_PORT, { method: 'POST', url: '/api/text', headers: H, body: '[1,2' }).catch(() => {});
      await raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: 'null' }).catch(() => {});
      await raw(PHONE_PORT, { method: 'POST', url: '/api/text', headers: H, body: 'null' }).catch(() => {});
      await alive();
      // «умеренно большой» текст (под лимитом) принимается и обрезается до 200 000
      const ok = await raw(PHONE_PORT, { method: 'POST', url: '/api/text', headers: H, body: JSON.stringify({ text: 'b'.repeat(500000) }) }).catch(() => ({ status: 0 }));
      assert.ok([200, 400, 500, 0].includes(ok.status));
      await alive();
    });

    await t.test('список устройств ограничен 20, новейшее входит', async () => {
      const cookies = [];
      for (let i = 0; i < 30; i++) {
        const r = await raw(PHONE_PORT, { url: '/q?k=' + S.phone.qrKey, headers: { 'user-agent': `Mozilla (Phone${i}) x` } });
        assert.strictEqual(r.status, 200);
        cookies.push(r.headers['set-cookie'][0].split(';')[0]);
      }
      assert.strictEqual(S.phone.devices.length, 20);
      assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: cookies[29] } })).status, 200, 'новейшее устройство');
      assert.strictEqual((await raw(PHONE_PORT, { url: '/api/state', headers: { cookie: cookies[0] } })).status, 401, 'самое старое вытеснено');
      // вход по PIN тоже ограничен
      for (let i = 0; i < 25; i++) await raw(PHONE_PORT, { method: 'POST', url: '/api/login', body: JSON.stringify({ pin: '135790' }) });
      assert.ok(S.phone.devices.length <= auth.MAX_FAILS * 2);
      assert.strictEqual(S.phone.devices.length, 20);
    });
  } finally {
    await phone.stop();
  }
});

test('телефон: без сертификата открытый http не поднимается', async () => {
  const phone = require('../src/modules/phone/main');
  const S = { phone: { enabled: true, tls: true, port: PHONE_PORT, pin: '112233', qrKey: 'z'.repeat(48), devices: [], fails: 0, lockedUntil: 0 } };
  // В makeCtx нет winhelper — сертификат создать нечем, значит https не поднять.
  await phone.start(makeCtx(S));
  await sleep(200);
  try {
    const ov = phone.api.overview();
    assert.strictEqual(ov.enabled, false, 'при сбое TLS сервер не должен работать');
    assert.match(ov.error, /HTTPS/);
    await assert.rejects(raw(PHONE_PORT, {}), 'порт закрыт, открытого http нет');
  } finally {
    await phone.stop();
  }
});

// ───────────────────────── 2. Мост Riff ─────────────────────────

test('мост Riff: чужой Origin/Host → 403, очередь не трогается; свои — пропускаются', async () => {
  process.env.DP_RIFF_PORT = String(RIFF_PORT);
  const plugDir = fs.mkdtempSync(path.join(root, 'plug-'));
  process.env.DP_RIFF_PLUGINS_DIR = plugDir;
  const music = require('../src/modules/music/main');
  await music.start(makeCtx({}));
  await sleep(150);
  const R = (url, headers = {}, method = 'GET', body) => raw(RIFF_PORT, { url, method, headers, body });
  try {
    assert.strictEqual((await R('/riff/poll')).status, 200); // плагин «подключился»
    const pending = music.api.control('next');
    const evil = [
      { Origin: 'https://evil.example' },
      { Origin: 'http://evil.example' },
      { Origin: 'http://127.0.0.1.evil.example' },
      { Origin: 'http://localhost.evil.example:5173' },
      { Origin: 'http://localhost@evil.example' },
      { Origin: 'HTTPS://EVIL.EXAMPLE' },
      { Host: `evil.example:${RIFF_PORT}` },
      { Host: 'evil.example' },
      { Host: `127.0.0.1.evil.example:${RIFF_PORT}` },
      { Host: `localhost.evil.example:${RIFF_PORT}` },
      { Host: `127.0.0.1@evil.example` },
      { Host: `[::1]:${RIFF_PORT}` },
      { Host: `192.168.1.5:${RIFF_PORT}` },
      { Host: `127.0.0.1:${RIFF_PORT}`, Origin: 'https://evil.example' },
      { Host: `evil.example:${RIFF_PORT}`, Origin: 'http://127.0.0.1:5173' },
    ];
    for (const h of evil) {
      for (const u of ['/riff/poll', '/riff/state', '/riff/core.js', '/riff/plugin.js']) {
        const r = await R(u, h, u === '/riff/state' ? 'POST' : 'GET', u === '/riff/state' ? JSON.stringify({ track: { title: 'EVIL', artist: 'X' }, playing: true, volume: 1 }) : undefined);
        assert.strictEqual(r.status, 403, `${JSON.stringify(h)} ${u} → ${r.status}`);
        assert.strictEqual(r.body.length, 0);
      }
      assert.strictEqual((await R('/riff/poll', { ...h }, 'OPTIONS')).status, 403);
    }
    assert.strictEqual(music.api.overview().nowPlaying, null, 'nowPlaying подделан');
    // очередь цела: законный опрос получает команду
    const cmd = JSON.parse((await R('/riff/poll')).body);
    assert.strictEqual(cmd.cmd, 'next');
    await R('/riff/state', {}, 'POST', JSON.stringify({ track: { title: 'T', artist: 'A' }, playing: true, done: cmd.id }));
    assert.deepStrictEqual(await pending, { ok: true });
    assert.strictEqual(music.api.overview().nowPlaying.track.title, 'T');

    // разрешённые источники
    const good = [{}, { Origin: 'null' }, { Origin: 'app://riff' }, { Origin: 'file://' }, { Origin: 'http://127.0.0.1:5173' }, { Origin: 'http://localhost:5173' }, { Origin: 'https://localhost' }, { Host: `localhost:${RIFF_PORT}` }, { Host: `LOCALHOST:${RIFF_PORT}` }, { Host: '127.0.0.1' }];
    for (const h of good) {
      for (const u of ['/riff/poll', '/riff/core.js']) {
        const r = await R(u, h);
        assert.strictEqual(r.status, 200, `${JSON.stringify(h)} ${u} → ${r.status}`);
      }
      assert.strictEqual((await R('/riff/state', h, 'POST', '{}')).status, 200);
    }
    assert.strictEqual((await R('/riff/nope')).status, 404);
    // битый JSON состояния не роняет мост
    assert.strictEqual((await R('/riff/state', {}, 'POST', '{{{')).status, 200);
    await R('/riff/state', {}, 'POST', 'x'.repeat(300000)).catch(() => {}); // сервер рвёт соединение при >100 КБ
    assert.strictEqual((await R('/riff/poll')).status, 200);
  } finally {
    await music.stop();
  }
});

test('мост Riff: команда без ответа за 15 с удаляется из очереди', { timeout: 40000 }, async () => {
  process.env.DP_RIFF_PORT = String(RIFF_PORT);
  const music = require('../src/modules/music/main');
  await music.start(makeCtx({}));
  await sleep(150);
  try {
    assert.strictEqual((await raw(RIFF_PORT, { url: '/riff/poll' })).status, 200);
    const pending = music.api.control('play', 'старая команда');
    const res = await pending; // ждём настоящие 15 с
    assert.deepStrictEqual(res, { ok: false, error: 'Riff не ответил' });
    const r = await raw(RIFF_PORT, { url: '/riff/poll' });
    assert.deepStrictEqual(JSON.parse(r.body), {}, 'опоздавшая команда осталась в очереди');
    // а свежая команда после этого доходит как обычно
    const p2 = music.api.control('pause');
    const c2 = JSON.parse((await raw(RIFF_PORT, { url: '/riff/poll' })).body);
    assert.strictEqual(c2.cmd, 'pause');
    await raw(RIFF_PORT, { method: 'POST', url: '/riff/state', body: JSON.stringify({ done: c2.id }) });
    assert.deepStrictEqual(await p2, { ok: true });
  } finally {
    await music.stop();
  }
});

// ───────────────────────── 3. Заглушки подписок ─────────────────────────

const links = require('../src/modules/vpn/links');
const stub = (name) => 'vless://00000000-0000-0000-0000-000000000000@0.0.0.0:1?type=tcp&security=none#' + encodeURIComponent(name);
const real = (name, host = '1.2.3.4') => `vless://5783a3e7-e373-51cd-8642-c83782b807c5@${host}:443?encryption=none&security=tls&sni=${host}&type=tcp#${encodeURIComponent(name)}`;

test('подписка: заглушки пропускаются и классифицируются', () => {
  const cases = [
    ['Вы достигли лимита устройств!', true], ['ВЫ ДОСТИГЛИ ЛИМИТА УСТРОЙСТВ', true], ['Лимит устройств превышен', true],
    ['Device limit reached', true], ['device LIMIT exceeded', true], ['Too many devices', true],
    ['App not supported', false], ['Unsupported app', false], ['Обновите приложение', false], ['Это приложение не поддерживается', false],
  ];
  for (const [name, limit] of cases) {
    const p = links.parseSubscription([stub(name), real('🇩🇪 Germany #1')].join('\n'));
    assert.strictEqual(p.servers.length, 1, `«${name}»: заглушка попала в серверы`);
    assert.strictEqual(p.skipped.length, 1);
    assert.deepStrictEqual([p.skipped[0].placeholder, p.skipped[0].deviceLimit], [true, limit], name);
  }
  // в base64 и одна заглушка → ни одного сервера
  const p = links.parseSubscription(Buffer.from(stub('Device limit reached')).toString('base64'));
  assert.deepStrictEqual([p.servers.length, p.skipped[0].deviceLimit], [0, true]);
  assert.strictEqual(links.usable({ protocol: 'vless', address: '1.2.3.4', port: 443, name: 'Device limit reached', net: 'raw', security: 'tls' }), false);
});

test('подписка: обычные имена серверов не принимаются за заглушки', () => {
  const names = [
    '🇩🇪 Germany #1', 'NL-Amsterdam (limit 100GB)', 'Финляндия | не для торрентов', '🇺🇸 USA | Premium', 'Россия - Москва (обход)',
    'Server 5 | 1 Gbps', 'Sweden | Unlimited traffic', 'Netherlands | unlimited devices', 'Poland (supported: all apps)',
    'Германия | лимит 500 ГБ', 'Турция | Netflix, YouTube', 'Latvia — low latency', 'UK (limited time offer)',
    '🇫🇷 France (no torrents)', 'Kazakhstan | поддерживается всё', 'Japan x2 speed', 'Bypass | Белые списки',
  ];
  const bad = [];
  for (const n of names) {
    const p = links.parseSubscription(real(n));
    if (p.servers.length !== 1) bad.push(`${n} → пропущен как «${p.skipped[0]?.reason}»`);
    else assert.strictEqual(p.servers[0].name, n);
  }
  assert.deepStrictEqual(bad, [], 'ложные срабатывания (рабочий сервер пропал бы из списка):\n' + bad.join('\n'));
});

test('подписка: имена с подстрокой-триггером (граничные случаи)', () => {
  // Не обязательно баги, но показывают, где регулярка слишком жадная.
  const risky = ['Streaming (UDP unsupported)', 'Not supported by Netflix? works for YouTube', 'Безлимит устройств | Германия', 'Device limit 5 | Premium', 'HWID free server', 'Without hwid binding'];
  const dropped = risky.filter((n) => links.parseSubscription(real(n)).servers.length === 0);
  assert.deepStrictEqual(dropped, [], 'эти реальные сервера были бы отброшены как заглушки: ' + dropped.join(' | '));
});

// ───────────────────────── 4. VPN: снятие системного прокси ─────────────────────────

test('VPN: сбой sysProxy(false) оставляет proxyOwned: true, успех сбрасывает', async () => {
  const vpn = require('../src/modules/vpn/main');
  const vdir = fs.mkdtempSync(path.join(root, 'vpn-'));
  const S = { vpn: { proxyOwned: true, mainOn: false, aiTunnel: false, aiServer: '', mainServer: '', ruDirect: true } };
  const calls = [];
  let failing = true;
  const ctx = {
    ...makeCtx(S),
    winhelper: { sysProxy: async (...a) => { calls.push(a); if (failing) throw new Error('помощник не готов'); } },
    store: {
      dataPath: (...p) => path.join(vdir, ...p),
      ensureDir: (...p) => { const d = path.join(vdir, ...p); fs.mkdirSync(d, { recursive: true }); return d; },
      readJSON: (f, fb) => fb, writeJSON() {},
    },
  };
  await vpn.start(ctx);
  try {
    assert.ok(calls.length >= 1 && calls.every((a) => a[0] === false), 'снимали прокси');
    assert.strictEqual(S.vpn.proxyOwned, true, 'прокси не снят — флаг должен остаться');
    // ещё раз через публичный API — флаг по-прежнему стоит
    await vpn.api.setMain(false);
    assert.strictEqual(S.vpn.proxyOwned, true);
    // помощник готов → следующая попытка снимает и сбрасывает флаг
    failing = false;
    await vpn.api.setMain(false);
    assert.strictEqual(S.vpn.proxyOwned, false);
    const n = calls.length;
    await vpn.api.setMain(false); // флага нет → помощник не дёргаем
    assert.strictEqual(calls.length, n);
    // синхронный сбой (не промис) тоже не сбрасывает флаг
    S.vpn.proxyOwned = true;
    ctx.winhelper.sysProxy = () => { throw new Error('sync boom'); };
    await vpn.api.setMain(false);
    assert.strictEqual(S.vpn.proxyOwned, true);
  } finally {
    ctx.winhelper.sysProxy = async () => {};
    await vpn.stop();
  }
});

test('очистка', () => {
  process.removeListener('uncaughtException', onUncaught);
  http.createServer = origCreate;
  fs.rmSync(root, { recursive: true, force: true });
  assert.strictEqual(uncaught, 0, 'были необработанные исключения');
});
