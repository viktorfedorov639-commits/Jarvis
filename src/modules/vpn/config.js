// Конфиг Xray: два независимых туннеля на одном ядре.
// - ai-in  → ai-out:   запросы нейросетей Jarvis (всегда через выбранный сервер);
// - main-in → main-out: основной VPN (системный прокси), с опцией «российские сайты напрямую».
// Формат полей — Xray 2026 (streamSettings.method, realitySettings.password).

function stream(s) {
  const st = { method: s.net, security: ['tls', 'reality'].includes(s.security) ? s.security : 'none' };
  const host = s.host || '';
  if (s.net === 'raw' && s.headerType === 'http') {
    st.rawSettings = { header: { type: 'http', request: { path: [s.path || '/'], headers: host ? { Host: host.split(',') } : {} } } };
  }
  if (s.net === 'websocket') st.wsSettings = { path: s.path || '/', ...(host && { host }) };
  if (s.net === 'httpupgrade') st.httpupgradeSettings = { path: s.path || '/', ...(host && { host }) };
  if (s.net === 'grpc') st.grpcSettings = { serviceName: s.serviceName || '', multiMode: s.mode === 'multi', ...(host && { authority: host }) };
  if (s.net === 'xhttp') st.xhttpSettings = { path: s.path || '/', mode: s.mode || 'auto', ...(host && { host }), ...(s.extra && { extra: s.extra }) };
  if (st.security === 'tls') {
    st.tlsSettings = {
      serverName: s.sni || host || s.address,
      fingerprint: s.fp || 'chrome',
      ...(s.alpn && { alpn: String(s.alpn).split(',').map((x) => x.trim()).filter(Boolean) }),
      ...(s.allowInsecure && { allowInsecure: true }),
    };
  }
  if (st.security === 'reality') {
    st.realitySettings = {
      serverName: s.sni || '',
      fingerprint: s.fp || 'chrome',
      password: s.pbk || '',
      shortId: s.sid || '',
      spiderX: s.spx || '',
      ...(s.pqv && { mldsa65Verify: s.pqv }),
    };
  }
  return st;
}

function outbound(s, tag) {
  if (s.outbound) return { ...s.outbound, tag }; // сервер из Xray JSON — как прислал провайдер
  let settings;
  if (s.protocol === 'vless') settings = { address: s.address, port: s.port, id: s.id, encryption: s.encryption || 'none', ...(s.flow && { flow: s.flow }) };
  else if (s.protocol === 'vmess') settings = { address: s.address, port: s.port, id: s.id, security: s.scy || 'auto' };
  else if (s.protocol === 'trojan') settings = { address: s.address, port: s.port, password: s.password };
  else if (s.protocol === 'shadowsocks') settings = { address: s.address, port: s.port, method: s.method, password: s.password };
  else throw new Error('Неизвестный протокол: ' + s.protocol);
  return { tag, protocol: s.protocol, settings, streamSettings: stream(s) };
}

// opts: { ai: {server, port} | null, main: {server, port, ruDirect} | null }
function build({ ai = null, main = null } = {}) {
  if (!ai && !main) throw new Error('Нечего запускать');
  const inbounds = [];
  const outbounds = [];
  const rules = [];
  if (ai) {
    inbounds.push({ tag: 'ai-in', listen: '127.0.0.1', port: ai.port, protocol: 'http', settings: {} });
    outbounds.push(outbound(ai.server, 'ai-out'));
    rules.push({ inboundTag: ['ai-in'], outboundTag: 'ai-out' });
  }
  if (main) {
    inbounds.push({
      tag: 'main-in', listen: '127.0.0.1', port: main.port, protocol: 'http', settings: {},
      sniffing: { enabled: true, destOverride: ['http', 'tls'], routeOnly: true },
    });
    outbounds.push(outbound(main.server, 'main-out'));
    if (main.ruDirect) {
      rules.push({ inboundTag: ['main-in'], domain: ['geosite:private', 'geosite:category-ru'], outboundTag: 'direct' });
      rules.push({ inboundTag: ['main-in'], ip: ['geoip:private', 'geoip:ru'], outboundTag: 'direct' });
    }
    rules.push({ inboundTag: ['main-in'], outboundTag: 'main-out' });
  }
  outbounds.push({ tag: 'direct', protocol: 'freedom' }, { tag: 'block', protocol: 'blackhole' });
  return {
    log: { loglevel: 'warning' },
    inbounds,
    outbounds,
    routing: { domainStrategy: main?.ruDirect ? 'IPIfNonMatch' : 'AsIs', rules },
  };
}

module.exports = { build, outbound, stream };
