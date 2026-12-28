// Обслуживание базы War Thunder для Jarvis: полное изучение вики и обновление по патчам,
// с ходом выполнения в интерфейс. emit(type, data) — событие в раздел Jarvis, log(text) — запись в чат.
const wiki = require('./wiki');
const patches = require('./patches');
const datamine = require('./datamine');

module.exports = function makeWtService({ emit, log }) {
  let patchRun = null;

  const progress = () => {
    let last = 0;
    return (p) => {
      if (Date.now() - last > 400 || p.done === p.total) {
        last = Date.now();
        emit('wt', { ...p, stats: wiki.stats() });
      }
    };
  };

  function patchCheck() {
    if (patchRun) return patchRun;
    if (wiki.stats().running) return Promise.resolve(null);
    patchRun = (async () => {
      const r = await patches.check(wiki, { onProgress: progress() });
      emit('wt', { patch: r, patches: patches.status(wiki), stats: wiki.stats() });
      if (r.patches.length) {
        // Новый патч — данные игры в кэше устарели: сверяем версию датамайна (файлы перекачаются по запросу).
        datamine.head({ force: true }).catch(() => {});
        const names = r.patches.map((p) => `«${p.title}»`).join(', ');
        log(`Вышел патч War Thunder: ${names}. Обновил в базе технику: ${r.updated.length}${r.added.length ? `, новая техника: ${r.added.length}` : ''}.`);
      }
      return r;
    })().finally(() => { patchRun = null; });
    return patchRun;
  }

  async function sync({ force = false } = {}) {
    const r = await wiki.sync({ force, onProgress: progress() });
    emit('wt', { finished: true, ...r, stats: wiki.stats() });
    // После изучения запоминаем текущие патчи как уже учтённые (если это первый раз).
    patchCheck().catch(() => {});
    return r;
  }

  return { sync, patchCheck };
};
