// Трансляция основного экрана телефону: один JPEG-кадр по запросу, без постоянного таймера и записи на диск.
// Пока телефон не запрашивает кадры, захват полностью остановлен.
const { desktopCapturer, screen } = require('electron');

let busy = null;
let last = null; // { at, data, x, y, width, height }

function geometry() {
  const d = screen.getPrimaryDisplay();
  const scale = d.scaleFactor || 1;
  return {
    id: d.id,
    x: Math.round(d.bounds.x * scale),
    y: Math.round(d.bounds.y * scale),
    width: Math.round(d.bounds.width * scale),
    height: Math.round(d.bounds.height * scale),
  };
}

function options(width, quality) {
  const w = Math.round(Number(width));
  const q = Math.round(Number(quality));
  return {
    width: Number.isFinite(w) ? Math.max(480, Math.min(1600, w)) : 960,
    quality: Number.isFinite(q) ? Math.max(30, Math.min(85, q)) : 65,
  };
}

async function capture(width, quality) {
  const o = options(width, quality);
  if (last && Date.now() - last.at < 100) return last;
  if (busy) return busy;
  busy = (async () => {
    const g = geometry();
    const height = Math.max(1, Math.round((o.width * g.height) / g.width));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: o.width, height } });
    const src = sources.find((s) => String(s.display_id) === String(g.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error('Не удалось захватить экран');
    const frame = { at: Date.now(), data: src.thumbnail.toJPEG(o.quality), ...g };
    delete frame.id;
    last = frame;
    return frame;
  })();
  try { return await busy; } finally { busy = null; }
}

module.exports = { capture, geometry, options, _reset: () => { last = null; busy = null; } };
