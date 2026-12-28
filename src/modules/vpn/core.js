// Ядро Xray: скачивание, запуск с конфигом, остановка; загрузка подписки; пинг серверов.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { Readable } = require('stream');
const links = require('./links');

const RELEASES = 'https://api.github.com/repos/XTLS/Xray-core/releases?per_page=10';
const ASSET = 'Xray-windows-64.zip';
const FALLBACK = 'https://github.com/XTLS/Xray-core/releases/download/v26.10.31/Xray-windows-64.zip';
// DeskPilot представляется своим именем (на ядре Xray). Панели отдают обычные ссылки или Xray JSON — понимаем оба.
const SUB_UA = 'DeskPilot/1.0 (Xray-core)';
const PLACEHOLDER_HELP = 'Провайдер не отдаёт серверы этому приложению: вместо них пришла заглушка. Обычно так бывает, если он разрешает только свои приложения (например, Happ) или привязывает подписку к устройству. Возьмите у провайдера ключ сервера для других приложений (vless://…) или ссылку «для v2rayN / других клиентов» и вставьте её сюда.';
const DEVICE_LIMIT_HELP = 'Провайдер пишет: «достигнут лимит устройств». Подписка привязана к устройствам, и DeskPilot считается новым устройством. Удалите старое или ненужное устройство в боте или личном кабинете провайдера (раздел «Устройства» / HWID) либо увеличьте лимит — затем нажмите «Добавить» ещё раз.';

// Идентификатор устройства для панелей с привязкой подписки к устройствам (Remnawave и др.: заголовок
// x-hwid). Свой для DeskPilot на этом ПК и постоянный — провайдер видит его как отдельное устройство.
let hwidCache = '';
function hwid() {
  if (hwidCache) return hwidCache;
  const crypto = require('crypto');
  const os = require('os');
  const nic = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.mac && i.mac !== '00:00:00:00:00:00');
  const seed = [os.hostname(), os.userInfo().username, nic ? nic.mac : '', os.cpus()[0]?.model || ''].join('|');
  hwidCache = 'dp' + crypto.createHash('sha256').update('deskpilot-hwid|' + seed).digest('hex').slice(0, 30);
  return hwidCache;
}
function subHeaders() {
  const os = require('os');
  return { 'user-agent': SUB_UA, accept: '*/*', 'x-hwid': hwid(), 'x-device-os': 'Windows', 'x-ver-os': os.release(), 'x-device-model': 'DeskPilot ' + os.hostname().slice(0, 30) };
}

let dir = '';
let proc = null;
let tail = [];
let exitInfo = '';

function init(d) {
  dir = d;
  fs.mkdirSync(dir, { recursive: true });
}

const exe = () => path.join(dir, 'xray', 'xray.exe');
const installed = () => fs.existsSync(exe());

async function install(onProgress = () => {}) {
  let url = FALLBACK;
  try {
    const res = await fetch(RELEASES, { headers: { 'user-agent': 'DeskPilot', accept: 'application/vnd.github+json' } });
    if (res.ok) {
      for (const r of await res.json()) {
        const a = !r.prerelease && (r.assets || []).find((x) => x.name === ASSET);
        if (a) { url = a.browser_download_url; break; }
      }
    }
  } catch { /* запасная ссылка */ }
  const zip = path.join(dir, ASSET);
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'DeskPilot' } });
  if (!res.ok) throw new Error('Не удалось скачать Xray: HTTP ' + res.status);
  const total = Number(res.headers.get('content-length') || 0);
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zip + '.part');
    const src = Readable.fromWeb(res.body);
    src.on('data', (c) => { got += c.length; onProgress({ got, total }); });
    src.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    src.pipe(out);
  });
  fs.renameSync(zip + '.part', zip);
  const target = path.join(dir, 'xray');
  fs.mkdirSync(target, { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  await new Promise((resolve, reject) => execFile(tar, ['-xf', zip, '-C', target], { windowsHide: true }, (e) => (e ? reject(e) : resolve())));
  fs.rmSync(zip, { force: true });
  if (!installed()) throw new Error('В архиве нет xray.exe');
  return url;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function waitPort(port, ms = 8000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (!proc) return reject(new Error(exitInfo || 'Xray завершился при запуске'));
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() > until) reject(new Error('Xray не открыл порт за отведённое время'));
        else setTimeout(tryOnce, 200);
      });
    };
    tryOnce();
  });
}

// Запуск Xray с готовым конфигом; ждём, пока откроются локальные порты.
async function start(config, ports) {
  stop();
  if (!installed()) throw new Error('Ядро Xray не скачано — нажмите «Скачать ядро» в разделе VPN');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(config, null, 1), 'utf8');
  tail = [];
  exitInfo = '';
  proc = spawn(exe(), ['run', '-c', file], { cwd: path.dirname(exe()), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d) => {
    tail.push(String(d));
    if (tail.length > 40) tail.shift();
  };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  const me = proc;
  proc.on('exit', (code) => {
    exitInfo = `Xray остановился (код ${code}). ${tail.join('').slice(-500)}`;
    if (proc === me) proc = null;
    // Сбой — только если Xray уже работал и мы его не останавливали. Ошибка запуска (плохой конфиг)
    // обрабатывается в start() и не должна вызывать бесконечные перезапуски.
    if (!me.stoppedByUs && me.ready) module.exports.onExit?.(exitInfo);
  });
  for (const p of ports) await waitPort(p);
  me.ready = true;
}

function stop() {
  const p = proc;
  proc = null;
  if (p) {
    p.stoppedByUs = true;
    try { p.kill(); } catch { /* уже остановлен */ }
  }
}

const running = () => !!proc;
const log = () => tail.join('').slice(-2000);

// Подписка: ссылка из кабинета провайдера (https://…) или happ://add/https://…
async function fetchSubscription(rawUrl) {
  let url = String(rawUrl || '').trim().replace(/^happ:\/\/add\//i, '');
  if (/^happ:\/\/crypt/i.test(url)) throw new Error('Это зашифрованная ссылка Happ — возьмите у провайдера обычную ссылку подписки (https://…)');
  if (!/^https?:\/\//i.test(url)) throw new Error('Ссылка подписки должна начинаться с https://');
  const res = await fetch(url, { headers: subHeaders(), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('Подписка не загрузилась: HTTP ' + res.status);
  const text = await res.text();
  const parsed = links.parseSubscription(text);
  if (!parsed.servers.length) {
    if (parsed.skipped.some((x) => x.deviceLimit)) throw new Error(DEVICE_LIMIT_HELP);
    if (parsed.skipped.some((x) => x.placeholder)) throw new Error(PLACEHOLDER_HELP);
    throw new Error('В подписке нет поддерживаемых серверов' + (parsed.skipped[0] ? ` (${parsed.skipped[0].reason})` : ''));
  }
  const h = (k) => res.headers.get(k);
  return {
    url,
    title: links.profileTitle(h('profile-title')),
    info: links.parseUserinfo(h('subscription-userinfo')),
    interval: Number(h('profile-update-interval')) || 12,
    servers: parsed.servers,
    skipped: parsed.skipped,
  };
}

// Пинг: время TCP-подключения к серверу (мс) или null.
function ping(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect({ host, port, timeout });
    const done = (v) => { s.destroy(); resolve(v); };
    s.once('connect', () => done(Date.now() - t0));
    s.once('timeout', () => done(null));
    s.once('error', () => done(null));
  });
}

module.exports = { PLACEHOLDER_HELP, DEVICE_LIMIT_HELP, hwid, subHeaders, init, installed, install, start, stop, running, log, freePort, fetchSubscription, ping, onExit: null };
