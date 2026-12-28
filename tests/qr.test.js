// Генератор QR: проверка независимыми способами — таблица битов формата из стандарта, синдромы
// Рида–Соломона, обратное чтение данных из готовой матрицы, обязательные узоры.
const test = require('node:test');
const assert = require('node:assert');
const qr = require('../src/modules/phone/qr');

// ISO/IEC 18004, таблица битов формата (уровень, маска) → 15 бит.
const TABLE = {
  L: ['111011111000100', '111001011110011', '111110110101010', '111100010011101', '110011000101111', '110001100011000', '110110001000001', '110100101110110'],
  M: ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'],
};

test('биты формата совпадают с таблицей стандарта', () => {
  for (const ecl of ['L', 'M']) {
    TABLE[ecl].forEach((bits, mask) => assert.strictEqual(qr.formatBits(ecl, mask), parseInt(bits, 2), `${ecl}${mask}`));
  }
});

// Синдромы: c(α^i) = 0 для всех i < числа байт коррекции — значит код Рида–Соломона верный.
function syndromesZero(block, ecLen) {
  let alpha = 1;
  for (let i = 0; i < ecLen; i++) {
    let s = 0;
    for (const b of block) s = qr.gfMul(s, alpha) ^ b;
    if (s !== 0) return false;
    alpha = qr.gfMul(alpha, 2);
  }
  return true;
}

// Обратное чтение: снять маску, пройти «змейкой», собрать байты, разобрать блоки и данные.
function readBack(q, text) {
  const n = q.size;
  const bytes = [...Buffer.from(text, 'utf8')];
  const { fn } = qr.build(q.version, q.ecl, qr.codewords(bytes, q.version, q.ecl), q.mask); // карта служебных модулей
  const bits = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
        if (!fn[y][x]) bits.push(q.modules[y][x] !== qr.MASKS[q.mask](x, y) ? 1 : 0);
      }
    }
  }
  const all = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) all.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const [ecLen, blocks, dataLen] = qr.EC[q.ecl][q.version];
  const bl = Array.from({ length: blocks }, () => []);
  for (let i = 0; i < dataLen; i++) for (let b = 0; b < blocks; b++) bl[b].push(all[i * blocks + b]);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < blocks; b++) bl[b].push(all[dataLen * blocks + i * blocks + b]);
  bl.forEach((b) => assert.ok(syndromesZero(b, ecLen), 'синдромы блока не нулевые'));
  const data = bl.flatMap((b) => b.slice(0, dataLen));
  const stream = data.flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >>> (7 - i)) & 1));
  const read = (from, len) => stream.slice(from, from + len).reduce((a, b) => (a << 1) | b, 0);
  assert.strictEqual(read(0, 4), 0b0100, 'режим «байты»');
  const len = read(4, 8);
  const out = Buffer.from(Array.from({ length: len }, (_, i) => read(12 + i * 8, 8)));
  return out.toString('utf8');
}

function formatFromMatrix(q) {
  // Первая копия: столбец 8 (строки 0–5, 7, 8) и строка 8 (столбцы 7, 5–0) — по стандарту.
  const m = q.modules;
  const at = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  return at.reduce((acc, [x, y], i) => acc | ((m[y][x] ? 1 : 0) << i), 0);
}

test('QR для адресов разной длины: данные читаются обратно, коды коррекции верные', () => {
  const urls = [
    'http://192.168.1.5:47900/',
    'http://192.168.1.105:47900/q?k=' + 'a1b2c3d4e5f6'.repeat(4),
    'http://10.0.0.25:47900/q?k=' + 'f'.repeat(48) + '&n=Realme',
  ];
  for (const u of urls) {
    const q = qr.encode(u);
    assert.strictEqual(q.size, 17 + 4 * q.version);
    assert.strictEqual(readBack(q, u), u);
    assert.strictEqual(formatFromMatrix(q), qr.formatBits(q.ecl, q.mask), 'биты формата в матрице');
  }
  assert.throws(() => qr.encode('x'.repeat(200)), /Слишком длинный/);
});

test('обязательные узоры: поисковые квадраты, синхрополосы, тёмный модуль', () => {
  const q = qr.encode('http://192.168.1.105:47900/q?k=' + '0'.repeat(48));
  const m = q.modules;
  const n = q.size;
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    assert.ok(m[cy][cx] && m[cy - 3][cx - 3] && !m[cy - 2][cx - 2] && m[cy - 1][cx - 1], 'поисковый узор');
  }
  for (let i = 8; i < n - 8; i++) {
    assert.strictEqual(m[6][i], i % 2 === 0);
    assert.strictEqual(m[i][6], i % 2 === 0);
  }
  assert.strictEqual(m[n - 8][8], true);
  assert.match(qr.toSvg('test'), /^<svg[^>]+viewBox="0 0 29 29"/);
});
