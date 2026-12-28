// Визуализатор диска: сканирование, данные для treemap, топ тяжёлых файлов/папок, корзина.
const { app, dialog, shell, Notification } = require('electron');
const { Worker } = require('worker_threads');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const tempclean = require('./tempclean');
const insights = require('./insights');
const programsLogic = require('./programs');

const SNAPSHOT_MS = 6 * 3600000;
const WARN_DAYS = 14; // предупреждать, если диск заполнится раньше

let ctx = null;
let cleaning = false;

// Папка временных файлов пользователя; проверяем, что это действительно ...\Temp внутри профиля.
function tempDir() {
  const dir = path.resolve(app.getPath('temp'));
  const home = path.resolve(app.getPath('home')).toLowerCase();
  if (path.basename(dir).toLowerCase() !== 'temp' || !dir.toLowerCase().startsWith(home + path.sep)) {
    throw new Error('Не удалось надёжно определить папку временных файлов: ' + dir);
  }
  return dir;
}

function fmtMB(b) {
  return b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} ГБ` : `${Math.round(b / 1024 ** 2)} МБ`;
}
let worker = null;
let result = null; // { root, topFiles, stats, rootPath, finished, big, dupCands }
let dupWorker = null;
let dups = null; // { groups, total, wasted, rootPath, finished }
let snapTimer = null;
const drivesCache = { ts: 0, promise: null };

function workerPath(name = 'worker.js') {
  return path.join(__dirname, name).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

// Самый свежий mtime в папке — «активность» программы; кап по файлам, чтобы не гулять по большим играм.
async function folderMtime(dir, maxFiles = 3000) {
  let newest = 0;
  let count = 0;
  const stack = [dir];
  while (stack.length && count < maxFiles) {
    const d = stack.pop();
    let list;
    try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      if (count >= maxFiles) break;
      if (e.isDirectory()) stack.push(path.join(d, e.name));
      else if (e.isFile()) {
        count++;
        try {
          const st = await fs.promises.stat(path.join(d, e.name));
          if (st.mtimeMs > newest) newest = st.mtimeMs;
        } catch { /* файл занят */ }
      }
    }
  }
  return newest || null;
}

let programsCache = { ts: 0, data: null };

const under = (f, p) => f === p || f.startsWith(p + path.sep);

// Удалённый файл/папку убираем из «забытых» и из групп дубликатов.
function dropFromLists(p) {
  if (result) {
    result.big = (result.big || []).filter((f) => !under(f.path, p));
    result.dupCands = (result.dupCands || []).filter(([f]) => !under(f, p));
  }
  if (dups) {
    for (const g of dups.groups) g.files = g.files.filter((f) => !under(f.path, p));
    dups.groups = dups.groups.filter((g) => g.files.length > 1);
    for (const g of dups.groups) g.wasted = g.size * (g.files.length - 1);
    dups.wasted = dups.groups.reduce((a, g) => a + g.wasted, 0);
  }
}

// ---- Прогноз заполнения: одна точка свободного места в день на каждый локальный диск ----
const spaceFile = () => ctx.store.dataPath('disk', 'space.json');

async function snapshot() {
  const list = (await api.drives()).filter((d) => d.type === 3);
  if (!list.length) return;
  const data = ctx.store.readJSON(spaceFile(), { history: {}, warned: {} });
  for (const d of list) insights.record(data.history, d.root, { free: d.free, size: d.size });
  // Диск вот-вот заполнится — напоминаем не чаще раза в неделю.
  for (const d of list) {
    const f = insights.forecast(data.history[d.root]);
    const warned = data.warned[d.root] || 0;
    if (f.status === 'shrinking' && f.days <= WARN_DAYS && Date.now() - warned > 7 * 86400000 && Notification.isSupported()) {
      data.warned[d.root] = Date.now();
      const n = new Notification({ title: `💽 Диск ${d.root} скоро заполнится`, body: `Свободно ${fmtMB(d.free)}, при нынешнем темпе хватит примерно на ${f.days} дн.` });
      n.on('click', () => ctx.showMain('disk'));
      n.show();
    }
  }
  ctx.store.ensureDir('disk');
  ctx.store.writeJSON(spaceFile(), data);
}

// Находит узел дерева по полному пути.
function findNode(p) {
  if (!result) throw new Error('Сначала выполните сканирование');
  const rootPath = result.rootPath;
  const rel = path.relative(rootPath, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Путь вне просканированной папки');
  let node = result.root;
  const chain = [node];
  for (const part of rel.split(path.sep).filter(Boolean)) {
    node = node.c.find((c) => c.n === part);
    if (!node) return { node: null, chain };
    chain.push(node);
  }
  return { node, chain };
}

function view(node, p, depth) {
  const children = node.c.map((c) => ({
    name: c.n, path: path.join(p, c.n), size: c.s, files: c.f, dir: true,
    children: depth > 1 ? view(c, path.join(p, c.n), depth - 1).children : undefined,
  }));
  for (const f of node.files) children.push({ name: f.n, path: path.join(p, f.n), size: f.s, dir: false });
  if (node.other > 0) children.push({ name: 'Мелкие файлы', path: null, size: node.other, dir: false, group: true });
  children.sort((a, b) => b.size - a.size);
  return { path: p, size: node.s, files: node.f, children };
}

function topFolders(limit = 50) {
  const out = [];
  const walk = (node, p, depth) => {
    if (depth > 0) out.push({ path: p, size: node.s, files: node.f });
    for (const c of node.c) walk(c, path.join(p, c.n), depth + 1);
  };
  walk(result.root, result.rootPath, 0);
  out.sort((a, b) => b.size - a.size);
  return out.slice(0, limit);
}

function isProtected(p) {
  const norm = path.resolve(p).toLowerCase();
  const win = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  return norm === path.parse(norm).root || norm === win || norm.startsWith(win + path.sep);
}

// Вычитает удалённый элемент из размеров всех родителей.
function removeFromTree(p) {
  const parentPath = path.dirname(p);
  const { node: parent, chain } = findNode(parentPath);
  if (!parent) return;
  const name = path.basename(p);
  let size = 0;
  let files = 0;
  const di = parent.c.findIndex((c) => c.n === name);
  if (di >= 0) {
    size = parent.c[di].s;
    files = parent.c[di].f;
    parent.c.splice(di, 1);
  } else {
    const fi = parent.files.findIndex((f) => f.n === name);
    if (fi >= 0) {
      size = parent.files[fi].s;
      files = 1;
      parent.files.splice(fi, 1);
    }
  }
  for (const n of chain) {
    n.s -= size;
    n.f -= files;
  }
  result.topFiles = result.topFiles.filter((f) => f.path !== p && !f.path.startsWith(p + path.sep));
}

const api = {
  async pickFolder() {
    const r = await dialog.showOpenDialog(ctx.mainWindow(), { properties: ['openDirectory'], title: 'Выберите папку или диск' });
    return r.canceled ? null : r.filePaths[0];
  },
  drives() {
    // Кэш на 30 секунд: запрос к WMI занимает пару секунд.
    if (drivesCache.promise && Date.now() - drivesCache.ts < 30000) return drivesCache.promise;
    drivesCache.ts = Date.now();
    drivesCache.promise = new Promise((resolve) => {
      const cmd = '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,Size,FreeSpace,VolumeName,DriveType | ConvertTo-Json -Compress';
      execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (err, out) => {
        if (err) return resolve([]);
        try {
          const list = [].concat(JSON.parse(out));
          resolve(list.filter((d) => d.Size).map((d) => ({
            root: d.DeviceID + '\\', label: d.VolumeName || '', size: d.Size, free: d.FreeSpace, type: d.DriveType,
          })));
        } catch {
          resolve([]);
        }
      });
    });
    return drivesCache.promise;
  },
  scan(root) {
    if (!root) throw new Error('Не выбрана папка');
    api.cancel();
    api.cancelDups();
    const rootPath = path.resolve(root);
    result = null;
    dups = null;
    worker = new Worker(workerPath(), { workerData: { root: rootPath } });
    const started = Date.now();
    worker.on('message', (m) => {
      if (m.type === 'progress') ctx.emit('disk', 'progress', m.data);
      if (m.type === 'done') {
        result = { ...m.data, rootPath, finished: Date.now(), took: Date.now() - started };
        worker = null;
        ctx.emit('disk', 'done', { rootPath, stats: result.stats, took: result.took });
      }
    });
    worker.on('error', (e) => {
      worker = null;
      ctx.emit('disk', 'error', e.message);
    });
    return true;
  },
  cancel() {
    if (worker) {
      worker.terminate();
      worker = null;
      ctx.emit('disk', 'cancelled');
    }
    return true;
  },
  status() {
    return { scanning: !!worker, rootPath: result && result.rootPath, stats: result && result.stats };
  },
  node(p, depth = 2) {
    const target = p || result.rootPath;
    const { node } = findNode(target);
    if (!node) throw new Error('Папка не найдена в результатах');
    return view(node, target, depth);
  },
  top() {
    if (!result) return { files: [], folders: [] };
    return { files: result.topFiles.slice(0, 50), folders: topFolders(50) };
  },
  // Большие файлы (от 50 МБ), которые давно не открывали и не меняли.
  forgotten({ days = 180 } = {}) {
    if (!result) return { files: [], total: 0 };
    const files = insights.forgotten(result.big || [], { days: Math.max(30, Math.min(3650, Number(days) || 180)) });
    return { files, total: files.reduce((a, f) => a + f.size, 0) };
  },
  findDups() {
    if (!result) throw new Error('Сначала выполните сканирование');
    if (dupWorker) return true;
    const rootPath = result.rootPath;
    const started = Date.now();
    dups = null;
    dupWorker = new Worker(workerPath('dupworker.js'), { workerData: { cands: result.dupCands || [] } });
    dupWorker.on('message', (m) => {
      if (m.type === 'progress') ctx.emit('disk', 'dupProgress', m.data);
      if (m.type === 'done') {
        dups = { ...m.data, rootPath, finished: Date.now(), took: Date.now() - started, capped: !!result?.dupCapped };
        dupWorker = null;
        ctx.emit('disk', 'dupDone', { total: dups.total, wasted: dups.wasted });
      }
    });
    dupWorker.on('error', (e) => {
      dupWorker = null;
      ctx.emit('disk', 'dupError', e.message);
    });
    return true;
  },
  cancelDups() {
    if (dupWorker) {
      dupWorker.terminate();
      dupWorker = null;
      ctx.emit('disk', 'dupCancelled');
    }
    return true;
  },
  dups() {
    return { running: !!dupWorker, result: dups && result && dups.rootPath === result.rootPath ? dups : null };
  },
  // Установленные программы: размер, давность запуска (UserAssist), активность папки, типовой мусор.
  async programs({ force = false } = {}) {
    if (!force && programsCache.data && Date.now() - programsCache.ts < 600000) return programsCache.data;
    const out = await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', workerPath('programs.ps1')], { windowsHide: true, timeout: 120000, maxBuffer: 8 << 20 }, (err, stdout) => {
        if (err) return reject(new Error('Не удалось прочитать список программ: ' + err.message));
        try { resolve(JSON.parse(String(stdout).trim())); } catch { reject(new Error('Некорректный ответ опроса программ')); }
      });
    });
    const lastRun = {};
    const appRuns = {};
    for (const r of out.runs || []) {
      if (r.dir) { const k = String(r.dir).toLowerCase(); lastRun[k] = Math.max(lastRun[k] || 0, r.ts); }
      if (r.app) { appRuns[r.app] = Math.max(appRuns[r.app] || 0, r.ts); }
    }
    const entries = (out.programs || []).map((p) => ({
      name: p.DisplayName, version: p.DisplayVersion, publisher: p.Publisher,
      installDate: p.InstallDate, sizeKb: p.EstimatedSize, location: p.InstallLocation,
      uninstall: p.UninstallString, system: !!p.SystemComponent,
    }));
    // «Активность» папки установки для кандидатов (не для системного софта).
    const mtimes = {};
    let scanned = 0;
    for (const e of entries) {
      if (!e.location || scanned >= 40) continue;
      if (programsLogic.SYSTEM_RE.test(e.name) || programsLogic.SYSTEM_RE.test(e.publisher || '')) continue;
      const dir = path.resolve(e.location);
      const low = dir.toLowerCase();
      if (!/^[a-z]:\\(program files( \(x86\))?|programdata|users)\\/.test(low) && path.parse(low).root === low) continue;
      scanned++;
      const ts = await folderMtime(dir);
      if (ts) mtimes[low] = ts;
    }
    const data = programsLogic.analyze(entries, { lastRun, appRuns, folderMtime: mtimes });
    programsCache = { ts: Date.now(), data };
    return data;
  },
  // «Установка и удаление программ» Windows — удалять оттуда, а не папки вручную.
  programsPanel() {
    execFile('rundll32.exe', ['shell32.dll,Control_RunDLL', 'appwiz.cpl'], { windowsHide: false });
    return true;
  },
  revealLocation(loc) {
    if (loc && fs.existsSync(loc)) shell.openPath(loc);
    return true;
  },
  // Прогноз по каждому локальному диску.
  async forecast() {
    await snapshot().catch(() => {});
    const data = ctx.store.readJSON(spaceFile(), { history: {} });
    const list = (await api.drives()).filter((d) => d.type === 3);
    return list.map((d) => ({ root: d.root, label: d.label, ...insights.forecast(data.history[d.root]), size: d.size, free: d.free }));
  },
  reveal(p) {
    shell.showItemInFolder(p);
    return true;
  },
  async tempInfo() {
    const dir = tempDir();
    return { dir, ...(await tempclean.measure(dir)) };
  },
  // Очистка %TEMP%: насовсем, только после подтверждения; свежие и занятые файлы пропускаются.
  async cleanTemp() {
    if (cleaning) throw new Error('Очистка уже идёт');
    const dir = tempDir();
    const info = await tempclean.measure(dir);
    if (!info.files) {
      await dialog.showMessageBox(ctx.mainWindow(), { type: 'info', message: 'Очищать нечего', detail: `В ${dir} нет файлов старше суток.` });
      return null;
    }
    const r = await dialog.showMessageBox(ctx.mainWindow(), {
      type: 'warning',
      buttons: ['Удалить насовсем', 'Отмена'],
      defaultId: 1,
      cancelId: 1,
      title: 'Очистка временных файлов',
      message: `Удалить ${fmtMB(info.bytes)} временных файлов (${info.files.toLocaleString('ru-RU')} шт.)?`,
      detail: `${dir}\n\nФайлы удаляются без Корзины, восстановить их будет нельзя.\n` +
        `Не трогаются: файлы младше суток (${fmtMB(info.recentBytes)}) и файлы, занятые запущенными программами.`,
    });
    if (r.response !== 0) return null;
    cleaning = true;
    try {
      const res = await tempclean.clean(dir, { onProgress: (p) => ctx.emit('disk', 'cleanProgress', p) });
      drivesCache.promise = null; // свободное место изменилось
      return res;
    } finally {
      cleaning = false;
    }
  },
  // Удаление только в корзину и только после подтверждения пользователя.
  async trash(p) {
    if (!p) throw new Error('Не указан путь');
    if (isProtected(p)) throw new Error('Этот путь защищён: корень диска и папка Windows не удаляются');
    const r = await dialog.showMessageBox(ctx.mainWindow(), {
      type: 'warning',
      buttons: ['Переместить в корзину', 'Отмена'],
      defaultId: 1,
      cancelId: 1,
      title: 'Подтверждение',
      message: 'Переместить в корзину?',
      detail: p + '\n\nВосстановить можно из Корзины Windows.',
    });
    if (r.response !== 0) return false;
    await shell.trashItem(p);
    drivesCache.promise = null;
    dropFromLists(p);
    // Файл уже в корзине: сбой обновления дерева (удалён корень сканирования) — не ошибка удаления.
    try { if (result) removeFromTree(p); } catch { result = null; }
    return true;
  },
};

module.exports = {
  id: 'disk',
  api,
  async start(c) {
    ctx = c;
    // Первая точка — через 20 с после запуска (не мешаем старту), дальше каждые 6 часов.
    snapTimer = setTimeout(function loop() {
      snapshot().catch((e) => console.error('disk snapshot:', e));
      snapTimer = setTimeout(loop, SNAPSHOT_MS);
    }, 20000);
  },
  async stop() {
    clearTimeout(snapTimer);
    api.cancel();
    api.cancelDups();
    result = null;
    dups = null;
  },
};
