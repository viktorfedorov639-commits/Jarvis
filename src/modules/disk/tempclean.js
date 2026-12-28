// Очистка папки временных файлов (%TEMP%): подсчёт и удаление старых файлов.
// Свежие файлы (моложе minAgeMs) и занятые программами пропускаются, ссылки не трогаются.
const fs = require('fs');
const path = require('path');

const DAY = 24 * 3600 * 1000;
// Ролики NVIDIA «Моменты» пишутся в %TEMP%\Highlights — это записи пользователя, а не мусор.
const KEEP = (full) => /[\\/]Highlights[\\/]/i.test(full);

// Обходит папку и вызывает onFile(full, stat) для каждого обычного файла; возвращает папки (вложенные — позже).
async function walk(root, onFile) {
  const dirs = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        dirs.push(full);
        stack.push(full);
      } else if (e.isFile()) {
        let st;
        try {
          st = await fs.promises.lstat(full);
        } catch {
          continue;
        }
        await onFile(full, st);
      }
    }
  }
  return dirs;
}

async function measure(root, { minAgeMs = DAY, now = Date.now(), skip = KEEP } = {}) {
  const r = { bytes: 0, files: 0, recentBytes: 0, recentFiles: 0 };
  await walk(root, (full, st) => {
    if (skip && skip(full)) return;
    if (now - st.mtimeMs < minAgeMs) {
      r.recentBytes += st.size;
      r.recentFiles++;
    } else {
      r.bytes += st.size;
      r.files++;
    }
  });
  return r;
}

async function clean(root, { minAgeMs = DAY, now = Date.now(), onProgress, skip = KEEP } = {}) {
  const r = { freed: 0, deleted: 0, failed: 0 };
  let last = 0;
  const dirs = await walk(root, async (full, st) => {
    if (skip && skip(full)) return;
    if (now - st.mtimeMs < minAgeMs) return;
    try {
      await fs.promises.unlink(full);
      r.freed += st.size;
      r.deleted++;
    } catch {
      r.failed++; // файл занят программой или нет прав — пропускаем
    }
    if (onProgress && Date.now() - last > 300) {
      last = Date.now();
      onProgress({ ...r });
    }
  });
  // Пустые папки удаляем от самых глубоких к верхним; непустые останутся.
  dirs.sort((a, b) => b.length - a.length);
  for (const d of dirs) {
    try {
      await fs.promises.rmdir(d);
    } catch {
      // в папке остались свежие или занятые файлы
    }
  }
  return r;
}

module.exports = { measure, clean, DAY };
