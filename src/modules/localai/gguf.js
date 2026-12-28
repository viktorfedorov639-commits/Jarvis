// Чтение метаданных модели .gguf (только заголовок, без загрузки весов): архитектура, число слоёв,
// число «экспертов» (MoE). Нужно, чтобы понять, как раскладывать модель между видеокартой и ОЗУ.
const fs = require('fs');

const HEAD_BYTES = 4 * 1024 * 1024; // параметры архитектуры идут в начале, до огромного словаря токенизатора
// Размеры скалярных типов GGUF: 0 u8, 1 i8, 2 u16, 3 i16, 4 u32, 5 i32, 6 f32, 7 bool, 10 u64, 11 i64, 12 f64.
const SIZE = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const STRING = 8;
const ARRAY = 9;

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new RangeError('конец буфера'); }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  u64() { this.need(8); const v = Number(this.b.readBigUInt64LE(this.o)); this.o += 8; return v; }
  str() { const n = this.u64(); this.need(n); const s = this.b.toString('utf8', this.o, this.o + n); this.o += n; return s; }
  scalar(t) {
    this.need(SIZE[t]);
    const b = this.b;
    const o = this.o;
    this.o += SIZE[t];
    switch (t) {
      case 0: return b.readUInt8(o);
      case 1: return b.readInt8(o);
      case 2: return b.readUInt16LE(o);
      case 3: return b.readInt16LE(o);
      case 4: return b.readUInt32LE(o);
      case 5: return b.readInt32LE(o);
      case 6: return b.readFloatLE(o);
      case 7: return b.readUInt8(o) !== 0;
      case 10: return Number(b.readBigUInt64LE(o));
      case 11: return Number(b.readBigInt64LE(o));
      default: return b.readDoubleLE(o);
    }
  }
  value(t) {
    if (t === STRING) return this.str();
    if (t === ARRAY) {
      const et = this.u32();
      const n = this.u64();
      // Массивы (словарь токенизатора) пропускаем, не разбирая.
      if (et === STRING) { for (let i = 0; i < n; i++) this.str(); return null; }
      if (!(et in SIZE)) throw new Error('неизвестный тип массива ' + et);
      this.need(n * SIZE[et]);
      this.o += n * SIZE[et];
      return null;
    }
    if (!(t in SIZE)) throw new Error('неизвестный тип ' + t);
    return this.scalar(t);
  }
}

// Разбор заголовка из буфера. Возвращает то, что успели прочитать (словарь может не поместиться — не страшно).
function parse(buf) {
  if (buf.length < 24 || buf.toString('latin1', 0, 4) !== 'GGUF') throw new Error('Это не файл GGUF');
  const r = new Reader(buf);
  r.o = 4;
  const version = r.u32();
  if (version < 2) throw new Error('Старый формат GGUF v' + version);
  r.u64(); // число тензоров
  const kvCount = r.u64();
  const kv = {};
  try {
    for (let i = 0; i < kvCount; i++) {
      const key = r.str();
      const v = r.value(r.u32());
      if (v !== null) kv[key] = v;
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }
  const arch = String(kv['general.architecture'] || '');
  const num = (k) => (Number.isFinite(kv[`${arch}.${k}`]) ? kv[`${arch}.${k}`] : 0);
  return {
    arch,
    name: String(kv['general.name'] || ''),
    blockCount: num('block_count'),
    expertCount: num('expert_count'),
    expertUsed: num('expert_used_count'),
    contextLength: num('context_length'),
  };
}

function readMeta(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, fs.fstatSync(fd).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return parse(buf);
  } finally {
    fs.closeSync(fd);
  }
}

// Раскладка MoE-модели: «эксперты» части слоёв — в ОЗУ, остальное (внимание, общие веса, кэш) —
// на видеокарте. mode: 'off' | 'auto' | 'all' | число слоёв с экспертами в ОЗУ.
// Возвращает дополнительные аргументы llama-server и пояснение для интерфейса.
function moePlan({ meta, fileSize, vram, mode = 'auto' }) {
  const isMoe = meta && meta.expertCount > 1 && meta.blockCount > 0;
  if (mode === 'off' || !isMoe) return { args: [], note: isMoe ? 'MoE-ускорение выключено' : '' };
  if (mode === 'all') return { args: ['-ngl', '999', '--cpu-moe'], note: 'Все эксперты в ОЗУ, остальное на видеокарте' };
  const layers = meta.blockCount;
  if (Number.isInteger(+mode) && +mode >= 0) {
    const n = Math.min(layers, +mode);
    return { args: ['-ngl', '999', '--n-cpu-moe', String(n)], note: `Эксперты ${n} из ${layers} слоёв в ОЗУ` };
  }
  // auto: модель целиком влезает в видеопамять — ничего не выносим (так быстрее всего).
  const reserve = 1.5 * 1024 ** 3; // кэш контекста, буферы вычислений, рабочий стол Windows
  if (!vram) return { args: ['-ngl', '999', '--cpu-moe'], note: 'Видеопамять не определена — все эксперты в ОЗУ' };
  const budget = vram - reserve;
  if (fileSize <= budget) return { args: [], note: 'Модель целиком помещается в видеопамять' };
  // Эксперты — почти весь вес MoE-модели (~95%); считаем, сколько слоёв с экспертами не влезает.
  const perLayer = (fileSize * 0.95) / layers;
  const shared = fileSize * 0.05;
  const fit = Math.max(0, Math.floor((budget - shared) / perLayer));
  const n = Math.min(layers, layers - fit);
  return n >= layers
    ? { args: ['-ngl', '999', '--cpu-moe'], note: 'Все эксперты в ОЗУ, остальное на видеокарте' }
    : { args: ['-ngl', '999', '--n-cpu-moe', String(n)], note: `Эксперты ${n} из ${layers} слоёв в ОЗУ, остальное на видеокарте` };
}

module.exports = { parse, readMeta, moePlan };
