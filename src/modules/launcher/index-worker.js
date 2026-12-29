// Поток индексации файлов для лаунчера (без Everything): обход пользовательских папок, только имена.
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const SKIP = /^(node_modules|\.git|\.cache|__pycache__|\$recycle\.bin|appdata|\.vs|\.idea|venv|\.venv|dist|build|target|obj|bin)$/i;
const MAX = workerData.max || 200000;
const CHUNK = 4096; // не тащим 200k строк одним postMessage — отдаём порциями, главный поток не замирает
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
      files.push([full, 1, e.name]);
      walk(full, depth + 1);
    } else if (e.isFile()) {
      files.push([full, 0, e.name]);
    }
  }
}

for (const root of workerData.roots) walk(root, 0);

// Отдаём порциями, а не одним гигантским сообщением (JSON-сериализация 200k строк ≈ заморозка UI).
if (parentPort) {
  for (let i = 0; i < files.length; i += CHUNK) parentPort.postMessage({ t: 'chunk', items: files.slice(i, i + CHUNK) });
  parentPort.postMessage({ t: 'done', count: files.length });
}