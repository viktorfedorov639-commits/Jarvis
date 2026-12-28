// Разбор подписок и ссылок серверов (формат Xray, как в Happ / v2rayN):
// vless://, vmess://, trojan://, ss:// и Xray JSON-конфиги. Без Electron — проверяется тестами.
const crypto = require('crypto');

const SUPPORTED_NET = { tcp: 'raw', raw: 'raw', ws: 'websocket', websocket: 'websocket', grpc: 'grpc', gun: 'grpc', xhttp: 'xhttp', splithttp: 'xhttp', httpupgrade: 'httpupgrade', kcp: 'mkcp', mkcp: 'mkcp' };

function b64decode(s) {
  const t = String(s).trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  return Buffer.from(t + '='.repeat((4 - (t.length % 4)) % 4), 'base64').toString('utf8');
}

function isBase64(s) {
  const t = String(s).trim().replace(/\s+/g, '');
  return t.length > 8 && /^[A-Za-z0-9+/_-]+=*$/.test(t);
}

function serverId(s) {
  return crypto.createHash('sha1').update([s.protocol, s.address, s.port, s.id || s.password || '', s.name].join('|')).digest('hex').slice(0, 12);
}

function stripHost(h) {
  return String(h || '').replace(/^\[|\]$/g, ''); // IPv6 в квадратных скобках
}

// Сервер-«заглушка», которым провайдер отвечает неизвестным ему программам.
// Только явные формулировки заглушек: обычные названия вроде «Безлимит устройств | Германия»
// или «Streaming (UDP unsupported)» — это рабочие серверы, их пропускать нельзя.
const DEVICE_LIMIT = /(достигли|достигнут|исчерпан|превышен)\p{L}*\s+лимит\p{L}*\s+устройств|лимит\p{L}*\s+устройств\s+(достигнут|исчерпан|превышен)|device limit (reached|exceeded)|(reached|exceeded)( the| your)? device limit|too many devices/iu;
const PLACEHOLDER = new RegExp('^[^\\p{L}]*(not supported|unsupported)[^\\p{L}]*$|app(lication)? (is )?(not supported|unsupported)|unsupported (app|client)|update (the |your )?app|обновите прилож|приложение не поддерживается|клиент не поддерживается|используйте прилож|' + DEVICE_LIMIT.source, 'iu');

function isPrivate(host) {
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost$|::1$|fc|fd)/i.test(host);
}

function finish(s) {
  s.port = Number(s.port);
  if (!s.address || !(s.port > 0 && s.port < 65536)) throw new Error('нет адреса или порта');
  s.net = SUPPORTED_NET[String(s.net || 'tcp').toLowerCase()];
  if (!s.net) throw new Error('транспорт не поддерживается');
  s.name = String(s.name || `${s.address}:${s.port}`).trim().slice(0, 120);
  if (PLACEHOLDER.test(s.name)) throw Object.assign(new Error(`провайдер прислал заглушку «${s.name}» вместо сервера`), { placeholder: true, deviceLimit: DEVICE_LIMIT.test(s.name) });
  // Xray запрещает VLESS без TLS/Reality к публичному адресу — такой сервер не запустится.
  if (s.protocol === 'vless' && !s.outbound && !['tls', 'reality'].includes(s.security) && !isPrivate(s.address) && (!s.encryption || s.encryption === 'none')) {
    throw new Error('VLESS без шифрования (TLS/Reality) — Xray такой сервер не запустит');
  }
  s.key = serverId(s);
  return s;
}

// Общие параметры транспорта и шифрования из query-строки ссылки.
function fromQuery(q) {
  const g = (k) => q.get(k) ?? '';
  let extra = null;
  if (g('extra')) {
    try { extra = JSON.parse(g('extra')); } catch { /* повреждённый extra — без него */ }
  }
  return {
    net: g('type') || 'tcp',
    security: g('security') || 'none',
    sni: g('sni') || g('peer'),
    fp: g('fp'),
    alpn: g('alpn'),
    pbk: g('pbk'),
    sid: g('sid'),
    spx: g('spx'),
    pqv: g('pqv'),
    flow: g('flow'),
    path: g('path') || g('serviceName'),
    host: g('host'),
    serviceName: g('serviceName') || g('path'),
    mode: g('mode'),
    headerType: g('headerType'),
    allowInsecure: g('allowInsecure') === '1' || g('insecure') === '1',
    extra,
  };
}

function parseUrlLike(link, protocol) {
  const u = new URL(link.replace(/^[a-z0-9]+:\/\//i, 'http://'));
  const name = decodeURIComponent(u.hash.replace(/^#/, ''));
  return { u, name };
}

function parseVless(link) {
  const { u, name } = parseUrlLike(link);
  return finish({
    protocol: 'vless', name, address: stripHost(u.hostname), port: u.port,
    id: decodeURIComponent(u.username), encryption: u.searchParams.get('encryption') || 'none',
    ...fromQuery(u.searchParams),
  });
}

function parseTrojan(link) {
  const { u, name } = parseUrlLike(link);
  const q = fromQuery(u.searchParams);
  return finish({
    protocol: 'trojan', name, address: stripHost(u.hostname), port: u.port,
    password: decodeURIComponent(u.username), ...q, security: u.searchParams.get('security') || 'tls',
  });
}

function parseVmess(link) {
  const j = JSON.parse(b64decode(link.slice('vmess://'.length)));
  const tls = String(j.tls || '').toLowerCase();
  return finish({
    protocol: 'vmess', name: j.ps, address: j.add, port: j.port, id: j.id, scy: j.scy || 'auto',
    net: j.net || 'tcp', security: tls === 'tls' || tls === 'reality' ? tls : 'none', sni: j.sni || '',
    fp: j.fp || '', alpn: j.alpn || '', path: j.path || '', host: j.host || '', serviceName: j.path || '',
    mode: j.type === 'multi' ? 'multi' : '', headerType: j.net === 'tcp' ? j.type : '', allowInsecure: false,
  });
}

// SIP002: ss://base64(method:password)@host:port#name и старый вариант ss://base64(method:password@host:port)#name
function parseSs(link) {
  let body = link.slice('ss://'.length);
  const hash = body.indexOf('#');
  const name = hash >= 0 ? decodeURIComponent(body.slice(hash + 1)) : '';
  if (hash >= 0) body = body.slice(0, hash);
  body = body.split('?')[0].replace(/\/$/, '');
  let userinfo;
  let hostport;
  if (body.includes('@')) {
    [userinfo, hostport] = [body.slice(0, body.lastIndexOf('@')), body.slice(body.lastIndexOf('@') + 1)];
    userinfo = decodeURIComponent(userinfo);
    if (!userinfo.includes(':')) userinfo = b64decode(userinfo);
  } else {
    const full = b64decode(body);
    [userinfo, hostport] = [full.slice(0, full.lastIndexOf('@')), full.slice(full.lastIndexOf('@') + 1)];
  }
  const i = userinfo.indexOf(':');
  const p = hostport.lastIndexOf(':');
  return finish({
    protocol: 'shadowsocks', name, method: userinfo.slice(0, i), password: userinfo.slice(i + 1),
    address: stripHost(hostport.slice(0, p)), port: hostport.slice(p + 1), net: 'tcp', security: 'none',
  });
}

function parseLink(line) {
  const l = line.trim();
  const scheme = (l.match(/^([a-z0-9]+):\/\//i) || [])[1]?.toLowerCase();
  if (scheme === 'vless') return parseVless(l);
  if (scheme === 'vmess') return parseVmess(l);
  if (scheme === 'trojan') return parseTrojan(l);
  if (scheme === 'ss') return parseSs(l);
  throw new Error(scheme ? `протокол ${scheme} пока не поддерживается` : 'не ссылка на сервер');
}

// Xray JSON (один конфиг или массив, как отдают панели для Happ): берём прокси-выход каждого конфига.
function fromXrayJson(data) {
  const list = Array.isArray(data) ? data : [data];
  const out = [];
  for (const cfg of list) {
    const ob = (cfg.outbounds || []).find((o) => ['vless', 'vmess', 'trojan', 'shadowsocks'].includes(o.protocol));
    if (!ob) continue;
    const st = ob.settings || {};
    const vnext = st.vnext?.[0] || st.servers?.[0] || st;
    const s = {
      protocol: ob.protocol,
      name: cfg.remarks || ob.tag || '',
      address: vnext.address,
      port: vnext.port,
      net: 'raw',
      outbound: ob, // полный исходный выход — отправляется в Xray как есть
    };
    try { out.push(finish(s)); } catch { /* пропускаем битые */ }
  }
  return out;
}

// Текст подписки → { servers, skipped: [{line, reason}] }.
function parseSubscription(text) {
  const raw = String(text || '').trim();
  if (/^[[{]/.test(raw)) {
    try { return { servers: fromXrayJson(JSON.parse(raw)), skipped: [] }; } catch { /* не JSON */ }
  }
  const body = isBase64(raw) && !raw.includes('://') ? b64decode(raw) : raw;
  const servers = [];
  const skipped = [];
  for (const line of body.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    try {
      servers.push(parseLink(line));
    } catch (e) {
      skipped.push({ line: line.slice(0, 60), reason: e.message, placeholder: !!e.placeholder, deviceLimit: !!e.deviceLimit });
    }
  }
  const seen = new Set();
  return { servers: servers.filter((s) => !seen.has(s.key) && seen.add(s.key)), skipped };
}

// Заголовок subscription-userinfo: upload=…; download=…; total=…; expire=…
function parseUserinfo(h) {
  const out = {};
  for (const part of String(h || '').split(';')) {
    const [k, v] = part.split('=').map((x) => x && x.trim());
    if (k && v && /^\d+$/.test(v)) out[k] = Number(v);
  }
  return out;
}

function profileTitle(h) {
  const t = String(h || '').trim();
  if (t.startsWith('base64:')) {
    try { return b64decode(t.slice(7)); } catch { return ''; }
  }
  return t;
}

// Годится ли сохранённый сервер для запуска (не заглушка, Xray его примет).
function usable(s) {
  try {
    finish({ ...s });
    return true;
  } catch {
    return false;
  }
}

// Текст начинается с ключа сервера (vless://, vmess://, trojan://, ss://), а не со ссылки подписки.
const isKeyText = (t) => /^\s*(vless|vmess|trojan|ss):\/\//i.test(String(t || ''));

module.exports = { usable, isKeyText, parseLink, parseSubscription, parseUserinfo, profileTitle, b64decode, fromXrayJson, SUPPORTED_NET };
