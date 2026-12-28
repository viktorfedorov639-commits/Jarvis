// Напоминания Jarvis: хранение в reminders.json, срабатывание — уведомление Windows + голос.
const { Notification } = require('electron');
const rem = require('./reminders');

// deps: { ctx: () => ctx, cfg, log, announce(text) }
module.exports = function makeReminders({ ctx, cfg, log, announce }) {
  let reminders = [];
  const file = () => ctx().store.dataPath('jarvis', 'reminders.json');

  function save() {
    ctx().store.writeJSON(file(), reminders);
    ctx().emit('jarvis', 'reminders', list());
  }

  function load() {
    reminders = ctx().store.readJSON(file(), []);
  }

  function add(a) {
    const v = rem.validate({ text: a.text, when: rem.parseWhen(a), repeat: a.repeat });
    const r = { id: rem.newId(), ...v, created: Date.now() };
    reminders.push(r);
    save();
    return { ...r, when: rem.describe(r) };
  }

  function list() {
    return reminders.filter((r) => !r.done).sort((a, b) => a.at - b.at).map((r) => ({ ...r, when: rem.describe(r) }));
  }

  function remove(id) {
    const n = reminders.length;
    reminders = reminders.filter((r) => r.id !== id);
    if (reminders.length === n) throw new Error('Напоминание не найдено');
    save();
  }

  function check() {
    const now = Date.now();
    const due = rem.due(reminders, now);
    if (!due.length) return;
    for (const r of due) {
      rem.fire(r, now);
      const say = `${cfg().address}, напоминаю: ${r.text}`;
      if (Notification.isSupported()) {
        const n = new Notification({ title: '⏰ Jarvis', body: r.text });
        n.on('click', () => ctx().showMain('jarvis'));
        n.show();
      }
      log('jarvis', say, { reminder: true });
      announce(say);
    }
    // Сработавшие одноразовые храним сутки — для истории в интерфейсе.
    reminders = reminders.filter((r) => !r.done || now - r.firedAt < 86400000);
    save();
  }

  return { load, add, list, remove, check };
};
