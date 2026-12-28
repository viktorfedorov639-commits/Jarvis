// Голосовые напоминания: хранение, разбор времени, повторы. Логика без Electron — её проверяют тесты.
const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];
const MAX_AHEAD_MS = 5 * 366 * 86400000;

function newId() {
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// Время из ответа нейросети: { at: "2026-11-07T18:30" } (локальное) или { in_minutes: 15 }.
function parseWhen({ at, in_minutes: inMin, in_seconds: inSec } = {}, now = Date.now()) {
  if (inMin !== undefined || inSec !== undefined) {
    const ms = (Number(inMin) || 0) * 60000 + (Number(inSec) || 0) * 1000;
    if (!(ms > 0)) throw new Error('Некорректный интервал напоминания');
    return now + ms;
  }
  const s = String(at || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  let t;
  if (m) t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  else t = Date.parse(s);
  if (!Number.isFinite(t)) throw new Error('Не понял время напоминания: ' + s);
  return t;
}

function validate({ text, when, repeat = 'none' }, now = Date.now()) {
  const t = String(text || '').trim().slice(0, 300);
  if (!t) throw new Error('Пустой текст напоминания');
  if (!REPEATS.includes(repeat)) repeat = 'none';
  if (when < now - 60000 && repeat === 'none') throw new Error('Это время уже прошло');
  if (when > now + MAX_AHEAD_MS) throw new Error('Слишком далёкая дата');
  // «Каждый день в 9» сказано в 14:00: первое срабатывание — завтра, а не сразу.
  if (repeat !== 'none' && when < now - 60000) when = nextAt({ at: when, repeat }, now);
  return { text: t, at: when, repeat };
}

// Следующее срабатывание для повторяющихся; null — одноразовое.
function nextAt(item, now = Date.now()) {
  if (item.repeat === 'none') return null;
  const d = new Date(item.at);
  do {
    if (item.repeat === 'weekly') d.setDate(d.getDate() + 7);
    else d.setDate(d.getDate() + 1);
    while (item.repeat === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) d.setDate(d.getDate() + 1);
  } while (d.getTime() <= now);
  return d.getTime();
}

function due(items, now = Date.now()) {
  return items.filter((r) => !r.done && r.at <= now);
}

// Отмечает сработавшее: повтор переносится, одноразовое закрывается.
function fire(item, now = Date.now()) {
  const n = nextAt(item, now);
  if (n) item.at = n;
  else {
    item.done = true;
    item.firedAt = now;
  }
  return item;
}

function describe(item) {
  const d = new Date(item.at);
  const date = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const rep = { daily: ', каждый день', weekdays: ', по будням', weekly: ', каждую неделю' }[item.repeat] || '';
  return `${date} в ${time}${rep}`;
}

module.exports = { REPEATS, newId, parseWhen, validate, nextAt, due, fire, describe };
