// Скорость сети для окна поверх игры: разница счётчиков адаптера между замерами.
// Чистые функции (без Electron/процессов) — на вход список адаптеров от NetProbe.ps1.

// Виртуальные адаптеры дублируют трафик физической карты (VPN, Hyper-V, туннели) — их не суммируем.
const VIRTUAL_RE = /(vpn|wireguard|openvpn|tap-|tap\s|tun\d|tunnel|hyper-v|vethernet|virtual|loopback|isatap|teredo|bluetooth|zerotier|tailscale|hamachi|docker|wsl)/i;

// Из списка { name, rx, tx } берём физический адаптер с наибольшим трафиком.
function pickAdapter(list) {
  const items = (Array.isArray(list) ? list : [])
    .map((a) => ({ name: String(a?.name || ''), rx: Number(a?.rx), tx: Number(a?.tx) }))
    .filter((a) => Number.isFinite(a.rx) && Number.isFinite(a.tx) && a.rx >= 0 && a.tx >= 0);
  if (!items.length) return null;
  const physical = items.filter((a) => !VIRTUAL_RE.test(a.name));
  const pool = physical.length ? physical : items;
  return pool.reduce((best, a) => (a.rx + a.tx > best.rx + best.tx ? a : best));
}

// Байты в секунду по приросту счётчиков. Сброс/смена адаптера даёт 0, а не отрицательную скорость.
function rate(now, prev, dtMs) {
  const dt = Number(dtMs);
  if (!now || !prev || !(dt > 0) || now.name !== prev.name) return { down: 0, up: 0 };
  return {
    down: Math.max(0, ((now.rx - prev.rx) * 1000) / dt),
    up: Math.max(0, ((now.tx - prev.tx) * 1000) / dt),
  };
}

// Компактно для оверлея: КБ/с до мегабайта, дальше МБ/с с одним знаком.
function fmtSpeed(bytesPerSec) {
  const v = Number(bytesPerSec);
  if (!Number.isFinite(v) || v <= 0) return '0 КБ/с';
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(v >= 10 * 1024 ** 2 ? 0 : 1)} МБ/с`;
  return `${Math.max(1, Math.round(v / 1024))} КБ/с`;
}

// Быстрый TCP-замер (SYN→SYN-ACK) на случай, когда ICMP блокирует VPN/провайдер.
function tcpPing(host, port = 443, timeout = 1500) {
  const net = require('net');
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (ms) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ms);
    };
    const timer = setTimeout(() => finish(null), timeout);
    sock.once('connect', () => finish(Math.round(Number(process.hrtime.bigint() - t0) / 1e6)));
    sock.once('error', () => finish(null));
  });
}

// Быстрый ICMP через долгоживущий NetProbe; при блокировке — TCP-замер.
let icmpOk = true;

async function ping(host = '1.1.1.1') {
  const probe = require('../network/probe');
  if (icmpOk) {
    const r = await probe.ping([{ host }], 1000).catch(() => null);
    const ms = r && r[0] && r[0].status === 'Success' ? r[0].ms : null;
    if (ms != null) return ms;
    icmpOk = false; // VPN/провайдер не пропускает ICMP — дальше меряем TCP
  }
  return tcpPing(host, 443);
}

// Если ICMP снова разрешат (переподключение VPN), иногда пробуем вернуться к нему.
function allowIcmp() {
  icmpOk = true;
}

module.exports = { pickAdapter, rate, fmtSpeed, tcpPing, ping, allowIcmp, VIRTUAL_RE };
