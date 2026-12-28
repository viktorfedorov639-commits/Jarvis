// Планировщик привычек: отметки по дням, цепочки, достижения, напоминания Windows.
const { Notification } = require('electron');
const logic = require('./logic');

const REMIND_WINDOW_MS = 2 * 3600 * 1000; // напоминаем не позже чем через 2 часа после времени

let ctx = null;
let data = null;
let timer = null;

const file = () => ctx.store.dataPath('habits', 'habits.json');
const save = () => ctx.store.writeJSON(file(), data);
const today = () => logic.dayKey(Date.now());

function newId() {
  return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function validName(name) {
  const n = String(name || '').trim().slice(0, 80);
  if (!n) throw new Error('Название не может быть пустым');
  return n;
}

function validTime(t) {
  if (!t) return '';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new Error('Время напоминания в формате ЧЧ:ММ');
  return t;
}

function checkReminders() {
  if (!ctx.settings.get().habits.reminders || !Notification.isSupported()) return;
  const now = new Date();
  const key = today();
  for (const h of data.habits) {
    if (h.archived || !h.reminder) continue;
    if (data.notified[h.id] === key) continue;
    if ((data.checks[h.id] || []).includes(key)) continue;
    const [hh, mm] = h.reminder.split(':').map(Number);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm).getTime();
    if (now.getTime() < at || now.getTime() - at > REMIND_WINDOW_MS) continue;
    data.notified[h.id] = key;
    save();
    const n = new Notification({ title: `${h.emoji || '⏰'} ${h.name}`, body: 'Пора выполнить привычку и отметить её в DeskPilot.' });
    n.on('click', () => ctx.showMain('habits'));
    n.show();
  }
}

function overview() {
  const t = today();
  const habits = data.habits.filter((h) => !h.archived).map((h) => {
    const dates = data.checks[h.id] || [];
    return {
      ...h,
      doneToday: dates.includes(t),
      streak: logic.currentStreak(dates, t),
      best: logic.bestStreak(dates),
      total: dates.length,
      last7: Array.from({ length: 7 }, (_, i) => {
        const d = logic.addDays(t, i - 6);
        return { date: d, done: dates.includes(d) };
      }),
    };
  });
  return {
    today: t,
    habits,
    heatmap: logic.heatmap(data.habits, data.checks, t, 371),
    achievements: logic.achievements(data.habits, data.checks, t),
    stats: logic.stats(data.habits, data.checks, t),
  };
}

const api = {
  overview,
  add({ name, emoji = '✅', color = '#4f8cff', reminder = '' }) {
    data.habits.push({ id: newId(), name: validName(name), emoji, color, reminder: validTime(reminder), created: Date.now() });
    save();
    return overview();
  },
  update(id, patch) {
    const h = data.habits.find((x) => x.id === id);
    if (!h) throw new Error('Привычка не найдена');
    if ('name' in patch) h.name = validName(patch.name);
    if ('emoji' in patch) h.emoji = String(patch.emoji).slice(0, 4);
    if ('color' in patch) h.color = String(patch.color);
    if ('reminder' in patch) h.reminder = validTime(patch.reminder);
    save();
    return overview();
  },
  // Архив вместо удаления: отметки сохраняются, привычку можно вернуть.
  archive(id, archived = true) {
    const h = data.habits.find((x) => x.id === id);
    if (!h) throw new Error('Привычка не найдена');
    h.archived = !!archived;
    save();
    return overview();
  },
  archived() {
    return data.habits.filter((h) => h.archived);
  },
  toggle(id, date) {
    const key = date || today();
    if (key > today()) throw new Error('Нельзя отметить будущий день');
    const list = data.checks[id] || (data.checks[id] = []);
    const i = list.indexOf(key);
    if (i >= 0) list.splice(i, 1);
    else list.push(key);
    save();
    return overview();
  },
};

module.exports = {
  id: 'habits',
  api,
  async start(c) {
    ctx = c;
    data = ctx.store.readJSON(file(), { habits: [], checks: {}, notified: {} });
    data.notified = data.notified || {};
    timer = setInterval(checkReminders, 30000);
    setTimeout(checkReminders, 5000);
  },
  async stop() {
    clearInterval(timer);
  },
};
