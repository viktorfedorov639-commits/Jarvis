// Чистая логика «Текста с экрана» (без Electron): пересчёт выделения в пиксели снимка.

// sel — прямоугольник в CSS-пикселях окна-оверлея (ширина/высота могут быть отрицательными,
// если тянули влево/вверх), vw/vh — размер окна. imgSize — размер снимка в физических пикселях.
function cropRect(sel, imgSize) {
  const sx = imgSize.width / sel.vw;
  const sy = imgSize.height / sel.vh;
  const x = Math.max(0, Math.round(Math.min(sel.x, sel.x + sel.w) * sx));
  const y = Math.max(0, Math.round(Math.min(sel.y, sel.y + sel.h) * sy));
  const width = Math.max(0, Math.min(imgSize.width - x, Math.round(Math.abs(sel.w) * sx)));
  const height = Math.max(0, Math.min(imgSize.height - y, Math.round(Math.abs(sel.h) * sy)));
  return { x, y, width, height };
}

module.exports = { cropRect };
