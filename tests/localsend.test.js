// LocalSend: приём и отправка по протоколу v2 на локальном адресе. Тест играет роль телефона.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const ls = require('../src/modules/phone/localsend');

const PORT = 53399;
const PHONE_PORT = 53398;

function makeCert(pass) {
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'src', 'main', 'native', 'WinHelper.ps1')]);
    let out = '';
    ps.stdout.on('data', (c) => {
      out += c;
      const line = out.split('\n').find((l) => l.includes('"id":1'));
      if (line) { ps.kill(); const r = JSON.parse(line); r.ok ? resolve(r.data) : reject(new Error(r.error)); }
    });
    ps.on('error', reject);
    ps.stdin.write(JSON.stringify({ id: 1, cmd: 'lscert', pass }) + '\n');
  });
}

function post(pathname, body, { raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw || Buffer.from(JSON.stringify(body));
    const req = https.request({ host: '127.0.0.1', port: PORT, path: pathname, method: 'POST', rejectUnauthorized: false, headers: { 'Content-Length': data.length } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, data: b ? JSON.parse(b) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('localsend: чистые помощники', () => {
  assert.strictEqual(ls.safeName('..\\..\\evil<>.txt'), 'evil__.txt');
  assert.strictEqual(ls.safeName('../../etc/passwd'), 'passwd');
  assert.strictEqual(ls.textMessage({ a: { id: 'a', fileName: 'x.txt', fileType: 'text/plain', size: 5, preview: 'hello' } }), 'hello');
  assert.strictEqual(ls.textMessage({ a: { id: 'a', fileName: 'x.jpg', fileType: 'image/jpeg', size: 5 } }), null);
  assert.strictEqual(ls.mimeOf('a.JPG'), 'image/jpeg');
  const ip = ls.lanAddress({
    'Radmin VPN': [{ family: 'IPv4', internal: false, address: '26.1.2.3' }],
    Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.1.100' }],
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
  });
  assert.strictEqual(ip, '192.168.1.100');
});

test('localsend: приём текста и файлов, отказ, отправка на «телефон»', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-ls-'));
  const inbox = path.join(dir, 'in');
  fs.mkdirSync(inbox);
  let texts = [];
  let received = [];
  let allow = true;
  // «Телефон»: HTTP-сервер LocalSend, принимает файлы от DeskPilot.
  const phoneGot = {};
  const phone = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.endsWith('/prepare-upload')) {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        const files = JSON.parse(b).files;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: 's1', files: Object.fromEntries(Object.keys(files).map((k) => [k, 'tok-' + k])) }));
      });
    } else if (u.pathname.endsWith('/upload')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        assert.strictEqual(u.searchParams.get('token'), 'tok-' + u.searchParams.get('fileId'));
        phoneGot[u.searchParams.get('fileId')] = Buffer.concat(chunks);
        res.writeHead(200);
        res.end();
      });
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => phone.listen(PHONE_PORT, '127.0.0.1', r));
  try {
    await ls.start({
      port: PORT, host: '127.0.0.1', noUdp: true, dataDir: dir, inboxDir: () => inbox, alias: 'DeskPilot test',
      winCert: makeCert, ask: async () => allow, onChange: () => {},
      onText: (t) => texts.push(t), onReceived: (p) => { received = p; },
    });
    assert.ok(ls.overview().running);
    const phoneInfo = { alias: 'Realme', version: '2.1', deviceModel: 'GT7', deviceType: 'mobile', fingerprint: 'PHONE1', port: PHONE_PORT, protocol: 'http', download: false };

    // Текст: 204, сразу в обработчик.
    const t = await post('/api/localsend/v2/prepare-upload', { info: phoneInfo, files: { m: { id: 'm', fileName: 'm.txt', size: 5, fileType: 'text/plain', preview: 'привет' } } });
    assert.strictEqual(t.status, 204);
    assert.deepStrictEqual(texts, ['привет']);

    // Два файла: токены, загрузка, сохранение под безопасными именами.
    const a = Buffer.from('первый файл');
    const b = Buffer.alloc(200000, 7);
    const p = await post('/api/localsend/v2/prepare-upload', { info: phoneInfo, files: {
      a: { id: 'a', fileName: '../a.txt', size: a.length, fileType: 'text/plain' },
      b: { id: 'b', fileName: 'photo.jpg', size: b.length, fileType: 'image/jpeg' },
    } });
    assert.strictEqual(p.status, 200);
    const busy = await post('/api/localsend/v2/prepare-upload', { info: phoneInfo, files: { c: { id: 'c', fileName: 'c', size: 1 } } });
    assert.strictEqual(busy.status, 409, 'вторая сессия блокируется');
    const bad = await post(`/api/localsend/v2/upload?sessionId=${p.data.sessionId}&fileId=a&token=wrong`, null, { raw: a });
    assert.strictEqual(bad.status, 403);
    assert.strictEqual((await post(`/api/localsend/v2/upload?sessionId=${p.data.sessionId}&fileId=a&token=${p.data.files.a}`, null, { raw: a })).status, 200);
    assert.strictEqual((await post(`/api/localsend/v2/upload?sessionId=${p.data.sessionId}&fileId=b&token=${p.data.files.b}`, null, { raw: b })).status, 200);
    assert.deepStrictEqual(received.map((x) => path.basename(x)).sort(), ['a.txt', 'photo.jpg']);
    assert.ok(received.every((x) => path.dirname(x) === inbox));
    assert.deepStrictEqual(fs.readFileSync(path.join(inbox, 'a.txt')), a);

    // Отказ пользователя: 403.
    allow = false;
    const no = await post('/api/localsend/v2/prepare-upload', { info: phoneInfo, files: { z: { id: 'z', fileName: 'z.bin', size: 3 } } });
    assert.strictEqual(no.status, 403);

    // Отправка на «телефон» (он запомнился при prepare-upload).
    assert.ok(ls.overview().peers.some((x) => x.fingerprint === 'PHONE1'));
    const src = path.join(dir, 'to-phone.bin');
    fs.writeFileSync(src, Buffer.alloc(150000, 3));
    const sent = await ls.send('PHONE1', [src]);
    assert.strictEqual(sent.sent, 1);
    const got = Object.values(phoneGot);
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].length, 150000);
  } finally {
    ls.stop();
    phone.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
