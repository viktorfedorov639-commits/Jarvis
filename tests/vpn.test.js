// VPN: разбор подписок и ссылок (как в Happ), сборка конфига Xray с туннелем нейросетей и основным VPN.
const test = require('node:test');
const assert = require('node:assert');
const links = require('../src/modules/vpn/links');
const config = require('../src/modules/vpn/config');
const core = require('../src/modules/vpn/core');

const UUID = '5783a3e7-e373-51cd-8642-c83782b807c5';
const REALITY = `vless://${UUID}@1.2.3.4:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.google.com&fp=chrome&pbk=PUBKEY123&sid=abcd&spx=%2F&type=tcp#%F0%9F%87%A9%F0%9F%87%AA%20Germany`;
const XHTTP = `vless://${UUID}@nl.example.com:8443?type=xhttp&security=tls&sni=nl.example.com&alpn=h2%2Chttp%2F1.1&path=%2Fxh&mode=auto&host=nl.example.com&extra=%7B%22xPaddingBytes%22%3A%22100-1000%22%7D#NL%20XHTTP`;
const VMESS = 'vmess://' + Buffer.from(JSON.stringify({ v: '2', ps: 'US vmess', add: 'us.example.com', port: '443', id: UUID, aid: '0', scy: 'auto', net: 'ws', type: 'none', host: 'us.example.com', path: '/ws', tls: 'tls', sni: 'us.example.com' })).toString('base64');
const TROJAN = 'trojan://p%40ss@fi.example.com:443?security=tls&type=ws&path=%2Ftr&sni=fi.example.com#Finland';
const SS = 'ss://' + Buffer.from('chacha20-ietf-poly1305:secret').toString('base64url') + '@5.6.7.8:8388#SS';
const SS_OLD = 'ss://' + Buffer.from('aes-256-gcm:pw@9.9.9.9:1234').toString('base64') + '#Old';
const HY2 = 'hysteria2://pw@hy.example.com:443?sni=hy.example.com#HY2';

test('ссылки: VLESS Reality с Vision', () => {
  const s = links.parseLink(REALITY);
  assert.strictEqual(s.name, '🇩🇪 Germany');
  assert.deepStrictEqual([s.protocol, s.address, s.port, s.id, s.flow, s.net, s.security, s.sni, s.pbk, s.sid, s.spx],
    ['vless', '1.2.3.4', 443, UUID, 'xtls-rprx-vision', 'raw', 'reality', 'www.google.com', 'PUBKEY123', 'abcd', '/']);
});

test('ссылки: VLESS XHTTP, VMess, Trojan, Shadowsocks (оба формата)', () => {
  const x = links.parseLink(XHTTP);
  assert.deepStrictEqual([x.net, x.security, x.path, x.mode, x.host, x.alpn], ['xhttp', 'tls', '/xh', 'auto', 'nl.example.com', 'h2,http/1.1']);
  assert.deepStrictEqual(x.extra, { xPaddingBytes: '100-1000' });
  const v = links.parseLink(VMESS);
  assert.deepStrictEqual([v.protocol, v.name, v.address, v.port, v.net, v.security, v.path], ['vmess', 'US vmess', 'us.example.com', 443, 'websocket', 'tls', '/ws']);
  const t = links.parseLink(TROJAN);
  assert.deepStrictEqual([t.password, t.net, t.security, t.path], ['p@ss', 'websocket', 'tls', '/tr']);
  const s = links.parseLink(SS);
  assert.deepStrictEqual([s.method, s.password, s.address, s.port], ['chacha20-ietf-poly1305', 'secret', '5.6.7.8', 8388]);
  const o = links.parseLink(SS_OLD);
  assert.deepStrictEqual([o.method, o.password, o.address, o.port, o.name], ['aes-256-gcm', 'pw', '9.9.9.9', 1234, 'Old']);
});

test('подписка: base64-список, неподдерживаемые пропускаются, дубликаты убираются', () => {
  const body = Buffer.from([REALITY, XHTTP, VMESS, TROJAN, SS, HY2, REALITY, 'мусор'].join('\n')).toString('base64');
  const r = links.parseSubscription(body);
  assert.deepStrictEqual(r.servers.map((s) => s.protocol), ['vless', 'vless', 'vmess', 'trojan', 'shadowsocks']);
  assert.strictEqual(r.skipped.length, 2);
  assert.match(r.skipped[0].reason, /hysteria2/);
  // Обычный текст (не base64) тоже понимается.
  assert.strictEqual(links.parseSubscription([TROJAN, SS].join('\r\n')).servers.length, 2);
});

test('подписка: Xray JSON (как отдают панели для Happ)', () => {
  const ob = { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'json.example.com', port: 443, users: [{ id: UUID }] }] }, streamSettings: { network: 'xhttp' } };
  const r = links.parseSubscription(JSON.stringify([{ remarks: '🇫🇷 Paris', outbounds: [ob, { protocol: 'freedom' }] }]));
  assert.strictEqual(r.servers.length, 1);
  assert.strictEqual(r.servers[0].name, '🇫🇷 Paris');
  assert.deepStrictEqual(config.outbound(r.servers[0], 'main-out'), { ...ob, tag: 'main-out' }); // уходит в Xray как прислал провайдер
});

test('заглушки провайдера и VLESS без шифрования отсеиваются', () => {
  const stub = `vless://${UUID}@203.0.113.7:443?type=tcp&security=none#App%20not%20supported`;
  const r = links.parseSubscription(Buffer.from([stub, REALITY].join('\n')).toString('base64'));
  assert.deepStrictEqual(r.servers.map((s) => s.name), ['🇩🇪 Germany']);
  assert.strictEqual(r.skipped[0].placeholder, true);
  assert.match(r.skipped[0].reason, /заглушку «App not supported»/);
  // Обычный VLESS без TLS/Reality к публичному адресу Xray не запустит — сразу говорим об этом.
  assert.throws(() => links.parseLink(`vless://${UUID}@203.0.113.7:443?type=tcp#Plain`), /без шифрования/);
  assert.strictEqual(links.parseLink(`vless://${UUID}@192.168.1.5:443?type=tcp#LAN`).address, '192.168.1.5');
  // Уже сохранённая заглушка тоже не годится для запуска.
  assert.strictEqual(links.usable({ protocol: 'vless', name: 'App not supported', address: '1.1.1.1', port: 443, net: 'raw', security: 'none' }), false);
  assert.strictEqual(links.usable(links.parseLink(REALITY)), true);
  assert.strictEqual(links.isKeyText('  vless://abc'), true);
  assert.strictEqual(links.isKeyText('https://sub.example.com'), false);
});

test('подписка с одними заглушками — понятное объяснение, а не «нет серверов»', async () => {
  const real = global.fetch;
  global.fetch = async () => new Response(Buffer.from(`vless://${UUID}@203.0.113.7:443?type=tcp&security=none#App%20not%20supported`).toString('base64'), { status: 200 });
  try {
    await assert.rejects(core.fetchSubscription('https://sub.example.com/x'), /не отдаёт серверы этому приложению/);
  } finally {
    global.fetch = real;
  }
});

test('заголовки подписки: трафик, срок, название', () => {
  assert.deepStrictEqual(links.parseUserinfo('upload=100; download=2048; total=107374182400; expire=1798761600'),
    { upload: 100, download: 2048, total: 107374182400, expire: 1798761600 });
  assert.strictEqual(links.profileTitle('base64:' + Buffer.from('Мой VPN').toString('base64')), 'Мой VPN');
  assert.strictEqual(links.profileTitle('Plain'), 'Plain');
});

test('конфиг Xray: туннель нейросетей и основной VPN на разных серверах', () => {
  const de = links.parseLink(REALITY);
  const nl = links.parseLink(XHTTP);
  const c = config.build({ ai: { server: de, port: 20810 }, main: { server: nl, port: 20809, ruDirect: true } });
  assert.deepStrictEqual(c.inbounds.map((i) => [i.tag, i.port, i.protocol, i.listen]), [['ai-in', 20810, 'http', '127.0.0.1'], ['main-in', 20809, 'http', '127.0.0.1']]);
  const ai = c.outbounds.find((o) => o.tag === 'ai-out');
  assert.deepStrictEqual(ai.settings, { address: '1.2.3.4', port: 443, id: UUID, encryption: 'none', flow: 'xtls-rprx-vision' });
  assert.deepStrictEqual(ai.streamSettings, {
    method: 'raw', security: 'reality',
    realitySettings: { serverName: 'www.google.com', fingerprint: 'chrome', password: 'PUBKEY123', shortId: 'abcd', spiderX: '/' },
  });
  const main = c.outbounds.find((o) => o.tag === 'main-out');
  assert.deepStrictEqual(main.streamSettings.xhttpSettings, { path: '/xh', mode: 'auto', host: 'nl.example.com', extra: { xPaddingBytes: '100-1000' } });
  assert.deepStrictEqual(main.streamSettings.tlsSettings.alpn, ['h2', 'http/1.1']);
  // Нейросети всегда в свой выход; основной трафик: Россия напрямую, остальное — в VPN.
  assert.deepStrictEqual(c.routing.rules.map((r) => [r.inboundTag[0], r.outboundTag]), [['ai-in', 'ai-out'], ['main-in', 'direct'], ['main-in', 'direct'], ['main-in', 'main-out']]);
  assert.strictEqual(c.routing.domainStrategy, 'IPIfNonMatch');
});

test('конфиг Xray: только туннель нейросетей (основной VPN выключен)', () => {
  const c = config.build({ ai: { server: links.parseLink(VMESS), port: 1 } });
  assert.deepStrictEqual(c.inbounds.map((i) => i.tag), ['ai-in']);
  assert.deepStrictEqual(c.outbounds.map((o) => o.tag), ['ai-out', 'direct', 'block']);
  assert.deepStrictEqual(c.outbounds[0].streamSettings.wsSettings, { path: '/ws', host: 'us.example.com' });
  assert.throws(() => config.build({}), /Нечего запускать/);
});

test('загрузка подписки: happ://add, заголовки, понятные ошибки', async () => {
  const real = global.fetch;
  let seenUA = '';
  global.fetch = async (url, opts) => {
    seenUA = opts.headers['user-agent'];
    return new Response(Buffer.from([REALITY, SS].join('\n')).toString('base64'), {
      status: 200,
      headers: { 'subscription-userinfo': 'upload=1; download=2; total=3; expire=4', 'profile-title': 'base64:' + Buffer.from('Provider').toString('base64'), 'profile-update-interval': '6' },
    });
  };
  try {
    const r = await core.fetchSubscription('happ://add/https://sub.example.com/sub/abc');
    assert.strictEqual(r.url, 'https://sub.example.com/sub/abc');
    assert.deepStrictEqual([r.title, r.interval, r.servers.length, r.info.total], ['Provider', 6, 2, 3]);
    assert.match(seenUA, /^DeskPilot\//); // представляемся своим именем
    await assert.rejects(core.fetchSubscription('happ://crypt4/AAAA'), /зашифрованная ссылка Happ/);
    await assert.rejects(core.fetchSubscription('sub.example.com'), /https:\/\//);
  } finally {
    global.fetch = real;
  }
});
