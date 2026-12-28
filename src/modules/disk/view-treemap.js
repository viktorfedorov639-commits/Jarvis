// Squarified treemap: раскладывает элементы по прямоугольнику, стараясь держать блоки близкими к квадрату.

function worst(row, w, total, area) {
  const s = row.reduce((a, r) => a + r.size, 0) * area / total;
  let max = 0;
  let min = Infinity;
  for (const r of row) {
    const v = r.size * area / total;
    max = Math.max(max, v);
    min = Math.min(min, v);
  }
  return Math.max((w * w * max) / (s * s), (s * s) / (w * w * min));
}

// items: [{size, ...}] по убыванию; возвращает [{item, x, y, w, h}].
export function squarify(items, x, y, w, h) {
  const list = items.filter((i) => i.size > 0);
  const total = list.reduce((a, i) => a + i.size, 0);
  const out = [];
  if (!total || w <= 0 || h <= 0) return out;
  let rest = list;
  let rx = x;
  let ry = y;
  let rw = w;
  let rh = h;
  let restTotal = total;
  while (rest.length) {
    const short = Math.min(rw, rh);
    const area = rw * rh;
    let row = [rest[0]];
    let i = 1;
    while (i < rest.length) {
      const next = [...row, rest[i]];
      if (worst(next, short, restTotal, area) > worst(row, short, restTotal, area)) break;
      row = next;
      i++;
    }
    const rowSum = row.reduce((a, r) => a + r.size, 0);
    const frac = rowSum / restTotal;
    if (rw >= rh) {
      const cw = rw * frac;
      let cy = ry;
      for (const r of row) {
        const ch = rh * (r.size / rowSum);
        out.push({ item: r, x: rx, y: cy, w: cw, h: ch });
        cy += ch;
      }
      rx += cw;
      rw -= cw;
    } else {
      const ch = rh * frac;
      let cx = rx;
      for (const r of row) {
        const cw = rw * (r.size / rowSum);
        out.push({ item: r, x: cx, y: ry, w: cw, h: ch });
        cx += cw;
      }
      ry += ch;
      rh -= ch;
    }
    rest = rest.slice(row.length);
    restTotal -= rowSum;
  }
  return out;
}
