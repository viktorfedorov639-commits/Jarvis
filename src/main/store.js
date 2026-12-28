// Простое локальное JSON-хранилище с атомарной записью.
const fs = require('fs');
const path = require('path');

let baseDir = null;

function init(dir) {
  baseDir = dir;
  fs.mkdirSync(baseDir, { recursive: true });
}

function dataPath(...parts) {
  if (!baseDir) throw new Error('store не инициализирован');
  return path.join(baseDir, ...parts);
}

function ensureDir(...parts) {
  const p = dataPath(...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return typeof fallback === 'function' ? fallback() : structuredClone(fallback);
  }
}

function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
  fs.renameSync(tmp, file);
}

// Отложенная запись: собирает частые изменения в одну запись на диск.
function debouncedWriter(file, getData, delay = 1000) {
  let timer = null;
  let failed = false;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    // Запись идёт из таймера: исключение (диск полон, файл держит антивирус) стало бы
    // необработанной ошибкой главного процесса. Пишем в журнал один раз и пробуем при следующем изменении.
    try {
      writeJSON(file, getData());
      failed = false;
    } catch (e) {
      if (!failed) console.error('Не удалось записать', file, e.message);
      failed = true;
    }
  };
  return {
    schedule() {
      if (!timer) timer = setTimeout(flush, delay);
    },
    flush() {
      if (timer) flush();
    },
  };
}

module.exports = { init, dataPath, ensureDir, readJSON, writeJSON, debouncedWriter };
