// Чистая логика «Моментов»: что переносить, куда, что удалять сверх лимита, когда предупреждать о месте.
const path = require('path');

const MEDIA = /\.(mp4|mkv|mov|webm|png|jpe?g)$/i;
const SETTLE_MS = 90 * 1000; // файл не менялся полторы минуты — NVIDIA его дописала

// Готов ли файл к переносу: медиа, достаточно «старый», не пустой.
function ready(file, stat, now = Date.now()) {
  return MEDIA.test(file) && stat.size > 0 && now - stat.mtimeMs > SETTLE_MS;
}

// Путь назначения с сохранением подпапки игры; занятые имена получают « (1)», « (2)»…
function destFor(srcRoot, file, target, exists) {
  const rel = path.relative(srcRoot, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Файл вне папки источника: ' + file);
  let dest = path.join(target, rel);
  const { dir, name, ext } = path.parse(dest);
  for (let i = 1; exists(dest); i++) dest = path.join(dir, `${name} (${i})${ext}`);
  return dest;
}

// Самые старые неизбранные клипы, которые надо убрать, чтобы уложиться в лимит (байт).
function overLimit(clips, limitBytes, favorites = new Set()) {
  let total = clips.reduce((s, c) => s + c.size, 0);
  const out = [];
  for (const c of [...clips].sort((a, b) => a.mtime - b.mtime)) {
    if (total <= limitBytes) break;
    if (favorites.has(c.rel)) continue;
    out.push(c);
    total -= c.size;
  }
  return out;
}

// Предупреждать ли о месте: один раз при падении ниже порога; снова — после восстановления (+1 ГБ запаса).
function guardStep(state, freeBytes, minFreeGB) {
  const low = freeBytes < minFreeGB * 1024 ** 3;
  const recovered = freeBytes > (minFreeGB + 1) * 1024 ** 3;
  if (low && !state.warned) return { alert: true, warned: true };
  if (recovered && state.warned) return { alert: false, warned: false };
  return { alert: false, warned: state.warned };
}

module.exports = { MEDIA, SETTLE_MS, ready, destFor, overLimit, guardStep };
