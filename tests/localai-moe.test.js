// Локальный ИИ: заголовок GGUF (MoE или обычная модель) и раскладка экспертов между видеокартой и ОЗУ.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gguf = require('../src/modules/localai/gguf');

const GB = 1024 ** 3;

// Мини-файл GGUF v3: заголовок, ключи и (для правдоподобия) огромный массив строк словаря.
function makeGguf(kv, { vocab = 0 } = {}) {
  const parts = [];
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); parts.push(b); };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); parts.push(b); };
  const str = (s) => { const b = Buffer.from(s, 'utf8'); u64(b.length); parts.push(b); };
  parts.push(Buffer.from('GGUF', 'latin1'));
  u32(3);
  u64(0);
  u64(kv.length + (vocab ? 1 : 0));
  for (const [k, t, v] of kv) {
    str(k);
    u32(t);
    if (t === 8) str(v);
    else if (t === 4) u32(v);
    else if (t === 10) u64(v);
  }
  if (vocab) {
    str('tokenizer.ggml.tokens');
    u32(9);
    u32(8);
    u64(vocab);
    for (let i = 0; i < vocab; i++) str('tok' + i);
  }
  return Buffer.concat(parts);
}

const moeKv = [['general.architecture', 8, 'qwen3moe'], ['general.name', 8, 'Qwen3-30B-A3B'], ['qwen3moe.block_count', 4, 48],
  ['qwen3moe.expert_count', 4, 128], ['qwen3moe.expert_used_count', 4, 8], ['qwen3moe.context_length', 10, 40960]];

test('GGUF: MoE-модель распознаётся — эксперты, активные эксперты, слои', () => {
  const m = gguf.parse(makeGguf(moeKv, { vocab: 2000 }));
  assert.deepStrictEqual(m, { arch: 'qwen3moe', name: 'Qwen3-30B-A3B', blockCount: 48, expertCount: 128, expertUsed: 8, contextLength: 40960 });
});

test('GGUF: обычная модель — экспертов 0; чужой файл — ошибка; обрезанный словарь не мешает', () => {
  const dense = gguf.parse(makeGguf([['general.architecture', 8, 'qwen35'], ['qwen35.block_count', 4, 32]]));
  assert.deepStrictEqual([dense.arch, dense.blockCount, dense.expertCount], ['qwen35', 32, 0]);
  assert.throws(() => gguf.parse(Buffer.from('PK\x03\x04 not a model, just padding....')), /не файл GGUF/);
  // Заголовок длиннее прочитанного куска (словарь на сотни тысяч токенов): параметры архитектуры всё равно есть.
  const full = makeGguf(moeKv, { vocab: 5000 });
  assert.strictEqual(gguf.parse(full.subarray(0, full.length - 1000)).expertCount, 128);
});

test('GGUF: readMeta читает только начало файла', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dp-gguf-')), 'm.gguf');
  fs.writeFileSync(f, makeGguf(moeKv));
  assert.strictEqual(gguf.readMeta(f).blockCount, 48);
});

test('MoE: раскладка по видеопамяти', () => {
  const meta = { blockCount: 48, expertCount: 128, expertUsed: 8 };
  // 17 ГБ модель, 8 ГБ видеопамяти: часть экспертов в ОЗУ, всё остальное — на видеокарте.
  const p = gguf.moePlan({ meta, fileSize: 17 * GB, vram: 8 * GB, mode: 'auto' });
  assert.strictEqual(p.args[0], '-ngl');
  assert.strictEqual(p.args[2], '--n-cpu-moe');
  const n = +p.args[3];
  assert.ok(n > 24 && n < 48, 'большая часть экспертов в ОЗУ, но не все: ' + n);
  // влезает целиком — ничего не трогаем
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 5 * GB, vram: 8 * GB }).args, []);
  // видеопамять не определена — все эксперты в ОЗУ (надёжно и всё равно быстро)
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 17 * GB, vram: 0 }).args, ['-ngl', '999', '--cpu-moe']);
  // огромная модель — все эксперты в ОЗУ
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 200 * GB, vram: 8 * GB }).args, ['-ngl', '999', '--cpu-moe']);
  // ручные режимы
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 17 * GB, vram: 8 * GB, mode: 'all' }).args, ['-ngl', '999', '--cpu-moe']);
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 17 * GB, vram: 8 * GB, mode: '20' }).args, ['-ngl', '999', '--n-cpu-moe', '20']);
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 17 * GB, vram: 8 * GB, mode: '99' }).args, ['-ngl', '999', '--n-cpu-moe', '48']);
  assert.deepStrictEqual(gguf.moePlan({ meta, fileSize: 17 * GB, vram: 8 * GB, mode: 'off' }).args, []);
  // обычная модель и неизвестная модель — без изменений
  assert.deepStrictEqual(gguf.moePlan({ meta: { blockCount: 32, expertCount: 0 }, fileSize: 17 * GB, vram: 8 * GB }).args, []);
  assert.deepStrictEqual(gguf.moePlan({ meta: null, fileSize: 17 * GB, vram: 8 * GB }).args, []);
});

test('llama-server: доп. аргументы раскладки попадают в команду запуска', () => {
  const engine = require('../src/modules/localai/engine');
  const a = engine.args({ model: 'm.gguf', ctx: 8192, think: false, port: 1234, extra: ['-ngl', '999', '--n-cpu-moe', '30'] });
  assert.deepStrictEqual(a.slice(0, 12), ['-m', 'm.gguf', '--host', '127.0.0.1', '--port', '1234', '-c', '8192', '-ngl', '999', '--n-cpu-moe', '30']);
  assert.ok(!engine.args({ model: 'm', port: 1 }).includes('--cpu-moe'));
});
