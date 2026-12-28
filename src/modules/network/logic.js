// Чистая логика сетевой панели (без Electron): статистика задержек, разбор цели, сводка трассы.

// samples: [{ t, ms }] — ms = null при потере. Возвращает last/avg/min/max/jitter/loss (%).
function stats(samples) {
  const n = samples.length;
  if (!n) return { count: 0, last: null, avg: null, min: null, max: null, jitter: null, loss: null };
  const ok = samples.filter((s) => s.ms !== null && s.ms !== undefined).map((s) => s.ms);
  const last = samples[n - 1].ms ?? null;
  const loss = Math.round(((n - ok.length) / n) * 1000) / 10;
  if (!ok.length) return { count: n, last, avg: null, min: null, max: null, jitter: null, loss };
  const avg = ok.reduce((a, b) => a + b, 0) / ok.length;
  // Джиттер — средняя разница между соседними успешными замерами (как в RFC 3550, без сглаживания).
  let diff = 0;
  for (let i = 1; i < ok.length; i++) diff += Math.abs(ok[i] - ok[i - 1]);
  const jitter = ok.length > 1 ? diff / (ok.length - 1) : 0;
  const r1 = (x) => Math.round(x * 10) / 10;
  return { count: n, last, avg: r1(avg), min: Math.min(...ok), max: Math.max(...ok), jitter: r1(jitter), loss };
}

// Оценка качества для игры: зелёный / жёлтый / красный.
function grade(s) {
  if (!s || s.avg === null) return s && s.count ? 'bad' : 'none';
  if (s.loss >= 5 || s.avg >= 150 || s.jitter >= 30) return 'bad';
  if (s.loss >= 1 || s.avg >= 80 || s.jitter >= 12) return 'warn';
  return 'good';
}

// Строка из поля ввода → цель. Ссылка http(s) — замер по HTTP, иначе — пинг (ICMP).
function parseTarget(input, name = '') {
  const v = String(input || '').trim();
  if (!v) throw new Error('Укажите адрес');
  if (/^https?:\/\//i.test(v)) {
    const u = new URL(v);
    return { kind: 'http', host: u.href, name: name || u.hostname };
  }
  if (!/^[a-z0-9.-]+$/i.test(v) && !/^[0-9a-f:]+$/i.test(v)) throw new Error('Похоже, это не адрес: ' + v);
  return { kind: 'icmp', host: v.toLowerCase(), name: name || v };
}

// Сводка трассы: rounds — массивы ответов по TTL [{ ttl, status, addr }]; hopPings — { addr: [ms|null] }.
function traceHops(rounds, hopPings = {}) {
  const byTtl = new Map();
  let reachedAt = Infinity;
  for (const round of rounds) {
    for (const r of round) {
      if (!byTtl.has(r.ttl)) byTtl.set(r.ttl, {});
      if (r.addr && r.addr !== '0.0.0.0') byTtl.get(r.ttl)[r.addr] = (byTtl.get(r.ttl)[r.addr] || 0) + 1;
      if (r.status === 'Success') reachedAt = Math.min(reachedAt, r.ttl);
    }
  }
  const out = [];
  for (const ttl of [...byTtl.keys()].sort((a, b) => a - b)) {
    if (ttl > reachedAt) break;
    const addrs = Object.entries(byTtl.get(ttl)).sort((a, b) => b[1] - a[1]);
    const addr = addrs[0] ? addrs[0][0] : '';
    out.push({ ttl, addr, ...(addr && hopPings[addr] ? stats(hopPings[addr].map((ms) => ({ ms }))) : { avg: null, loss: null }) });
  }
  return { hops: out, reached: reachedAt !== Infinity };
}

module.exports = { stats, grade, parseTarget, traceHops };
