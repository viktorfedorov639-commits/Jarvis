// Обмен с телефоном по Wi-Fi (страница в браузере телефона, вход по PIN) и по Bluetooth (передача Windows).
// Файлы с телефона → «Загрузки\DeskPilot»; текст с телефона → буфер обмена ПК; файлы и текст с ПК → телефону.
const http = require('http');
const https = require('https');
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const { pipeline } = require('stream');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, clipboard, dialog, shell, Notification } = require('electron');
const { spawn } = require('child_process');
const auth = require('./auth');
const page = require('./page');
const qr = require('./qr');
const remote = require('./remote');
const screenstream = require('./screenstream');
const localsend = require('./localsend');
const blebeacon = require('./blebeacon');

const MAX_UPLOAD = 8 * 1024 ** 3; // 8 ГБ на файл
// Ключ устройства — фактически пароль без срока: год в cookie слишком долго, 90 дней достаточно.
const COOKIE_MAX_AGE = 90 * 24 * 3600;
let ctx = null;
let server = null;
let tlsServer = null; // https-сервер за общим портом (когда включён HTTPS)
let scheme = 'http'; // как сейчас отдаётся страница — от этого зависят ссылки и QR
let discovery = null;
let beaconTimer = null;
let pageFingerprint = '';
let starting = false; // сервер поднимается (сертификат создаётся асинхронно)
let error = '';
let shared = []; // { id, name, path, size }
let messages = []; // текст с ПК для телефона
let inbox = []; // последние полученные файлы
let pcClip = { seq: null, text: '', png: null, id: 0 }; // буфер ПК для страницы телефона (картинку читаем один раз на изменение)

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8' };
const mimeOf = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
const isImage = (name) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);

async function readPcClip() {
  let seq = null;
  try { seq = ctx.winhelper ? await ctx.winhelper.clipSeq() : null; } catch { /* помощник перезапускается */ }
  if (seq !== null && seq === pcClip.seq) return pcClip;
  const text = String((await clipboard.readText()) || '').slice(0, 20000);
  let png = null;
  if (!text.trim() && ctx.winhelper) {
    try {
      const b64 = await ctx.winhelper.clipImage();
      if (b64) png = Buffer.from(b64, 'base64');
    } catch { /* в буфере не картинка */ }
  }
  if (text !== pcClip.text || !!png !== !!pcClip.png || seq !== pcClip.seq) pcClip = { seq, text, png, id: pcClip.id + 1 };
  return pcClip;
}

function addShared(p, name) {
  const st = fs.statSync(p);
  if (!st.isFile()) return false;
  if (shared.some((f) => f.path === p)) return false;
  shared.unshift({ id: Math.random().toString(36).slice(2, 10), name: name || path.basename(p), path: p, size: st.size, ts: Date.now() });
  return true;
}

const cfg = () => ctx.settings.get().phone;
const patch = (p) => ctx.settings.update({ phone: p });
const inboxDir = () => {
  const d = path.join(app.getPath('downloads'), 'DeskPilot');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function lanUrls(port, proto = 'http') {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) out.push({ name, url: `${proto}://${a.address}:${port}` });
    }
  }
  // Обычная домашняя сеть (192.168.x / 10.x) — первой; виртуальные адаптеры (VPN, Radmin) — в конце.
  return out.sort((x, y) => (/^https?:\/\/(192\.168|10\.)/.test(y.url) - /^https?:\/\/(192\.168|10\.)/.test(x.url)) || (/radmin|vpn|virtual|vethernet|tap|wintun|xray/i.test(x.name) - /radmin|vpn|virtual|vethernet|tap|wintun|xray/i.test(y.name)));
}

// Приложение хранит все адреса ПК: домашнюю сеть и VPN/Tailscale. Дальше само выбирает рабочий.
function appEndpoints() {
  return lanUrls(cfg().port, scheme).slice(0, 16).map((x) => ({ url: x.url, name: x.name }));
}

function requestDevice(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  const key = bearer ? bearer[1].trim() : auth.keyFromCookie(req.headers.cookie);
  return auth.deviceFor(cfg(), key);
}

const DISCOVERY_PORT = 47901;
const DISCOVERY_MSG = 'DESKPILOT_DISCOVER_V1';

function startDiscovery() {
  if (discovery) return;
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => { try { sock.close(); } catch { /* уже закрыт */ } if (discovery === sock) discovery = null; });
  sock.on('message', (msg, from) => {
    if (msg.toString('utf8') !== DISCOVERY_MSG) return;
    const answer = JSON.stringify({ magic: 'DESKPILOT_V1', host: os.hostname(), port: cfg().port, scheme, fingerprint: pageFingerprint });
    sock.send(answer, from.port, from.address, () => {});
  });
  sock.bind(DISCOVERY_PORT, '0.0.0.0', () => {
    try { sock.setBroadcast(true); } catch { /* не обязательно для ответов */ }
  });
  discovery = sock;
}

function stopDiscovery() {
  if (discovery) { try { discovery.close(); } catch { /* уже закрыт */ } }
  discovery = null;
}

// BLE нужен только чтобы телефон узнал актуальный адрес ПК, даже если UDP broadcast заблокирован.
function syncBeacon() {
  if (!ctx.store || typeof ctx.store.ensureDir !== 'function') return; // изолированные тесты без хранилища
  const first = server ? lanUrls(cfg().port, scheme)[0] : null;
  if (!first) { blebeacon.stop(); return; }
  const instance = crypto.createHash('sha256').update(pageFingerprint || os.hostname()).digest('hex').slice(0, 8);
  blebeacon.sync(ctx.store.ensureDir('phone'), {
    ip: new URL(first.url).hostname,
    port: cfg().port,
    https: scheme === 'https',
    instance,
  }).catch(() => { /* BLE необязателен: остаются сохранённые адреса и UDP */ });
}

function overview() {
  const c = cfg();
  const urls = server ? lanUrls(c.port, scheme) : [];
  const qrUrl = urls[0] && c.qrKey ? `${urls[0].url}/q?k=${c.qrKey}` : '';
  let qrImg = '';
  try { qrImg = qrUrl ? qr.toDataUrl(qrUrl, 6) : ''; } catch { /* слишком длинный адрес */ }
  return {
    qrImg, qrUrl,
    enabled: !!server || starting, error, port: c.port, pin: c.pin, urls, tls: !!c.tls,
    devices: (c.devices || []).map((d) => ({ name: d.name, added: d.added, id: d.key.slice(0, 8) })),
    shared: shared.map(({ id, name, size }) => ({ id, name, size })), messages, inbox: inbox.slice(0, 20), inboxDir: inboxDir(),
    localsend: { enabled: !!c.localsend, trusted: (c.lsTrusted || []).length, ...localsend.overview() },
  };
}

const emit = () => ctx.emit('phone', 'state', overview());

function uniquePath(dir, name) {
  const safe = path.basename(String(name || 'file')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'file';
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  let p = path.join(dir, safe);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > limit) { req.destroy(); reject(new Error('too big')); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function notify(title, body) {
  if (Notification.isSupported()) {
    const n = new Notification({ title, body });
    n.on('click', () => ctx.showMain('phone'));
    n.show();
  }
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  // Ключ устройства не должен уходить по открытому http: cookie помечаем Secure, когда канал шифрован.
  const secure = req.socket && req.socket.encrypted ? '; Secure' : '';
  const device = requestDevice(req);
  if (u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(device ? page.app() : page.login());
  }
  // Адрес из QR-кода: подключает телефон без PIN и открывает «буфер телефона → ПК».
  if (u.pathname === '/q') {
    let key = device ? null : '';
    if (!device) {
      const st = { ...cfg() };
      const r = auth.pairByQr(st, u.searchParams.get('k'), (req.headers['user-agent'] || '').match(/\(([^)]+)\)/)?.[1] || 'Телефон');
      if (!r.ok) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(page.login(r.error));
      }
      patch({ devices: st.devices });
      key = r.key;
      notify('📱 Телефон подключён', 'По QR-коду');
      emit();
    }
    // Страница отдаётся сразу, без редиректа: с https (по умолчанию) цепочка «откат на http →
    // 302 → снова https» в браузерах с «Всегда HTTPS» кончалась ошибкой ERR_TOO_MANY_RETRIES.
    // Адрес с ключом убираем из истории.
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
    if (key) headers['Set-Cookie'] = `dp=${key}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Strict${secure}`;
    res.writeHead(200, headers);
    return res.end(page.app().replace('<script>', "<script>history.replaceState(null,'','/');"));
  }
  if (u.pathname === '/paste') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(device ? page.paste() : page.login());
  }
  // APK Android-приложения лежит рядом с приложением (добавляется при сборке). Отдаём без входа:
  // это только установщик, секретов в нём нет.
  if (u.pathname === '/app.apk') {
    const apk = path.join(process.resourcesPath || path.join(__dirname, '..', '..', '..'), 'phone', 'DeskPilot.apk');
    if (!fs.existsSync(apk)) return json(res, 404, { error: 'APK не найден — соберите приложение: npm run phone' });
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': fs.statSync(apk).size,
      'Content-Disposition': 'attachment; filename="DeskPilot.apk"',
    });
    return pipeline(fs.createReadStream(apk), res, () => {});
  }
  // Нативное приложение: QR-ключ вместо cookie. Возвращаем долгоживущий ключ устройства,
  // все возможные адреса ПК и отпечаток сертификата для закрепления после первого подключения.
  if (u.pathname === '/api/pair' && req.method === 'POST') {
    const body = await readJson(req, 64 * 1024).catch(() => ({}));
    const st = { ...cfg() };
    const r = auth.pairByQr(st, body.key, body.name || 'DeskPilot Android');
    if (!r.ok) return json(res, 403, r);
    patch({ devices: st.devices });
    notify('📱 Приложение подключено', String(body.name || 'DeskPilot Android'));
    emit();
    return json(res, 200, { ok: true, key: r.key, endpoints: appEndpoints(), fingerprint: pageFingerprint });
  }
  if (u.pathname === '/api/login' && req.method === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    const before = cfg();
    const st = { ...before };
    const r = auth.tryPin(st, body.pin, body.name);
    // Пишем настройки, только если что-то изменилось: иначе поток запросов из сети (вход закрыт
    // блокировкой) заставлял бы на каждый запрос переписывать файл настроек.
    if (st.devices !== before.devices || st.fails !== before.fails || st.lockedUntil !== before.lockedUntil) {
      patch({ devices: st.devices, fails: st.fails, lockedUntil: st.lockedUntil });
    }
    if (!r.ok) return json(res, 403, r);
    res.setHeader('Set-Cookie', `dp=${r.key}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Strict${secure}`);
    notify('📱 Телефон подключён', String(body.name || 'Телефон'));
    emit();
    return json(res, 200, { ok: true, key: r.key, endpoints: appEndpoints(), fingerprint: pageFingerprint });
  }
  if (!device) return json(res, 401, { error: 'Нужен вход по PIN' });

  // Пульт: GET — состояние ПК, POST — команда.
  if (u.pathname === '/api/remote') {
    if (req.method === 'GET') return json(res, 200, await remote.status());
    if (req.method !== 'POST') return json(res, 405, { error: 'Только GET или POST' });
    const body = await readJson(req, 64 * 1024).catch(() => ({}));
    let cmd;
    try { cmd = remote.parse(body); } catch (e) { return json(res, 400, { error: e.message }); }
    try {
      const result = await remote.exec(cmd);
      return json(res, 200, { ok: true, result });
    } catch (e) {
      return json(res, 500, { error: e.message || String(e) });
    }
  }

  // Живой экран: JPEG по запросу приложения. Захвата нет, пока этот адрес не запрашивают.
  if (u.pathname === '/api/screen' && req.method === 'GET') {
    const frame = await screenstream.capture(u.searchParams.get('w'), u.searchParams.get('q'));
    res.writeHead(200, {
      'Content-Type': 'image/jpeg', 'Content-Length': frame.data.length, 'Cache-Control': 'no-store',
      'X-Screen-X': frame.x, 'X-Screen-Y': frame.y, 'X-Screen-Width': frame.width, 'X-Screen-Height': frame.height,
    });
    return res.end(frame.data);
  }

  if (u.pathname === '/api/state') {
    const c = await readPcClip();
    return json(res, 200, {
      clip: c.text, img: c.png ? c.id : 0, clipId: c.id, messages,
      files: shared.map(({ id, name, size }) => ({ id, name, size, image: isImage(name) })),
    });
  }
  if (u.pathname === '/api/clipimage') {
    if (!pcClip.png) return json(res, 404, { error: 'В буфере ПК нет картинки' });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pcClip.png.length, 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename="pc-clipboard-${pcClip.id}.png"` });
    return res.end(pcClip.png);
  }
  if (u.pathname === '/api/text' && req.method === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    const text = String(body.text || '').slice(0, 200000);
    if (!text) return json(res, 400, { error: 'Пустой текст' });
    await clipboard.writeText(text);
    notify('📋 Текст с телефона', text.slice(0, 120));
    return json(res, 200, { ok: true });
  }
  if (u.pathname === '/api/upload' && req.method === 'POST') {
    const dest = uniquePath(inboxDir(), u.searchParams.get('name'));
    let size = 0;
    const out = fs.createWriteStream(dest);
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_UPLOAD) { req.destroy(); out.destroy(); fs.rm(dest, { force: true }, () => {}); }
    });
    req.pipe(out);
    // Телефон оборвал передачу (ушёл со страницы, пропал Wi-Fi): недокачанный файл не оставляем.
    let done = false;
    req.on('close', () => {
      if (done || req.complete) return;
      out.destroy();
      fs.rm(dest, { force: true }, () => {});
    });
    out.on('finish', async () => {
      done = true;
      inbox.unshift({ name: path.basename(dest), path: dest, size, ts: Date.now() });
      inbox = inbox.slice(0, 50);
      // Картинка из буфера телефона (страница «вставить») — сразу в буфер обмена ПК.
      const toClip = u.searchParams.get('clip') === '1' && /\.(png|jpe?g|gif|bmp|webp)$/i.test(dest);
      if (toClip) await ctx.winhelper.setClipImage(dest).catch(() => {});
      notify(toClip ? '📋 Картинка с телефона в буфере' : '📥 Файл с телефона', path.basename(dest));
      emit();
      res.end('ok');
    });
    out.on('error', () => { done = true; fs.rm(dest, { force: true }, () => {}); if (!res.headersSent) res.statusCode = 500; res.end('Ошибка записи'); });
    return undefined;
  }
  if (u.pathname === '/api/file') {
    const f = shared.find((x) => x.id === u.searchParams.get('id'));
    if (!f || !fs.existsSync(f.path)) return json(res, 404, { error: 'Файл не найден' });
    const inline = u.searchParams.get('inline') === '1'; // превью картинки на странице
    res.writeHead(200, {
      'Content-Type': inline ? mimeOf(f.name) : 'application/octet-stream', 'Content-Length': fs.statSync(f.path).size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    });
    // pipeline: ошибка чтения не роняет приложение, обрыв скачивания закрывает файл.
    return pipeline(fs.createReadStream(f.path), res, () => {});
  }
  return json(res, 404, { error: 'Нет такого адреса' });
}

// ---- LocalSend: телефон с приложением LocalSend видит DeskPilot как компьютер в своей сети ----
const fmtSize = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} ГБ` : `${Math.max(1, Math.round(b / 1024 ** 2))} МБ`);

async function lsAsk({ peer, files, total, text }) {
  const trusted = (cfg().lsTrusted || []).includes(peer.fingerprint);
  if (trusted) return true;
  const what = text ? `текст: «${text.slice(0, 120)}${text.length > 120 ? '…' : ''}»`
    : `${files.length} файл(ов), ${fmtSize(total)}:\n${files.slice(0, 6).map((f) => '• ' + f.fileName).join('\n')}${files.length > 6 ? '\n…' : ''}`;
  const r = await dialog.showMessageBox({
    type: 'question', buttons: ['Принять', 'Отклонить'], defaultId: 0, cancelId: 1, noLink: true,
    title: 'DeskPilot — LocalSend', message: `${peer.alias} отправляет ${text ? 'текст' : 'файлы'}`,
    detail: what + (text ? '\n\nТекст попадёт в буфер обмена.' : `\n\nСохранятся в ${inboxDir()}`),
    checkboxLabel: 'Всегда принимать с этого устройства без вопроса', checkboxChecked: false,
  });
  if (r.response !== 0) return false;
  if (r.checkboxChecked && peer.fingerprint) patch({ lsTrusted: [...new Set([...(cfg().lsTrusted || []), peer.fingerprint])] });
  return true;
}

async function lsStart() {
  try {
    await localsend.start({
      dataDir: ctx.store.ensureDir('phone'),
      inboxDir,
      alias: `DeskPilot (${os.hostname()})`,
      winCert: (pass) => ctx.winhelper.localsendCert(pass),
      ask: lsAsk,
      onChange: emit,
      onText: async (text, peer) => {
        await clipboard.writeText(text);
        notify(`📋 Текст от ${peer.alias}`, text.slice(0, 120));
      },
      onReceived: (paths, peer) => {
        for (const p of paths) {
          let size = 0;
          try { size = fs.statSync(p).size; } catch { /* удалён */ }
          inbox.unshift({ name: path.basename(p), path: p, size, ts: Date.now() });
        }
        inbox = inbox.slice(0, 50);
        notify(`📥 LocalSend: ${peer.alias}`, paths.length === 1 ? path.basename(paths[0]) : `Получено файлов: ${paths.length}`);
        emit();
      },
    });
  } catch (e) {
    localsend.stop();
    ctx.emit('app', 'error', 'LocalSend: ' + (e.message || e));
  }
  emit();
}

let retryTimer = null;
const RETRY_MS = 10000;

// Страница телефона отдаётся по https с самоподписанным сертификатом: PIN, ключ устройства,
// текст и файлы не должны идти по Wi-Fi открытым текстом. Сертификат создаёт WinHelper (тот же
// генератор, что у LocalSend) — в Node нет штатного создания X.509.
function certPaths() {
  const dir = ctx.store.ensureDir('phone');
  return { pfx: path.join(dir, 'page.pfx'), meta: path.join(dir, 'page-cert.json') };
}

async function loadPageCert(force = false) {
  const p = certPaths();
  let meta = null;
  if (!force) {
    try { meta = JSON.parse(fs.readFileSync(p.meta, 'utf8')); } catch { /* ещё не создан */ }
  }
  if (!meta || !meta.pass || !meta.fingerprint || !fs.existsSync(p.pfx)) {
    const pass = crypto.randomBytes(18).toString('hex');
    const c = await ctx.winhelper.localsendCert(pass); // { pfx: base64, fingerprint }
    fs.writeFileSync(p.pfx, Buffer.from(c.pfx, 'base64'));
    meta = { pass, fingerprint: c.fingerprint };
    fs.writeFileSync(p.meta, JSON.stringify(meta));
  }
  pageFingerprint = String(meta.fingerprint || '').toUpperCase();
  return { pfx: fs.readFileSync(p.pfx), passphrase: meta.pass };
}

function onServerError(e) {
  error = e.code === 'EADDRINUSE' ? `Порт ${cfg().port} занят другой программой` : e.message;
  server = null;
  tlsServer = null;
  starting = false;
  emit();
  // Сразу после входа в Windows сеть и порты бывают ещё не готовы — пробуем снова, пока обмен включён.
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { if (cfg().enabled && !server) startServer(); }, RETRY_MS);
  retryTimer.unref?.();
}

function onListening() {
  starting = false;
  error = '';
  startDiscovery();
  syncBeacon();
  clearInterval(beaconTimer);
  beaconTimer = setInterval(syncBeacon, 30000); // адрес может смениться при переподключении к сети
  beaconTimer.unref?.();
  emit();
}

function requestHandler() {
  return (req, res) => handle(req, res).catch((e) => { try { json(res, 500, { error: e.message }); } catch { /* ответ уже начат */ } });
}

// Старая ссылка http://… (закладка, прежний QR): отвечаем редиректом на https, а не «сбросом».
function redirectPlain(socket, chunk) {
  const text = chunk.toString('latin1', 0, Math.min(chunk.length, 4096));
  const path0 = (/^[A-Z]+ (\S+)/.exec(text) || [])[1] || '/';
  const host = ((/^host:[ \t]*([^\r\n]+)/im.exec(text) || [])[1] || '').trim()
    || `${String(socket.remoteAddress || '').replace(/^::ffff:/, '')}:${cfg().port}`;
  socket.end(`HTTP/1.1 301 Moved Permanently\r\nLocation: https://${host}${path0}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function startPlain() {
  scheme = 'http';
  const srv = http.createServer(requestHandler());
  srv.requestTimeout = 0; // по умолчанию 5 минут на весь запрос — большие видео обрывались
  srv.on('clientError', (err, socket) => {
    // Браузер с «Всегда HTTPS» сначала стучится по TLS: отвечать «400» нельзя — рвём соединение.
    if (err.rawPacket && err.rawPacket[0] === 0x16) {
      if (socket.resetAndDestroy) socket.resetAndDestroy();
      else socket.destroy();
      return;
    }
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  srv.on('error', onServerError);
  server = srv;
  srv.listen(cfg().port, '0.0.0.0', onListening);
}

async function startSecure() {
  let srv;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cert = await loadPageCert(attempt > 0);
    try {
      srv = https.createServer({ pfx: cert.pfx, passphrase: cert.passphrase }, requestHandler());
      break;
    } catch (e) {
      if (attempt) throw e;
      const p = certPaths();
      fs.rmSync(p.pfx, { force: true });
      fs.rmSync(p.meta, { force: true });
    }
  }
  srv.requestTimeout = 0;
  // Порты не множим: на том же порту слушаем «сырые» соединения и по первому байту решаем,
  // TLS это (0x16) или старая http-ссылка (её перенаправляем на https).
  const front = net.createServer((socket) => {
    socket.on('error', () => { /* клиент ушёл */ });
    socket.once('data', (chunk) => {
      if (!chunk || !chunk.length) return socket.destroy();
      if (chunk[0] === 0x16) {
        socket.pause();
        socket.unshift(chunk);
        srv.emit('connection', socket); // дальше соединением занимается https-сервер
      } else {
        redirectPlain(socket, chunk);
      }
    });
  });
  front.on('error', onServerError);
  tlsServer = srv;
  server = front;
  scheme = 'https';
  front.listen(cfg().port, '0.0.0.0', onListening);
}

async function startServer() {
  stopServer();
  error = '';
  starting = true;
  try {
    if (cfg().tls) await startSecure();
    else startPlain();
  } catch (e) {
    // Без сертификата открытый http не поднимаем: иначе тихо потеряли бы шифрование.
    starting = false;
    server = null;
    tlsServer = null;
    error = 'HTTPS: ' + (e.message || e);
    emit();
  }
}

function stopServer() {
  clearTimeout(retryTimer);
  clearInterval(beaconTimer);
  beaconTimer = null;
  stopDiscovery();
  blebeacon.stop();
  if (server) server.close();
  if (tlsServer && tlsServer.listening) tlsServer.close();
  server = null;
  tlsServer = null;
  starting = false;
  scheme = 'http';
}

const api = {
  overview,
  setEnabled(on) {
    patch({ enabled: !!on });
    if (on) startServer();
    else stopServer();
    emit();
    return overview();
  },
  // Шифрование страницы телефона: включение сразу пересоздаёт сервер (http ↔ https).
  setTls(on) {
    patch({ tls: !!on });
    if (cfg().enabled) startServer();
    emit();
    return overview();
  },
  // Новый QR-код: старый перестаёт работать (уже подключённые телефоны остаются).
  newQr() {
    patch({ qrKey: auth.newKey() });
    emit();
    return overview();
  },
  newPin() {
    patch({ pin: auth.newPin(), fails: 0, lockedUntil: 0 });
    emit();
    return overview();
  },
  forgetDevices() {
    patch({ devices: [] });
    emit();
    return overview();
  },
  openTailscale() {
    shell.openExternal('https://tailscale.com/download');
    return true;
  },
  // Без аргумента — окно выбора файлов; с массивом путей — файлы, перетащенные в окно DeskPilot.
  async shareFiles(paths) {
    let list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : null;
    if (!list) list = (await dialog.showOpenDialog({ title: 'Файлы для телефона', properties: ['openFile', 'multiSelections'] })).filePaths || [];
    let added = 0;
    for (const p of list) {
      try { if (addShared(path.resolve(p))) added++; } catch { /* файла нет */ }
    }
    if (added && server) notify('📤 Файлы для телефона', `Добавлено: ${added}. Откройте страницу на телефоне.`);
    emit();
    return overview();
  },
  // Текущий буфер обмена ПК — на телефон (текст сообщением, картинка файлом), чтобы он там остался.
  async sendClipboard() {
    pcClip.seq = null;
    const c = await readPcClip();
    if (c.png) {
      const dir = path.join(os.tmpdir(), 'DeskPilot-phone');
      fs.mkdirSync(dir, { recursive: true });
      const name = `Буфер ПК ${new Date().toLocaleString('ru-RU').replace(/[:.,]/g, '-').replace(/\s+/g, ' ')}.png`;
      const p = path.join(dir, name.replace(/[<>:"/\\|?*]/g, '_'));
      fs.writeFileSync(p, c.png);
      addShared(p);
    } else if (c.text.trim()) {
      messages.unshift({ text: c.text, ts: Date.now() });
      messages = messages.slice(0, 20);
    } else throw new Error('Буфер обмена пуст');
    emit();
    return overview();
  },
  openReceived(name) {
    const f = inbox.find((x) => x.name === name);
    if (f) shell.openPath(f.path);
    return true;
  },
  clearShared() {
    shared = [];
    emit();
    return overview();
  },
  unshare(id) {
    shared = shared.filter((f) => f.id !== id);
    emit();
    return overview();
  },
  sendText(text) {
    const t = String(text || '').trim().slice(0, 50000);
    if (!t) throw new Error('Пустой текст');
    messages.unshift({ text: t, ts: Date.now() });
    messages = messages.slice(0, 20);
    emit();
    return overview();
  },
  clearMessages() {
    messages = [];
    emit();
    return overview();
  },
  async setLocalSend(on) {
    patch({ localsend: !!on });
    if (on) await lsStart();
    else { localsend.stop(); emit(); }
    return overview();
  },
  lsRefresh() {
    localsend.announce(true);
    return overview();
  },
  lsForgetTrusted() {
    patch({ lsTrusted: [] });
    emit();
    return overview();
  },
  // Файлы с ПК → телефон через LocalSend (на телефоне появится запрос «Принять»).
  async lsSend(fingerprint, paths) {
    let list = Array.isArray(paths) ? paths.filter((p) => fs.existsSync(p)) : [];
    if (!list.length) {
      const r = await dialog.showOpenDialog(ctx.mainWindow(), { properties: ['openFile', 'multiSelections'], title: 'Файлы для отправки на телефон' });
      if (r.canceled) return null;
      list = r.filePaths;
    }
    let last = 0;
    const res = await localsend.send(fingerprint, list, (s) => {
      const now = Date.now();
      if (now - last < 300) return;
      last = now;
      ctx.emit('phone', 'lsProgress', s);
    });
    notify('📤 Отправлено на телефон', `Файлов: ${res.sent}`);
    return res;
  },
  openInbox() {
    return shell.openPath(inboxDir());
  },
  // Встроенная передача файлов Windows по Bluetooth (отправить/принять — выбирается в окне мастера).
  bluetooth() {
    spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'fsquirt.exe'), [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  },
  openBluetoothSettings() {
    return shell.openExternal('ms-settings:bluetooth');
  },
};

module.exports = {
  id: 'phone',
  api,
  async start(c) {
    ctx = c;
    remote.init({ winhelper: ctx.winhelper, notify });
    if (!cfg().pin) patch({ pin: auth.newPin() });
    if (!cfg().qrKey) patch({ qrKey: auth.newKey() });
    if (cfg().enabled) startServer();
    if (cfg().localsend) lsStart();
  },
  async stop() {
    stopServer();
    localsend.stop();
  },
};
