// Расчёты для привычек: цепочки, достижения, тепловая карта. Без Electron.

function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}

// Текущая цепочка: подряд идущие дни до сегодня (или до вчера, если сегодня ещё не отмечено).
function currentStreak(dates, today) {
  const set = dates instanceof Set ? dates : new Set(dates);
  let day = set.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (set.has(day)) {
    n++;
    day = addDays(day, -1);
  }
  return n;
}

function bestStreak(dates) {
  const sorted = [...new Set(dates)].sort();
  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of sorted) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

// Карта дней: дата -> доля выполненных привычек (0..1) за последние `days` дней.
function heatmap(habits, checks, today, days = 365) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = addDays(today, -i);
    const active = habits.filter((h) => !h.archived && (dayKey(h.created) <= key || (checks[h.id] || []).includes(key)));
    const done = active.filter((h) => (checks[h.id] || []).includes(key)).length;
    out.push({ date: key, done, total: active.length, ratio: active.length ? done / active.length : 0 });
  }
  return out;
}

const ACHIEVEMENTS = [
  { id: 'first', icon: '🌱', name: 'Первый шаг', desc: 'Первая отметка привычки', test: (s) => s.total >= 1 },
  { id: 'streak3', icon: '🔥', name: 'Разогрев', desc: 'Цепочка 3 дня', test: (s) => s.best >= 3 },
  { id: 'streak7', icon: '⚡', name: 'Неделя силы', desc: 'Цепочка 7 дней', test: (s) => s.best >= 7 },
  { id: 'streak30', icon: '🏅', name: 'Месяц дисциплины', desc: 'Цепочка 30 дней', test: (s) => s.best >= 30 },
  { id: 'streak100', icon: '🏆', name: 'Сотня', desc: 'Цепочка 100 дней', test: (s) => s.best >= 100 },
  { id: 'total50', icon: '✅', name: 'Полсотни', desc: '50 отметок всего', test: (s) => s.total >= 50 },
  { id: 'total250', icon: '💎', name: 'Марафонец', desc: '250 отметок всего', test: (s) => s.total >= 250 },
  { id: 'perfect', icon: '⭐', name: 'Идеальный день', desc: 'Все привычки за день', test: (s) => s.perfectDays >= 1 },
  { id: 'perfect7', icon: '🌟', name: 'Идеальная неделя', desc: '7 идеальных дней подряд', test: (s) => s.perfectRun >= 7 },
  { id: 'habits5', icon: '🧩', name: 'Коллекционер', desc: '5 привычек одновременно', test: (s) => s.activeHabits >= 5 },
];

function stats(habits, checks, today) {
  const active = habits.filter((h) => !h.archived);
  let total = 0;
  let best = 0;
  for (const h of habits) {
    const dates = checks[h.id] || [];
    total += dates.length;
    best = Math.max(best, bestStreak(dates));
  }
  const map = heatmap(habits, checks, today, 365);
  let perfectDays = 0;
  let perfectRun = 0;
  let run = 0;
  for (const d of map) {
    if (d.total > 0 && d.done === d.total) {
      perfectDays++;
      run++;
      perfectRun = Math.max(perfectRun, run);
    } else {
      run = 0;
    }
  }
  return { total, best, perfectDays, perfectRun, activeHabits: active.length };
}

function achievements(habits, checks, today) {
  const s = stats(habits, checks, today);
  return ACHIEVEMENTS.map(({ test, ...a }) => ({ ...a, unlocked: test(s) }));
}

module.exports = { dayKey, addDays, currentStreak, bestStreak, heatmap, stats, achievements };
