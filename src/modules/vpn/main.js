// VPN: подписки (как в Happ), выбор серверов, основной VPN кнопкой (системный прокси Windows)
// и постоянный туннель для нейросетей Jarvis — каждый со своим сервером, на одном ядре Xray.
const aifetch = require('../../main/aifetch');
const core = require('./core');
const config = require('./config');
const links = require('./links');

const MANUAL = 'manual'; // «подписка» для ключей, вставленных вручную

const BYPASS = 'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*;<local>';
const REFRESH_CHECK_MS = 3600000;

let ctx = null;
let data = { subs: [] };
let state = { status: 'off', error: '', ai: null, main: null, installing: null, pings: {} };
let applying = Promise.resolve();
let timer = null;
let crashes = 0; // подряд идущие сбои Xray (для паузы между перезапусками)
let startedAt = 0;

const file = () => ctx.store.dataPath('vpn', 'subs.json');
const cfg = () => ctx.settings.get().vpn;
const save = () => ctx.store.writeJSON(file(), data);
const patchCfg = (p) => ctx.settings.update({ vpn: p });

function emit() {
  ctx.emit('vpn', 'state', overview());
  require('../../main/tray').refresh();
}

function servers() {
  // Заглушки провайдера и серверы, которые Xray не примет, в список не попадают.
  return data.subs.flatMap((s) => s.servers.filter(links.usable).map((x) => ({ ...x, sub: s.id })));
}

function pick(key) {
  const list = servers();
  return list.find((s) => s.key === key) || list[0] || null;
}

const brief = (s) => (s ? { key: s.key, name: s.name, protocol: s.protocol, net: s.net, security: s.security, address: s.address, port: s.port } : null);

function overview() {
  const c = cfg();
  return {
    ...state,
    installed: core.installed(),
    running: core.running(),
    settings: c,
    subs: data.subs.map((s) => {
      const count = s.servers.filter(links.usable).length;
      const placeholder = count === 0 && (s.servers.length > 0 || (s.skipped || []).some((x) => x.placeholder));
      return { id: s.id, url: s.url, manual: s.id === MANUAL, title: s.title, info: s.info, updated: s.updated, count, skipped: s.skipped || [], hint: !placeholder ? '' : (s.skipped || []).some((x) => x.deviceLimit) ? core.DEVICE_LIMIT_HELP : core.PLACEHOLDER_HELP };
    }),
    servers: servers().map(brief),
    log: state.error ? core.log() : '',
  };
}

async function clearProxyIfOurs() {
  if (!cfg().proxyOwned) return;
  // Флаг снимаем только после успеха: иначе в Windows остаётся прокси на мёртвый порт (нет интернета),
  // а DeskPilot считает, что всё убрано. При неудаче (помощник ещё не готов) повторяем.
  try {
    await ctx.winhelper.sysProxy(false);
    patchCfg({ proxyOwned: false });
  } catch {
    clearTimeout(proxyRetry);
    proxyRetry = setTimeout(() => { if (cfg().proxyOwned && !core.running()) clearProxyIfOurs(); }, 15000);
    proxyRetry.unref?.();
  }
}
let proxyRetry = null;

// Приводит Xray, системный прокси и туннель нейросетей в соответствие с настройками.
function apply() {
  applying = applying.then(doApply, doApply);
  return applying;
}

async function doApply() {
  const c = cfg();
  const aiServer = c.aiTunnel ? pick(c.aiServer) : null;
  const mainServer = c.mainOn ? pick(c.mainServer) : null;
  core.stop();
  if ((!aiServer && !mainServer) || !core.installed()) {
    await aifetch.setProxy(null);
    await clearProxyIfOurs();
    state = { ...state, status: 'off', ai: null, main: null, error: !core.installed() && (c.mainOn || c.aiTunnel) && servers().length ? 'Ядро Xray не скачано' : '' };
    return emit();
  }
  state = { ...state, status: 'connecting', error: '' };
  emit();
  try {
    const aiPort = aiServer ? await core.freePort() : 0;
    const mainPort = mainServer ? await core.freePort() : 0;
    const conf = config.build({
      ai: aiServer && { server: aiServer, port: aiPort },
      main: mainServer && { server: mainServer, port: mainPort, ruDirect: c.ruDirect },
    });
    await core.start(conf, [aiPort, mainPort].filter(Boolean));
    await aifetch.setProxy(aiServer ? `http://127.0.0.1:${aiPort}` : null);
    if (mainServer) {
      await ctx.winhelper.sysProxy(true, `127.0.0.1:${mainPort}`, BYPASS);
      patchCfg({ proxyOwned: true });
    } else {
      await clearProxyIfOurs();
    }
    state = { ...state, status: 'on', ai: brief(aiServer), main: brief(mainServer), error: '' };
    startedAt = Date.now();
  } catch (e) {
    core.stop();
    await aifetch.setProxy(null);
    await clearProxyIfOurs();
    state = { ...state, status: 'error', ai: null, main: null, error: e.message };
  }
  emit();
}

// Xray упал во время работы — убираем системный прокси, чтобы не пропал интернет, и пробуем перезапуститься:
// не больше трёх раз подряд, с растущей паузой (никакого мигания ошибки).
core.onExit = (info) => {
  if (!ctx) return;
  if (Date.now() - startedAt > 120000) crashes = 0;
  crashes++;
  state = { ...state, status: 'error', ai: null, main: null, error: crashes > 3 ? 'Xray несколько раз подряд остановился — перезапуск отключён. ' + info : info };
  aifetch.setProxy(null).catch(() => {});
  clearProxyIfOurs().then(emit);
  if (crashes <= 3) setTimeout(() => { if (ctx && state.status === 'error') apply(); }, 5000 * crashes);
};

async function refreshSub(id) {
  const s = data.subs.find((x) => x.id === id);
  if (!s) throw new Error('Подписка не найдена');
  if (s.id === MANUAL) return { servers: s.servers };
  const r = await core.fetchSubscription(s.url);
  Object.assign(s, { title: r.title || s.title, info: r.info, interval: r.interval, servers: r.servers, skipped: r.skipped, updated: Date.now() });
  save();
  return r;
}

// Обновляет устаревшие подписки; true — если что-то изменилось (тогда нужен перезапуск ядра).
async function autoRefresh() {
  let changed = false;
  for (const s of data.subs) {
    if (s.id !== MANUAL && Date.now() - (s.updated || 0) > (s.interval || 12) * 3600000) {
      const before = s.servers.map((x) => x.key).join();
      try {
        await refreshSub(s.id);
        if (s.servers.map((x) => x.key).join() !== before) changed = true;
      } catch { /* попробуем в следующий раз */ }
    }
  }
  return changed;
}

const api = {
  overview,
  async addSub(url) {
    // Ключи серверов (vless://… и т.п.), можно несколько строк — в отдельную группу «Мои ключи».
    if (links.isKeyText(url)) return api.addKeys(url);
    const r = await core.fetchSubscription(url);
    if (data.subs.some((s) => s.url === r.url)) throw new Error('Эта подписка уже добавлена');
    data.subs.push({ id: 's' + Date.now().toString(36), url: r.url, title: r.title || new URL(r.url).hostname, info: r.info, interval: r.interval, servers: r.servers, skipped: r.skipped, updated: Date.now() });
    save();
    const c = cfg();
    if (!c.aiServer || !pick(c.aiServer)) patchCfg({ aiServer: r.servers[0].key });
    if (!c.mainServer || !pick(c.mainServer)) patchCfg({ mainServer: r.servers[0].key });
    await apply();
    return overview();
  },
  async addKeys(text) {
    const p = links.parseSubscription(String(text));
    if (!p.servers.length) throw new Error('Ключ не подошёл: ' + (p.skipped[0]?.reason || 'не удалось разобрать'));
    let m = data.subs.find((x) => x.id === MANUAL);
    if (!m) data.subs.push(m = { id: MANUAL, url: '', title: 'Мои ключи', info: {}, interval: 0, servers: [], skipped: [], updated: Date.now() });
    const known = new Set(m.servers.map((x) => x.key));
    m.servers.push(...p.servers.filter((x) => !known.has(x.key)));
    m.updated = Date.now();
    save();
    const c = cfg();
    if (!pick(c.aiServer) || !servers().some((x) => x.key === c.aiServer)) patchCfg({ aiServer: p.servers[0].key });
    if (!servers().some((x) => x.key === c.mainServer)) patchCfg({ mainServer: p.servers[0].key });
    await apply();
    return overview();
  },
  async refreshSub(id) {
    await refreshSub(id);
    await apply();
    return overview();
  },
  async removeSub(id) {
    data.subs = data.subs.filter((s) => s.id !== id);
    save();
    await apply();
    return overview();
  },
  async setMain(on) {
    patchCfg({ mainOn: !!on });
    await apply();
    return overview();
  },
  toggleMain() {
    return api.setMain(!cfg().mainOn);
  },
  async setMainServer(key) {
    patchCfg({ mainServer: String(key) });
    await apply();
    return overview();
  },
  async setAiTunnel(on) {
    patchCfg({ aiTunnel: !!on });
    await apply();
    return overview();
  },
  async setAiServer(key) {
    patchCfg({ aiServer: String(key) });
    await apply();
    return overview();
  },
  async setRuDirect(on) {
    patchCfg({ ruDirect: !!on });
    if (cfg().mainOn) await apply();
    return overview();
  },
  async pingAll() {
    const list = servers();
    const res = await Promise.all(list.map((s) => core.ping(s.address, s.port)));
    state.pings = Object.fromEntries(list.map((s, i) => [s.key, res[i]]));
    emit();
    return state.pings;
  },
  async install() {
    state.installing = { got: 0, total: 0 };
    emit();
    try {
      await core.install((p) => { state.installing = p; ctx.emit('vpn', 'progress', p); });
    } finally {
      state.installing = null;
    }
    await apply();
    return overview();
  },
  // Для Jarvis: «включи VPN», «переключи VPN на Германию».
  async jarvis({ on, server }) {
    if (server) {
      const q = String(server).toLowerCase();
      const s = servers().find((x) => x.name.toLowerCase().includes(q));
      if (!s) throw new Error(`Сервер «${server}» не найден. Есть: ${servers().map((x) => x.name).slice(0, 15).join(', ')}`);
      patchCfg({ mainServer: s.key });
    }
    if (on !== undefined) patchCfg({ mainOn: !!on });
    await apply();
    const o = overview();
    return o.main ? `Основной VPN включён: ${o.main.name}` : (o.error ? 'Ошибка VPN: ' + o.error : 'Основной VPN выключен');
  },
};

module.exports = {
  id: 'vpn',
  api,
  async start(c) {
    ctx = c;
    core.init(ctx.store.ensureDir('vpn', 'bin'));
    data = ctx.store.readJSON(file(), { subs: [] });
    // После сбоя мог остаться наш системный прокси на мёртвый порт — убираем (apply включит снова, если нужно).
    await clearProxyIfOurs();
    await apply();
    const refresh = () => autoRefresh().then((changed) => changed && apply()).catch(() => {});
    timer = setInterval(refresh, REFRESH_CHECK_MS);
    refresh();
  },
  async stop() {
    clearInterval(timer);
    core.stop();
    await aifetch.setProxy(null);
    await clearProxyIfOurs();
    state = { ...state, status: 'off', ai: null, main: null };
  },
};
