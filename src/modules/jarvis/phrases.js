// Готовые реплики: свои аудиофайлы (mp3/wav/ogg) из папки пользователя. Название файла = текст фразы.
// Если ответ Jarvis совпадает с фразой — звучит этот файл вместо синтезатора; нейросеть может вставить фразу сама.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AUDIO = /\.(mp3|wav|ogg)$/i;
const MATCH = 0.82; // насколько близко ответ должен совпасть с названием фразы

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();

function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) || 0) + 1);
  return m;
}

function similar(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const x = bigrams(a);
  const y = bigrams(b);
  let inter = 0;
  for (const [k, v] of x) inter += Math.min(v, y.get(k) || 0);
  return (2 * inter) / (a.length + b.length - 2);
}

let cache = { dir: '', list: [], ts: 0 };

// Фразы из папки (кэш на минуту, чтобы не читать диск на каждый ответ).
function list(dir) {
  if (!dir) return [];
  if (cache.dir === dir && Date.now() - cache.ts < 60000) return cache.list;
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => AUDIO.test(f)); } catch { /* папки нет */ }
  const items = files.map((f) => ({ name: f.replace(AUDIO, '').trim(), file: path.join(dir, f), key: norm(f.replace(AUDIO, '')) }));
  cache = { dir, list: items, ts: Date.now() };
  return items;
}

// Лучшее совпадение текста с фразой (или null).
function match(text, dir, min = MATCH) {
  const t = norm(text);
  if (!t) return null;
  let best = null;
  for (const p of list(dir)) {
    const s = similar(t, p.key);
    if (s >= min && (!best || s > best.score)) best = { ...p, score: s };
  }
  return best;
}

// По точному или близкому названию (для действия {"type":"phrase","name":"…"}).
function find(name, dir) {
  return match(name, dir, 0.6);
}

// Копия файла под безопасным именем в папку, откуда «ухо» проигрывает звук.
function stage(phrase, ttsDir) {
  const ext = path.extname(phrase.file).toLowerCase() === '.wav' ? 'wav' : 'mp3';
  const name = 'p' + crypto.createHash('sha1').update(phrase.file).digest('hex').slice(0, 12) + '.' + ext;
  const dest = path.join(ttsDir, name);
  if (!fs.existsSync(dest)) fs.copyFileSync(phrase.file, dest);
  return dest;
}

function reset() {
  cache = { dir: '', list: [], ts: 0 };
}

module.exports = { list, match, find, stage, norm, similar, reset };
