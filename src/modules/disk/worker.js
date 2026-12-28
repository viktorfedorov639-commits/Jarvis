// Поток сканирования: не блокирует интерфейс. Отмена — через worker.terminate() в главном процессе.
const { parentPort, workerData } = require('worker_threads');
const { scan } = require('./scanner');

const result = scan(workerData.root, {
  onProgress: (p) => parentPort.postMessage({ type: 'progress', data: p }),
});
parentPort.postMessage({ type: 'done', data: result });
