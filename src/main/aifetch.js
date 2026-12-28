// Сетевые запросы к нейросетям. Когда в модуле VPN поднят «туннель для нейросетей»,
// они идут через отдельную сессию Electron с прокси на этот туннель; иначе — напрямую.
let proxyUrl = null;
let ses = null;

async function setProxy(url) {
  proxyUrl = url || null;
  if (!proxyUrl && !ses) return;
  if (!ses) ses = require('electron').session.fromPartition('aitunnel');
  await ses.setProxy(proxyUrl ? { proxyRules: proxyUrl, proxyBypassRules: '<local>' } : { mode: 'direct' });
  await ses.closeAllConnections?.();
}

function viaTunnel() {
  return !!proxyUrl;
}

// Тот же интерфейс, что у fetch.
function aiFetch(url, opts) {
  // Локальные нейросети (Локальный ИИ DeskPilot, Ollama) — всегда напрямую.
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(String(url));
  if (proxyUrl && ses && !local) return ses.fetch(url, opts);
  return fetch(url, opts);
}

module.exports = { setProxy, viaTunnel, fetch: aiFetch };
