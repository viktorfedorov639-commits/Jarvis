// «Подробнее» (PageDown): окно слева с развёрнутым ответом / таблицей сравнения / картинкой.
// Клавиша перехватывается только 2 минуты после ответа Jarvis и пока окно открыто,
// чтобы PageDown продолжал работать в браузере и документах.
const { globalShortcut } = require('electron');

const ARM_MS = 120000;

module.exports = function makeDetail({ cfg, win, history, brain, askModel }) {
  let last = null;
  let key = null;
  let timer = null;

  const title = (a) => a.compare?.title || 'Jarvis — подробно';
  const hasDetail = (a) => !!(a && (a.compare || a.image || (a.text && a.text.length > (a.say || '').length + 40)));

  function disarm() {
    clearTimeout(timer);
    if (key) globalShortcut.unregister(key);
    key = null;
  }

  function arm() {
    clearTimeout(timer);
    const acc = cfg().detailHotkey || 'PageDown';
    if (key !== acc) {
      disarm();
      try { if (globalShortcut.register(acc, () => toggle().catch(() => {}))) key = acc; } catch { /* клавиша занята */ }
    }
    timer = setTimeout(() => { if (!win.detailVisible()) disarm(); }, ARM_MS);
    timer.unref?.();
  }

  async function toggle() {
    if (win.detailVisible()) {
      win.hideDetail();
      return arm(); // ещё 2 минуты можно открыть снова
    }
    if (!last) return;
    if (hasDetail(last)) return win.showDetail({ ...last, title: title(last) });
    // Подробностей не было — просим развёрнутый ответ (без озвучки).
    win.showDetail({ loading: true, title: 'Jarvis — подробно' });
    history.push('user', '(Пользователь нажал «подробнее»: дай развёрнутый ответ на последний вопрос в "text" — с цифрами и деталями; если это сравнение — добавь "compare". "say" — одно короткое предложение. Без действий.)');
    try {
      const r = brain.parseReply(await askModel());
      history.push('assistant', JSON.stringify({ say: r.say, text: r.text, compare: r.compare }));
      last = { ...last, text: r.text || r.say, compare: r.compare || last.compare };
      win.showDetail({ ...last, title: title(last) });
    } catch (e) {
      win.showDetail({ text: 'Не получилось: ' + e.message, title: 'Jarvis' });
    }
    arm();
  }

  // Новый ответ Jarvis: запоминаем подробности и делаем клавишу активной.
  function setAnswer(a) {
    last = a;
    if (a.say || a.text) arm();
    if (win.detailVisible()) win.showDetail({ ...a, title: title(a) });
  }

  return { arm, disarm, toggle, setAnswer, hasDetail, last: () => last };
};
