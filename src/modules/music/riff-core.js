// Код моста DeskPilot ↔ Riff. Его загружает плагин «DeskPilot Bridge» с 127.0.0.1:47831 при каждом
// запуске Riff — поэтому исправления здесь доходят до Riff без переустановки плагина.
// Выполняется внутри Riff: new Function('Riff', 'BRIDGE', код). Должен вернуть { stop }.
let stopped = false;
let lastSent = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => Riff.query(sel);

function track() {
  const t = Riff.getTrack();
  return t ? { title: t.title || '', artist: t.artist || '', platform: t.platform || '', cover: t.thumbnail || t.cover || '' } : null;
}

async function report(extra) {
  const a = Riff.audio();
  const state = { track: track(), playing: !!Riff.isPlaying(), volume: a ? Math.round(a.volume * 100) : null, position: a ? Math.round(a.currentTime) : 0, duration: a && isFinite(a.duration) ? Math.round(a.duration) : 0, ...extra };
  const key = JSON.stringify([state.track, state.playing, state.volume, extra]);
  if (key === lastSent && !extra) return;
  lastSent = key;
  try { await fetch(BRIDGE + '/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) }); } catch (e) { /* DeskPilot не запущен */ }
}

// Кнопки самого Riff: они делают всё правильно (догружают трек после запуска, плавная пауза).
// Прямой audio.play() после запуска Riff не работает: у элемента ещё нет источника.
function press(id) {
  const b = $('#' + id);
  if (!b) throw new Error('button #' + id + ' not found');
  b.click();
  return true;
}

// Поиск и запуск: как пользователь — запрос в поиск, Enter, щёлкнуть первый трек новой выдачи.
async function playQuery(q) {
  const input = $('#search-input');
  if (!input) throw new Error('search box not found');
  const old = new Set(Array.from(document.querySelectorAll('#search-tracks-list .track-row')));
  input.focus();
  input.value = q;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const row = Array.from(document.querySelectorAll('#search-tracks-list .track-row')).find((r) => !old.has(r));
    if (row) {
      row.click();
      return true;
    }
  }
  throw new Error('nothing found for: ' + q);
}

async function run(c) {
  const a = Riff.audio();
  switch (c.cmd) {
    case 'play': return c.query ? playQuery(c.query) : (Riff.isPlaying() ? true : press('btn-play-pause'));
    case 'pause': return Riff.isPlaying() ? press('btn-play-pause') : true;
    case 'toggle': return press('btn-play-pause');
    case 'next': return press('btn-next');
    case 'prev': return press('btn-prev');
    case 'volume': if (a) a.volume = Math.max(0, Math.min(1, Number(c.value) / 100)); return true;
    default: return false;
  }
}

(async function loop() {
  while (!stopped) {
    try {
      const r = await fetch(BRIDGE + '/poll');
      const c = r.ok ? await r.json() : null;
      if (c && c.cmd) {
        try { await run(c); await sleep(400); await report({ done: c.id }); } catch (e) { await report({ done: c.id, error: String(e.message || e) }); }
      }
    } catch (e) { /* DeskPilot закрыт — loader перезапустит при следующем запуске */ }
    await report();
    await sleep(700);
  }
})();

return { stop() { stopped = true; } };
