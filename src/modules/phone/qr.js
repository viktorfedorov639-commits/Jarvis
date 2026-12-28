// Генератор QR-кода (ISO/IEC 18004) без сторонних библиотек: байтовый режим, версии 1–6,
// уровни коррекции M (по возможности) или L. Хватает для адреса вида http://IP:порт/q?k=… (до 134 байт).

const EC = {
  // версия: [ecc-байт на блок, число блоков, данных в блоке] — у версий 1–6 блоки одинаковые
  M: { 1: [10, 1, 16], 2: [16, 1, 28], 3: [26, 1, 44], 4: [18, 2, 32], 5: [24, 2, 43], 6: [16, 4, 27] },
  L: { 1: [7, 1, 19], 2: [10, 1, 34], 3: [15, 1, 55], 4: [20, 1, 80], 5: [26, 1, 108], 6: [18, 2, 68] },
};
const ECC_BITS = { L: 1, M: 0 };
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };

// ---- GF(256) и Рид–Соломон (примитивный многочлен 0x11D) ----
function gfMul(a, b) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >>> 7) * 0x11d);
    r ^= ((b >>> i) & 1) * a;
  }
  return r & 0xff;
}

function rsDivisor(degree) {
  const res = new Array(degree).fill(0);
  res[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      res[j] = gfMul(res[j], root);
      if (j + 1 < degree) res[j] ^= res[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return res;
}

function rsRemainder(data, divisor) {
  const res = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ res.shift();
    res.push(0);
    divisor.forEach((d, i) => { res[i] ^= gfMul(d, factor); });
  }
  return res;
}

// ---- данные: режим «байты» + длина + UTF-8 + завершение + заполнители ----
function dataCodewords(bytes, capacity) {
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  const max = capacity * 8;
  put(0, Math.min(4, max - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

function chooseVersion(len) {
  for (const ecl of ['M', 'L']) {
    for (let v = 1; v <= 6; v++) {
      const [, blocks, dataLen] = EC[ecl][v];
      if (2 + len <= blocks * dataLen) return { v, ecl };
    }
  }
  throw new Error('Слишком длинный текст для QR-кода');
}

// Код целиком: данные по блокам + коды коррекции, перемежение блоков.
function codewords(bytes, v, ecl) {
  const [ecLen, blocks, dataLen] = EC[ecl][v];
  const data = dataCodewords(bytes, blocks * dataLen);
  const div = rsDivisor(ecLen);
  const bl = [];
  for (let b = 0; b < blocks; b++) {
    const d = data.slice(b * dataLen, (b + 1) * dataLen);
    bl.push({ d, e: rsRemainder(d, div) });
  }
  const out = [];
  for (let i = 0; i < dataLen; i++) for (const b of bl) out.push(b.d[i]);
  for (let i = 0; i < ecLen; i++) for (const b of bl) out.push(b.e[i]);
  return out;
}

// ---- матрица ----
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// 15 бит формата: уровень коррекции + маска, BCH(15,5), XOR 0x5412.
function formatBits(ecl, mask) {
  const data = (ECC_BITS[ecl] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function build(v, ecl, cw, mask) {
  const n = 17 + 4 * v;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, dark) => { m[y][x] = dark; fn[y][x] = true; };

  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); } // синхрополосы
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) { // поисковые узоры + разделители
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < n && y >= 0 && y < n) set(x, y, d !== 2 && d !== 4);
      }
    }
  }
  const al = ALIGN[v];
  al.forEach((ay, i) => al.forEach((ax, j) => { // выравнивающие узоры
    if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const fmt = formatBits(ecl, mask);
  const bit = (i) => ((fmt >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
  set(8, n - 8, true); // всегда тёмный модуль

  // данные «змейкой» снизу справа, пропуская столбец синхрополосы
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
        if (!fn[y][x] && k < cw.length * 8) {
          m[y][x] = ((cw[k >>> 3] >>> (7 - (k & 7))) & 1) === 1;
          k++;
        }
      }
    }
  }
  const mf = MASKS[mask];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fn[y][x] && mf(x, y)) m[y][x] = !m[y][x];
  return { m, fn };
}

// Штраф маски (упрощённо: длинные серии, квадраты 2×2, баланс тёмных) — для выбора удобной для камеры маски.
function penalty(m) {
  const n = m.length;
  let p = 0;
  for (let y = 0; y < n; y++) {
    for (const line of [m[y], m.map((r) => r[y])]) {
      let run = 1;
      for (let x = 1; x <= n; x++) {
        if (x < n && line[x] === line[x - 1]) run++;
        else { if (run >= 5) p += run - 2; run = 1; }
      }
    }
  }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
    const c = m[y][x];
    if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
  }
  const dark = m.flat().filter(Boolean).length;
  p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
  return p;
}

// Текст → { size, modules (true = тёмный), version, ecl, mask }.
function encode(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  const { v, ecl } = chooseVersion(bytes.length);
  const cw = codewords(bytes, v, ecl);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const { m } = build(v, ecl, cw, mask);
    const p = penalty(m);
    if (!best || p < best.p) best = { m, p, mask };
  }
  return { size: best.m.length, modules: best.m, version: v, ecl, mask: best.mask };
}

// QR как SVG (с белой рамкой 4 модуля — нужна сканерам).
function toSvg(text, scale = 8) {
  const q = encode(text);
  const n = q.size + 8;
  let d = '';
  q.modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + 4},${y + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * scale}" height="${n * scale}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function toDataUrl(text, scale) {
  return 'data:image/svg+xml;base64,' + Buffer.from(toSvg(text, scale)).toString('base64');
}

module.exports = { encode, toSvg, toDataUrl, formatBits, gfMul, rsDivisor, rsRemainder, build, codewords, EC, MASKS };
