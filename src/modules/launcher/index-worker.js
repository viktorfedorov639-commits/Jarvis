// Поток индексации файлов для лаунчера (без Everything): обход пользовательских папок, только имена.
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const SKIP = /^(node_modules|\.git|\.cache|__pycache__|\$recycle\.bin|appdata|\.vs|\.idea|venv|\.venv|dist|build|target|obj|bin)$/i;
const MAX = workerData.max || 200000;
const files = [];

function walk(dir, depth) {
  if (files.length >= MAX || depth > (workerData.depth || 7)) return;
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    if (files.length >= MAX) return;
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP.test(e.name)) continue;
      files.push([full, 1]);
      walk(full, depth + 1);
    } else if (e.isFile()) {
      files.push([full, 0]);
    }
  }
}

for (const root of workerData.roots) walk(root, 0);
parentPort.postMessage(files);
