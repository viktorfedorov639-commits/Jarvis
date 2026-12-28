// Агент Jarvis: смотрит на экран (снимок для нейросети) и управляет мышью и клавиатурой.
// Нейросеть указывает точки в координатах 0–1000 по снимку, здесь они переводятся в пиксели экрана.
const { desktopCapturer, screen } = require('electron');
const { execFile } = require('child_process');

const SHOT_WIDTH = 1600; // ширина снимка для нейросети: чётко видны кнопки, не слишком много токенов
let last = null; // геометрия последнего снимка: { x, y, w, h } в физических пикселях

// Экран, с которым работает агент: основной (там открываются лаунчеры и окна).
function geometry() {
  const d = screen.getPrimaryDisplay();
  const sf = d.scaleFactor || 1;
  return { id: d.id, x: Math.round(d.bounds.x * sf), y: Math.round(d.bounds.y * sf), w: Math.round(d.bounds.width * sf), h: Math.round(d.bounds.height * sf) };
}

async function capture() {
  const g = geometry();
  const width = Math.min(SHOT_WIDTH, g.w);
  const height = Math.round((width * g.h) / g.w);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const src = sources.find((s) => String(s.display_id) === String(g.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Не удалось сделать снимок экрана');
  last = g;
  return { b64: src.thumbnail.toJPEG(75).toString('base64'), mime: 'image/jpeg', width, height };
}

// 0–1000 по снимку → физические пиксели экрана.
function toScreen(nx, ny, g = last || geometry()) {
  const cx = Math.max(0, Math.min(1000, Number(nx)));
  const cy = Math.max(0, Math.min(1000, Number(ny)));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('Некорректные координаты');
  return { x: Math.round(g.x + (cx / 1000) * (g.w - 1)), y: Math.round(g.y + (cy / 1000) * (g.h - 1)) };
}

// Ярлыки, закреплённые на панели задач: «запусти X» сразу знает, что открывать.
function pinnedApps() {
  const ps = `$d = "$env:APPDATA\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar"; $w = New-Object -ComObject WScript.Shell;
Get-ChildItem $d -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object { $_.BaseName + '|' + $w.CreateShortcut($_.FullName).TargetPath }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + ps],
      { windowsHide: true, timeout: 20000 }, (err, out) => {
        if (err) return resolve([]);
        resolve(String(out).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
          const [name, target] = l.split('|');
          return { name, target };
        }).filter((a) => a.target));
      });
  });
}

module.exports = { capture, toScreen, geometry, pinnedApps };
