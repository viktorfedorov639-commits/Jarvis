// Поток поиска дубликатов: читает и хеширует файлы, не блокируя интерфейс. Отмена — worker.terminate().
const { parentPort, workerData } = require('worker_threads');
const { findDuplicates } = require('./insights');

const result = findDuplicates(workerData.cands, {
  onProgress: (p) => parentPort.postMessage({ type: 'progress', data: p }),
});
parentPort.postMessage({ type: 'done', data: result });
