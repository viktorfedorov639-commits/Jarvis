// Совместимость с LocalSend (протокол v2, https://github.com/localsend/protocol): DeskPilot виден
// в приложении LocalSend на телефоне как обычный компьютер — файлы и текст отправляются через
// системное меню «Поделиться» без открытой страницы. И обратно: файлы с ПК → телефону.
// Порт 53317 (TCP — HTTPS-сервер, UDP — объявления в мультикаст-группе 224.0.0.167).
const https = require('https');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream');

const PORT = 53317;
const GROUP = '224.0.0.167';
const API = '/api/localsend/v2';
const SESSION_IDLE_MS = 10 * 60000;
const PEER_TTL_MS = 5 * 60000;
const MAX_FILE = 16 * 1024 ** 3;

let opts = null; // { dataDir, inboxDir, alias, ask, notify, onChange, onText, winCert }
let server = null;
let udp = null;
let info = null; // наше описание устройства
let peers = new Map(); // fingerprint → { alias, deviceModel, deviceType, fingerprint, port, protocol, ip, seen }
let session = null; // входящая передача
let sending = null; // { peer, total, done, file }
let error = '';
let announceTimer = null;

// ---------- чистые помощники (тестируются без сети) ----------

function lanAddress(ifaces = os.networkInterfaces()) {
  const all = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) all.push({ name, address: a.address });
    }
  }
  const virt = /radmin|vpn|virtual|vethernet|tap|wintun|xray|tun|hamachi|zerotier|tailscale/i;
  const home = (a) => /^(192\.168|10\.)/.test(a.address);
  all.sort((x, y) => (home(y) - home(x)) || (virt.test(x.name) - virt.test(y.name)));
  return all[0] ? all[0].address : '';
}

function safeName(name) {
  const base = path.basename(String(name || 'file').replace(/\\/g, '/'));
  return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+$/, '_').slice(0, 180) || 'file';
}

function uniquePath(dir, name) {
  const safe = safeName(name);
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  let p = path.join(dir, safe);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

// Текстовое сообщение LocalSend: один «файл» text/plain с текстом в preview — загружать нечего.
function textMessage(files) {
  const list = Object.values(files || {});
  if (list.length !== 1) return null;
  const f = list[0];
  return /^text\//.test(f.fileType || '') && typeof f.preview === 'string' && f.preview ? f.preview : null;
}

function mimeOf(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
    mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', mp3: 'audio/mpeg', pdf: 'application/pdf',
    txt: 'text/plain', zip: 'application/zip', apk: 'application/vnd.android.package-archive',
  }[ext] || 'application/octet-stream';
}

// ---------- сертификат ----------

// LocalSend по умолчанию работает по HTTPS с самоподписанным сертификатом; отпечаток — SHA-256 сертификата.
async function loadCert() {
  const pfxPath = path.join(opts.dataDir, 'localsend.pfx');
  const metaPath = path.join(opts.dataDir, 'localsend.json');
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* ещё не создан */ }
  if (!meta || !meta.pass || !meta.fingerprint || !fs.existsSync(pfxPath)) {
    const pass = crypto.randomBytes(18).toString('hex');
    const c = await opts.winCert(pass); // { pfx: base64, fingerprint: SHA-256 сертификата }
    fs.writeFileSync(pfxPath, Buffer.from(c.pfx, 'base64'));
    meta = { pass, fingerprint: String(c.fingerprint).toUpperCase() };
    fs.writeFileSync(metaPath, JSON.stringify(meta));
  }
  return { pfx: fs.readFileSync(pfxPath), passphrase: meta.pass, fingerprint: meta.fingerprint };
}

// ---------- сеть ----------

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readJson(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { b += c; if (b.length > limit) { req.destroy(); reject(new Error('too big')); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function remember(p, ip) {
  if (!p || !p.fingerprint || p.fingerprint === info.fingerprint) return null;
  const peer = {
    alias: String(p.alias || 'Устройство').slice(0, 60), deviceModel: p.deviceModel || '', deviceType: p.deviceType || '',
    fingerprint: String(p.fingerprint), port: Number(p.port) || PORT, protocol: p.protocol === 'http' ? 'http' : 'https',
    ip: String(ip || '').replace(/^::ffff:/, ''), seen: Date.now(),
  };
  const was = peers.get(peer.fingerprint);
  peers.set(peer.fingerprint, peer);
  if (!was || was.ip !== peer.ip) opts.onChange();
  return peer;
}

function request(peer, method, pathname, body, { stream, length, timeout = 15000 } = {}) {
  const mod = peer.protocol === 'http' ? http : https;
  return new Promise((resolve, reject) => {
    const req = mod.request({
      host: peer.ip, port: peer.port, path: pathname, method, rejectUnauthorized: false, timeout,
      headers: stream ? { 'Content-Type': 'application/octet-stream', 'Content-Length': length } : { 'Content-Type': 'application/json' },
    }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let data = null;
        try { data = b ? JSON.parse(b) : null; } catch { data = b; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Телефон не отвечает')));
    req.on('error', reject);
    if (stream) pipeline(stream, req, (e) => { if (e) reject(e); });
    else req.end(body ? JSON.stringify(body) : undefined);
  });
}

function announce(isAnnounce = true) {
  if (!udp) return;
  const msg = Buffer.from(JSON.stringify({ ...info, announce: isAnnounce, announcement: isAnnounce }));
  udp.send(msg, opts.port || PORT, GROUP, () => {});
}

async function onUdp(buf, rinfo) {
  let p;
  try { p = JSON.parse(buf.toString('utf8')); } catch { return; }
  const peer = remember(p, rinfo.address);
  if (!peer || !(p.announce || p.announcement)) return;
  // Нас спросили «кто здесь?» — отвечаем по HTTP(S), запасной путь — UDP.
  try { await request(peer, 'POST', `${API}/register`, info, { timeout: 4000 }); } catch { announce(false); }
}

function endSession(reason) {
  if (!session) return;
  clearTimeout(session.timer);
  for (const f of Object.values(session.files)) {
    if (!f.done && f.path) fs.rm(f.path, { force: true }, () => {});
  }
  session = null;
  if (reason) opts.onChange();
}

function touch() {
  if (!session) return;
  clearTimeout(session.timer);
  session.timer = setTimeout(() => endSession('timeout'), SESSION_IDLE_MS);
}

async function handle(req, res) {
  const u = new URL(req.url, 'https://x');
  const ip = req.socket.remoteAddress;
  if (u.pathname === `${API}/info`) return json(res, 200, info);
  if (u.pathname === `${API}/register` && req.method === 'POST') {
    remember(await readJson(req).catch(() => ({})), ip);
    return json(res, 200, info);
  }
  if (u.pathname === `${API}/prepare-upload` && req.method === 'POST') {
    const body = await readJson(req).catch(() => null);
    if (!body || !body.files || typeof body.files !== 'object') return json(res, 400, { message: 'Bad request' });
    if (session) return json(res, 409, { message: 'Blocked by another session' });
    const peer = remember(body.info, ip) || { alias: body.info?.alias || 'Телефон', fingerprint: body.info?.fingerprint || '' };
    const text = textMessage(body.files);
    const files = Object.values(body.files).slice(0, 1000);
    const total = files.reduce((a, f) => a + (Number(f.size) || 0), 0);
    if (files.some((f) => Number(f.size) > MAX_FILE)) return json(res, 413, { message: 'File too large' });
    const ok = await opts.ask({ peer, files, total, text });
    if (!ok) return json(res, 403, { message: 'Rejected' });
    if (text) {
      opts.onText(text, peer);
      return json(res, 204);
    }
    session = { id: crypto.randomUUID(), peer, files: {}, total, received: 0, startedAt: Date.now() };
    const tokens = {};
    for (const f of files) {
      const token = crypto.randomBytes(16).toString('hex');
      session.files[f.id] = { id: f.id, token, fileName: safeName(f.fileName), size: Number(f.size) || 0, done: false, path: '' };
      tokens[f.id] = token;
    }
    touch();
    opts.onChange();
    return json(res, 200, { sessionId: session.id, files: tokens });
  }
  if (u.pathname === `${API}/upload` && req.method === 'POST') {
    const f = session && session.id === u.searchParams.get('sessionId') ? session.files[u.searchParams.get('fileId')] : null;
    if (!f || f.token !== u.searchParams.get('token')) return json(res, 403, { message: 'Invalid token' });
    if (f.done || f.path) return json(res, 409, { message: 'Already uploading' });
    const s = session;
    f.path = uniquePath(opts.inboxDir(), f.fileName);
    let got = 0;
    const out = fs.createWriteStream(f.path);
    req.on('data', (c) => {
      got += c.length;
      s.received += c.length;
      touch();
      if (got > f.size + 1024 * 1024) req.destroy();
    });
    pipeline(req, out, (e) => {
      if (e || got < f.size) {
        fs.rm(f.path, { force: true }, () => {});
        f.path = '';
        if (!res.headersSent) json(res, 500, { message: 'Upload failed' });
        return;
      }
      f.done = true;
      json(res, 200);
      if (session === s && Object.values(s.files).every((x) => x.done)) {
        const list = Object.values(s.files).map((x) => x.path);
        clearTimeout(s.timer);
        session = null;
        opts.onReceived(list, s.peer);
        opts.onChange();
      }
    });
    return undefined;
  }
  if (u.pathname === `${API}/cancel` && req.method === 'POST') {
    if (session && session.id === u.searchParams.get('sessionId')) endSession('cancel');
    return json(res, 200);
  }
  return json(res, 404, { message: 'Not found' });
}

// ---------- запуск ----------

async function start(o) {
  opts = o;
  stop();
  error = '';
  fs.mkdirSync(opts.dataDir, { recursive: true });
  const cert = await loadCert();
  info = {
    alias: opts.alias || os.hostname(), version: '2.1', deviceModel: 'Windows', deviceType: 'desktop',
    fingerprint: cert.fingerprint, port: opts.port || PORT, protocol: 'https', download: false,
  };
  await new Promise((resolve, reject) => {
    server = https.createServer({ pfx: cert.pfx, passphrase: cert.passphrase }, (req, res) => handle(req, res).catch(() => { try { json(res, 500, {}); } catch { /* ответ начат */ } }));
    server.once('error', (e) => { server = null; reject(e.code === 'EADDRINUSE' ? new Error('Порт 53317 занят — закройте LocalSend на компьютере') : e); });
    server.listen(opts.port || PORT, opts.host || '0.0.0.0', resolve);
  });
  if (opts.noUdp) { opts.onChange(); return; }
  udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (b, r) => onUdp(b, r).catch(() => {}));
  udp.on('error', (e) => { error = 'UDP: ' + e.message; opts.onChange(); });
  await new Promise((resolve) => udp.bind(opts.port || PORT, () => {
    const lan = lanAddress();
    try {
      if (lan) { udp.addMembership(GROUP, lan); udp.setMulticastInterface(lan); } else udp.addMembership(GROUP);
    } catch (e) { error = 'Мультикаст: ' + e.message; }
    resolve();
  }));
  announce(true);
  announceTimer = setInterval(() => {
    for (const [k, p] of peers) if (Date.now() - p.seen > PEER_TTL_MS) peers.delete(k);
    announce(true);
  }, 60000);
  opts.onChange();
}

function stop() {
  clearInterval(announceTimer);
  announceTimer = null;
  endSession();
  if (server) server.close();
  server = null;
  if (udp) { try { udp.close(); } catch { /* уже закрыт */ } }
  udp = null;
  peers = new Map();
}

// Отправка файлов на телефон: телефон показывает запрос, после согласия — загрузка по одному.
async function send(fingerprint, paths, onProgress = () => {}) {
  const peer = peers.get(fingerprint);
  if (!peer) throw new Error('Телефон не найден — откройте LocalSend на телефоне и нажмите «Обновить»');
  if (sending) throw new Error('Уже идёт отправка');
  const files = {};
  const list = paths.map((p, i) => {
    const st = fs.statSync(p);
    const id = 'f' + i + '-' + crypto.randomBytes(4).toString('hex');
    files[id] = { id, fileName: path.basename(p), size: st.size, fileType: mimeOf(p) };
    return { id, path: p, size: st.size };
  });
  const total = list.reduce((a, f) => a + f.size, 0);
  sending = { peer: peer.alias, total, done: 0, file: '' };
  opts.onChange();
  try {
    const r = await request(peer, 'POST', `${API}/prepare-upload`, { info, files }, { timeout: 120000 });
    if (r.status === 204) return { sent: 0 };
    if (r.status === 403) throw new Error('Телефон отклонил передачу');
    if (r.status === 409) throw new Error('Телефон занят другой передачей');
    if (r.status !== 200 || !r.data || !r.data.sessionId) throw new Error('Телефон ответил ' + r.status);
    for (const f of list) {
      const token = r.data.files[f.id];
      if (!token) continue;
      sending.file = path.basename(f.path);
      const rs = fs.createReadStream(f.path);
      rs.on('data', (c) => { sending.done += c.length; onProgress({ ...sending }); });
      const q = `${API}/upload?sessionId=${encodeURIComponent(r.data.sessionId)}&fileId=${encodeURIComponent(f.id)}&token=${encodeURIComponent(token)}`;
      const up = await request(peer, 'POST', q, null, { stream: rs, length: f.size, timeout: 60000 });
      if (up.status !== 200) throw new Error(`Не удалось отправить ${sending.file}: ${up.status}`);
    }
    return { sent: list.length };
  } finally {
    sending = null;
    opts.onChange();
  }
}

function overview() {
  return {
    running: !!server, error, alias: info ? info.alias : '', fingerprint: info ? info.fingerprint.slice(0, 12) : '',
    peers: [...peers.values()].sort((a, b) => b.seen - a.seen).map(({ alias, deviceModel, deviceType, fingerprint, ip }) => ({ alias, deviceModel, deviceType, fingerprint, ip })),
    receiving: session ? { peer: session.peer.alias, total: session.total, received: session.received } : null,
    sending: sending ? { ...sending } : null,
  };
}

module.exports = { start, stop, send, announce, overview, lanAddress, safeName, uniquePath, textMessage, mimeOf, _handle: handle, _setInfo: (i, o) => { info = i; opts = o; } };
