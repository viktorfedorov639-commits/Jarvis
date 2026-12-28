/**
 * @name DeskPilot Bridge
 * @author DeskPilot
 * @version 2.0.0
 * @description Lets DeskPilot and Jarvis control Riff: play a song by name, pause/resume, next/previous, volume, now playing.
 */
// Плагин для Riff — загрузчик: берёт актуальный код моста у DeskPilot (127.0.0.1:47831, наружу ничего
// не уходит). Пока DeskPilot не запущен, тихо ждёт. Добавляется в Riff: Settings → Plugins → Add.
const BRIDGE = 'http://127.0.0.1:47831/riff';
let core = null;
let stopped = false;

(async function boot() {
  while (!stopped && !core) {
    try {
      const r = await fetch(BRIDGE + '/core.js', { cache: 'no-store' });
      if (r.ok) {
        core = new Function('Riff', 'BRIDGE', await r.text())(Riff, BRIDGE);
        Riff.toast('DeskPilot Bridge connected', 'info');
        break;
      }
    } catch (e) { /* DeskPilot ещё не запущен */ }
    await new Promise((res) => setTimeout(res, 3000));
  }
})();

return { stop() { stopped = true; if (core && core.stop) core.stop(); } };
