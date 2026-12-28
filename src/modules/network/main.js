// Сеть: задержка, джиттер и потери до роутера, интернета и сервера игры; трасса до узла; итоги игровых сессий.
// Пинг (ICMP) — через отдельный процесс NetProbe.ps1. Для сайтов — время ответа на HTTP-запрос по уже открытому
// соединению: VPN-туннели (Happ, xray TUN) не пропускают ICMP и сами «подтверждают» TCP-соединение,
// поэтому честно измерить путь через них можно только по ответу сервера.
const http = require('http');
const https = require('https');
const { Notification } = require('electron');
const probe = require('./probe');
const { stats, grade, parseTarget, traceHops } = require('./logic');

const KEEP = 300; // замеров на цель (5 минут при шаге 1 с)
const STEP_MS = 1000;
const GAME_POLL_MS = 15000;
const GAMES = ['aces']; // War Thunder

let ctx = null;
let timer = null;
let gameTimer = null;
let viewers = 0;
let samples = new Map(); // id цели → [{ t, ms }]
let gateway = '';
let route = null; // { via, viaPhysical }
let game = null; // { name, since, conns, samples: Map }
let tracing = null;
let busy = false;
const agents = new Map();

const cfg = () => ctx.settings.get().network;
const histFile = () => ctx.store.dataPath('network', 'sessions.json');
const idOf = (t) => `${t.kind}:${t.host}`;

function targets() {
  const list = (cfg().targets || []).map((t) => ({ ...t, id: idOf(t) }));
  if (game) {
    for (const c of game.conns.slice(0, 2)) list.push({ kind: 'icmp', host: c.addr, name: `Сервер ${game.label}`, id: `icmp:${c.addr}`, game: true });
  }
  return list;
}

function push(id, ms) {
  const list = samples.get(id) || [];
  list.push({ t: Date.now(), ms });
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  samples.set(id, list);
  if (game) {
    const g = game.samples.get(id) || [];
    g.push({ ms });
    game.samples.set(id, g);
  }
}

// HTTP-замер: HEAD по keep-alive соединению; первый ответ (установка соединения через VPN) не считаем.
function httpRtt(url) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? https : http;
  if (!agents.has(url)) agents.set(url, { agent: new mod.Agent({ keepAlive: true, maxSockets: 1 }), warm: false });
  const a = agents.get(url);
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = mod.request(url, { method: 'HEAD', agent: a.agent, timeout: 2000, headers: { 'User-Agent': 'DeskPilot-netcheck' } }, (res) => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      res.resume();
      const warm = a.warm;
      a.warm = true;
      resolve(warm ? Math.round(ms) : undefined);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => { a.warm = false; resolve(null); });
    req.end();
  });
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const list = targets();
    const icmp = list.filter((t) => t.kind === 'icmp').map((t) => ({ id: t.id, host: t.host === 'gateway' ? gateway : t.host }));
    const [pings, https2] = await Promise.all([
      icmp.length ? probe.ping(icmp.filter((t) => t.host).map((t) => ({ host: t.host })), 1000).catch(() => []) : [],
      Promise.all(list.filter((t) => t.kind === 'http').map(async (t) => [t.id, await httpRtt(t.host)])),
    ]);
    for (const t of icmp) {
      const r = (pings || []).find((p) => p.host === t.host);
      push(t.id, r && r.status === 'Success' ? r.ms : null);
    }
    for (const [id, ms] of https2) if (ms !== undefined) push(id, ms);
    ctx.emit('network', 'tick', api.overview());
  } finally {
    busy = false;
  }
}

function running() {
  return viewers > 0 || cfg().background || (game && cfg().duringGame !== false);
}

function sync() {
  if (running() && !timer) {
    timer = setInterval(tick, STEP_MS);
    tick();
  } else if (!running() && timer) {
    clearInterval(timer);
    timer = null;
  }
}

async function refreshGateway() {
  try {
    const g = await probe.gateways();
    const phys = (g.list || []).find((x) => x.physical) || (g.list || [])[0];
    gateway = phys ? phys.gw : '';
    route = { via: g.via || '', viaPhysical: !!g.viaPhysical };
  } catch { /* помощник перезапускается */ }
}

// Игра запущена? Тогда меряем и её сервер (TCP-адреса процесса) и пишем итоги сессии.
async function gameCheck() {
  let r = null;
  try { r = await probe.conns(GAMES); } catch { return; }
  if (r && r.running && !game) {
    game = { name: r.name, label: r.name === 'aces' ? 'War Thunder' : r.name, since: Date.now(), conns: r.conns || [], samples: new Map() };
    sync();
  } else if (r && r.running && game) {
    // Сервер боя меняется от матча к матчу — берём свежие адреса.
    if ((r.conns || []).length) game.conns = r.conns;
  } else if ((!r || !r.running) && game) {
    finishGame();
  }
}

function finishGame() {
  const g = game;
  game = null;
  sync();
  if (Date.now() - g.since < 5 * 60000) return; // короче 5 минут — не сессия
  const names = new Map(targets().map((t) => [t.id, t.name]));
  const summary = [...g.samples.entries()].map(([id, s]) => ({ id, name: names.get(id) || id.replace(/^\w+:/, ''), ...stats(s) }))
    .filter((s) => s.count >= 30);
  const data = ctx.store.readJSON(histFile(), { sessions: [] });
  data.sessions.unshift({ game: g.label, start: g.since, end: Date.now(), summary });
  data.sessions = data.sessions.slice(0, 50);
  ctx.store.writeJSON(histFile(), data);
  const bad = summary.filter((s) => grade(s) === 'bad');
  if (bad.length && Notification.isSupported()) {
    new Notification({ title: `📶 ${g.label}: сеть была нестабильной`, body: bad.map((s) => `${s.name}: ${s.avg ?? '—'} мс, потери ${s.loss}%`).join('\n') }).show();
  }
}

const api = {
  overview() {
    return {
      running: !!timer, background: !!cfg().background, duringGame: cfg().duringGame !== false, gateway, route,
      game: game ? { label: game.label, since: game.since, servers: game.conns.slice(0, 2).map((c) => `${c.addr}:${c.port}`) } : null,
      targets: targets().map((t) => {
        const s = samples.get(t.id) || [];
        const st = stats(s.slice(-60));
        return { ...t, shown: t.host === 'gateway' ? gateway || 'роутер' : t.host, stats: st, grade: grade(st), series: s.slice(-120).map((x) => x.ms) };
      }),
      tracing: tracing ? { host: tracing.host, step: tracing.step } : null,
    };
  },
  // Раздел открыт — меряем; закрыт — перестаём (если не включён фоновый режим).
  async watch(on) {
    viewers = Math.max(0, viewers + (on ? 1 : -1));
    if (on) await refreshGateway();
    sync();
    return api.overview();
  },
  add(input, name) {
    const t = parseTarget(input, name);
    const list = cfg().targets || [];
    if (list.some((x) => idOf(x) === idOf(t))) throw new Error('Такой адрес уже есть');
    ctx.settings.update({ network: { targets: [...list, t] } });
    return api.overview();
  },
  remove(id) {
    ctx.settings.update({ network: { targets: (cfg().targets || []).filter((x) => idOf(x) !== id) } });
    samples.delete(id);
    return api.overview();
  },
  setOptions(o) {
    const p = {};
    if ('background' in o) p.background = !!o.background;
    if ('duringGame' in o) p.duringGame = !!o.duringGame;
    ctx.settings.update({ network: p });
    sync();
    return api.overview();
  },
  // Трасса (как MTR): узлы по TTL, затем по 10 пингов каждому узлу.
  async trace(host) {
    if (tracing) throw new Error('Трасса уже строится');
    const h = host === 'gateway' ? gateway : String(host || '');
    if (!h || /^https?:/i.test(h)) throw new Error('Трасса строится только до адреса (не ссылки)');
    tracing = { host: h, step: 'поиск узлов' };
    ctx.emit('network', 'tick', api.overview());
    try {
      const rounds = [];
      for (let r = 0; r < 2; r++) {
        rounds.push(await probe.ping(Array.from({ length: 30 }, (_, i) => ({ host: h, ttl: i + 1 })), 1500));
      }
      const addrs = [...new Set(rounds.flat().map((x) => x.addr).filter((a) => a && a !== '0.0.0.0'))];
      const pings = Object.fromEntries(addrs.map((a) => [a, []]));
      for (let i = 0; i < 10; i++) {
        tracing.step = `замер узлов ${i + 1}/10`;
        ctx.emit('network', 'tick', api.overview());
        const res = await probe.ping(addrs.map((a) => ({ host: a })), 1000);
        for (const x of res) pings[x.host].push(x.status === 'Success' ? x.ms : null);
      }
      return { host: h, ...traceHops(rounds, pings), viaVpn: route && !route.viaPhysical ? route.via : '' };
    } finally {
      tracing = null;
      ctx.emit('network', 'tick', api.overview());
    }
  },
  sessions() {
    return ctx.store.readJSON(histFile(), { sessions: [] }).sessions;
  },
};

module.exports = {
  id: 'network',
  api,
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('network');
    probe.restart();
    // Шлюз узнаём в фоне: PowerShell-опрос не должен задерживать запуск модуля и остальных.
    refreshGateway().then(() => { if (viewers) ctx.emit('network', 'tick', api.overview()); }).catch(() => {});
    gameTimer = setInterval(() => gameCheck().catch(() => {}), GAME_POLL_MS);
    sync();
  },
  async stop() {
    clearInterval(gameTimer);
    viewers = 0;
    if (game) finishGame();
    clearInterval(timer);
    timer = null;
    for (const a of agents.values()) a.agent.destroy();
    agents.clear();
    probe.stop();
  },
};
