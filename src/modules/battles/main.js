// Журнал боёв War Thunder: игра сама отдаёт телеметрию на 127.0.0.1:8111, пока идёт бой.
// Модуль замечает начало и конец боя, технику, уничтожения и гибели (по сообщениям боя с вашим ником)
// и копит статистику. Jarvis отвечает по ней: «как я сыграл сегодня на Су-27?».
const gamewatch = require('../../main/gamewatch');
const logic = require('./logic');

const API = 'http://127.0.0.1:8111/';
const POLL_MS = 3000;
const END_AFTER_MS = 20000; // нет данных боя 20 с — бой закончился
const MIN_BATTLE_MS = 30000; // короче — это загрузка/вылет, не бой
const KEEP = 2000;

let ctx = null;
let unsub = null;
let timer = null;
let battles = [];
let cur = null; // текущий бой
let lastDmg = 0;
let lastSeen = 0;

const cfg = () => ctx.settings.get().battles;
const file = () => ctx.store.dataPath('battles', 'battles.json');
const emit = () => ctx.emit('battles', 'state', null);

async function get(p) {
  try {
    const r = await fetch(API + p, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function finish() {
  if (!cur) return;
  const b = { ...cur, end: lastSeen || Date.now() };
  cur = null;
  lastDmg = 0;
  if (b.end - b.start < MIN_BATTLE_MS) return;
  battles.unshift(b);
  battles = battles.slice(0, KEEP);
  ctx.store.writeJSON(file(), { battles });
  emit();
}

async function poll() {
  const [ind, hud] = await Promise.all([get('indicators'), cur ? get(`hudmsg?lastEvt=0&lastDmg=${lastDmg}`) : null]);
  const inBattle = !!(ind && ind.valid);
  const now = Date.now();
  if (!inBattle) {
    if (cur && now - lastSeen > END_AFTER_MS) finish();
    return;
  }
  lastSeen = now;
  if (!cur) {
    cur = { id: now.toString(36), start: now, vehicles: [], army: ind.army || '', kills: 0, deaths: 0, killsBy: {}, deathsBy: {}, log: [] };
    // Сообщения прошлых боёв не считаем: запоминаем последний номер.
    const h0 = await get('hudmsg?lastEvt=0&lastDmg=0');
    lastDmg = Math.max(0, ...((h0?.damage || []).map((d) => d.id || 0)));
    emit();
  }
  const veh = String(ind.type || '').trim();
  if (veh && !cur.vehicles.includes(veh)) cur.vehicles.push(veh);
  for (const d of hud?.damage || []) {
    lastDmg = Math.max(lastDmg, d.id || 0);
    const r = logic.classify(d.msg, cfg().nick);
    if (!r.kill && !r.death) continue;
    const key = veh || r.vehicle || '?';
    if (r.kill) { cur.kills++; cur.killsBy[key] = (cur.killsBy[key] || 0) + 1; }
    if (r.death) { cur.deaths++; cur.deathsBy[key] = (cur.deathsBy[key] || 0) + 1; }
    cur.log.push(String(d.msg).slice(0, 160));
    if (cur.log.length > 60) cur.log.shift();
    emit();
  }
}

function sync() {
  const need = !!gamewatch.current();
  if (need && !timer) timer = setInterval(() => poll().catch(() => {}), POLL_MS);
  if (!need && timer) { clearInterval(timer); timer = null; finish(); }
}

const DAY = 86400000;

const api = {
  overview() {
    const now = Date.now();
    return {
      nick: cfg().nick, current: cur, game: gamewatch.current(), battles: battles.slice(0, 100),
      today: logic.summary(battles, { since: new Date().setHours(0, 0, 0, 0) }),
      week: logic.summary(battles, { since: now - 7 * DAY }),
      all: logic.summary(battles),
    };
  },
  remove(id) {
    battles = battles.filter((b) => b.id !== id);
    ctx.store.writeJSON(file(), { battles });
    return true;
  },
  // Для Jarvis: сводка за период по технике.
  jarvis({ period = 'today', vehicle = '' } = {}) {
    const since = { today: new Date().setHours(0, 0, 0, 0), week: Date.now() - 7 * DAY, month: Date.now() - 30 * DAY, all: 0 }[period] ?? 0;
    const s = logic.summary(battles, { since, vehicle });
    if (!s.total.battles) return `Боёв за этот период нет${cfg().nick ? '' : ' (и не указан ник — уничтожения не считаются)'}.`;
    const h = (ms) => `${Math.round(ms / 60000)} мин`;
    return [`Боёв: ${s.total.battles}, уничтожено: ${s.total.kills}, погиб: ${s.total.deaths}, время в боях: ${h(s.total.ms)}${cfg().nick ? '' : ' (ник не указан — уничтожения не считаются)'}`,
      ...s.vehicles.slice(0, 15).map((v) => `${v.vehicle}: боёв ${v.battles}, уничтожено ${v.kills}, погиб ${v.deaths}, ${h(v.ms)}`)].join('\n');
  },
};

module.exports = {
  id: 'battles',
  api,
  _test: { poll, finish, state: () => ({ cur, battles }) },
  async start(c) {
    ctx = c;
    ctx.store.ensureDir('battles');
    battles = ctx.store.readJSON(file(), { battles: [] }).battles || [];
    unsub = gamewatch.subscribe(() => sync());
    sync();
  },
  async stop() {
    if (unsub) unsub();
    unsub = null;
    clearInterval(timer);
    timer = null;
    finish();
  },
};
