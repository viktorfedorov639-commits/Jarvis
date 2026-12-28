// Журнал боёв — чистая логика: разбор сообщений боя (HUD) и сводная статистика.

// «Ник (Техника) сбил Враг (Техника)» — глаголы уничтожения на русском и английском.
// \b в JS не понимает кириллицу — границы слова через \p{L}.
const KILL = /(?<!\p{L})(shot down|has destroyed|destroyed|set afire|сбила?|уничтожила?|подбила?|поджёг|поджег|подожгла)(?!\p{L})/iu;
const VEH = /\(([^)]+)\)/;

const norm = (s) => String(s || '').trim().toLowerCase();

// Учитывает одно сообщение боя для игрока nick: { kill, death, vehicle }.
function classify(msg, nick) {
  const m = String(msg || '');
  const n = norm(nick);
  if (!n || !KILL.test(m)) return { kill: false, death: false, vehicle: '' };
  const hit = m.match(KILL);
  const before = m.slice(0, hit.index);
  const after = m.slice(hit.index + hit[0].length);
  // Ник — отдельное слово до скобки с техникой (перед ним бывает тег полка: «=TAG= Ник (Су-27)»).
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${esc}([^\\p{L}\\p{N}_]|$)`, 'iu');
  const me = (s) => re.test(norm(s).split('(')[0]);
  const kill = me(before);
  const death = !kill && me(after);
  const vehicle = kill ? (before.match(VEH) || [])[1] || '' : death ? (after.match(VEH) || [])[1] || '' : '';
  return { kill, death, vehicle: vehicle.trim() };
}

// Сводка по боям: всего и по технике.
function summary(battles, { since = 0, vehicle = '' } = {}) {
  const v = norm(vehicle);
  const list = battles.filter((b) => b.start >= since && (!v || (b.vehicles || []).some((x) => norm(x).includes(v))));
  const byVeh = new Map();
  for (const b of list) {
    for (const name of b.vehicles?.length ? b.vehicles : ['?']) {
      const e = byVeh.get(name) || { vehicle: name, battles: 0, kills: 0, deaths: 0, ms: 0 };
      e.battles++;
      e.kills += b.killsBy?.[name] ?? (b.vehicles?.length === 1 ? b.kills : 0);
      e.deaths += b.deathsBy?.[name] ?? (b.vehicles?.length === 1 ? b.deaths : 0);
      e.ms += (b.end - b.start) / Math.max(1, b.vehicles?.length || 1);
      byVeh.set(name, e);
    }
  }
  const total = list.reduce((s, b) => ({ battles: s.battles + 1, kills: s.kills + b.kills, deaths: s.deaths + b.deaths, ms: s.ms + (b.end - b.start) }), { battles: 0, kills: 0, deaths: 0, ms: 0 });
  return { total, vehicles: [...byVeh.values()].sort((a, b) => b.battles - a.battles) };
}

module.exports = { classify, summary, KILL };
