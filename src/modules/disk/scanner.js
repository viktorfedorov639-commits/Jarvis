// Обход папки: дерево размеров. Только чтение, ничего не меняет на диске.
const fs = require('fs');
const path = require('path');

const KEEP_FILES_PER_DIR = 30; // мелкие файлы сворачиваются в одну запись
const TOP_FILES = 100;
const BIG_MIN = 50 * 1024 * 1024; // «забытые большие файлы» — от 50 МБ
const BIG_MAX = 3000;
const DUP_MIN = 1024 * 1024; // дубликаты ищем среди файлов от 1 МБ
const DUP_MAX = 300000;
// Системные файлы и папка Windows: в «забытых» и дубликатах только мешают, удалять их нельзя.
const SYS_FILES = new Set(['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log']);

function scan(root, { onProgress, shouldStop } = {}) {
  const stats = { files: 0, dirs: 0, bytes: 0, errors: 0 };
  const topFiles = [];
  const big = []; // { path, size, mtime, atime }
  const dupCands = []; // [path, size]
  const winDir = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  const isSys = (p) => {
    const l = p.toLowerCase();
    return l === winDir || l.startsWith(winDir + path.sep) || l.includes('\\$recycle.bin');
  };
  let topMin = 0;
  let lastReport = 0;

  function pushTop(p, s) {
    if (topFiles.length >= TOP_FILES && s <= topMin) return;
    topFiles.push({ path: p, size: s });
    if (topFiles.length > TOP_FILES * 2) {
      topFiles.sort((a, b) => b.size - a.size);
      topFiles.length = TOP_FILES;
      topMin = topFiles[topFiles.length - 1].size;
    }
  }

  const rootNode = { n: root, s: 0, f: 0, c: [], files: [], other: 0 };
  // Итеративный обход, чтобы не упереться в глубину стека.
  const stack = [{ node: rootNode, dir: root }];
  const order = [];
  while (stack.length) {
    if (shouldStop && shouldStop()) return null;
    const { node, dir } = stack.pop();
    order.push(node);
    stats.dirs++;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      stats.errors++;
      continue;
    }
    const files = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue; // ссылки и junction-точки не считаем, чтобы не было двойного учёта
      if (e.isDirectory()) {
        const child = { n: e.name, s: 0, f: 0, c: [], files: [], other: 0, parent: node };
        node.c.push(child);
        stack.push({ node: child, dir: full });
      } else if (e.isFile()) {
        let size = 0;
        let st = null;
        try {
          st = fs.lstatSync(full);
          size = st.size;
        } catch {
          stats.errors++;
          continue;
        }
        stats.files++;
        stats.bytes += size;
        node.s += size;
        node.f++;
        files.push({ n: e.name, s: size });
        pushTop(full, size);
        if (size >= DUP_MIN && !SYS_FILES.has(e.name.toLowerCase()) && !isSys(dir)) {
          if (size >= BIG_MIN && big.length < BIG_MAX) big.push({ path: full, size, mtime: st.mtimeMs, atime: st.atimeMs });
          if (dupCands.length < DUP_MAX) dupCands.push([full, size]);
        }
      }
    }
    files.sort((a, b) => b.s - a.s);
    node.files = files.slice(0, KEEP_FILES_PER_DIR);
    node.other = files.slice(KEEP_FILES_PER_DIR).reduce((a, f) => a + f.s, 0);
    const now = Date.now();
    if (onProgress && now - lastReport > 250) {
      lastReport = now;
      onProgress({ ...stats, current: dir });
    }
  }
  // Суммируем размеры снизу вверх (обратный порядок обхода).
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i];
    if (node.parent) {
      node.parent.s += node.s;
      node.parent.f += node.f;
      delete node.parent;
    }
    node.c.sort((a, b) => b.s - a.s);
  }
  topFiles.sort((a, b) => b.size - a.size);
  topFiles.length = Math.min(topFiles.length, TOP_FILES);
  big.sort((a, b) => b.size - a.size);
  return { root: rootNode, topFiles, stats, big, dupCands, dupCapped: dupCands.length >= DUP_MAX };
}

module.exports = { scan };
