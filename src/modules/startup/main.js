// Менеджер автозагрузки: список, оценка влияния, обратимое включение/отключение с резервными копиями.
// Отключение делается так же, как в Диспетчере задач: через ключи StartupApproved (записи не удаляются).
const { execFile } = require('child_process');
const { shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { estimate } = require('./impact');

const APPROVED = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved';

let ctx = null;

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', ...opts }, (err, out, errOut) => {
      if (err) {
        err.stderr = String(errOut || '');
        return reject(err);
      }
      resolve(String(out));
    });
  });
}

function scriptPath(name) {
  return path.join(__dirname, name).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

const backupDir = () => ctx.store.ensureDir('startup', 'backups');
const journalFile = () => ctx.store.dataPath('startup', 'journal.json');
const readJournal = () => ctx.store.readJSON(journalFile(), []);
const reportFile = () => ctx.store.dataPath('startup', 'logon-report.json');

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function slug(s) {
  return String(s).replace(/[^\w.-]+/g, '_').slice(0, 60);
}

// Запуск с правами администратора (появится окно UAC). Нужен для HKLM и системных задач.
async function runElevated(file, args) {
  const argLine = args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ').replace(/'/g, "''");
  const ps = `$p = Start-Process -FilePath '${file}' -ArgumentList '${argLine}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode`;
  try {
    await run('powershell.exe', ['-NoProfile', '-Command', ps]);
  } catch (e) {
    throw new Error('Изменение не выполнено: нужны права администратора (запрос UAC отклонён или завершился ошибкой)');
  }
}

// Общесистемные записи (HKLM, задачи) обычно требуют прав администратора: при ошибке просим повышение.
async function withElevation(item, file, args) {
  try {
    await run(file, args);
    return false;
  } catch (e) {
    if (!(item.hive === 'HKLM' || item.source === 'task')) throw new Error(`Не удалось изменить запись (${e.code})`);
    await runElevated(file, args);
    return true;
  }
}

// Текущее значение StartupApproved в hex (или null, если значения нет).
async function readApproved(item) {
  try {
    const out = await run('reg.exe', ['query', `${item.hive}\\${APPROVED}\\${item.approved}`, '/v', item.name]);
    const m = out.match(/REG_BINARY\s+([0-9A-F]+)/i);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function approvedHex(enabled) {
  if (enabled) return '020000000000000000000000';
  // 03 + 3 нулевых байта + FILETIME момента отключения (little-endian), как делает Windows.
  const ft = BigInt(Date.now()) * 10000n + 116444736000000000n;
  const buf = Buffer.alloc(12);
  buf[0] = 3;
  buf.writeBigUInt64LE(ft, 4);
  return buf.toString('hex').toUpperCase();
}

async function exportReg(key, label) {
  const file = path.join(backupDir(), `${stamp()}-${slug(label)}.reg`);
  try {
    await run('reg.exe', ['export', key, file, '/y']);
    return file;
  } catch {
    return null; // ключа может ещё не быть — это нормально
  }
}

function taskFullName(item) {
  return `${item.taskPath || '\\'}${item.name}`;
}

// Резервная копия перед любым изменением.
async function backup(item) {
  const files = [];
  if (item.source === 'task') {
    const esc = (s) => String(s).replace(/'/g, "''");
    const xml = await run('powershell.exe', ['-NoProfile', '-Command',
      `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); ` +
      `Export-ScheduledTask -TaskName '${esc(item.name)}' -TaskPath '${esc(item.taskPath || '\\')}'`]);
    if (!xml.trim()) throw new Error('Не удалось сохранить резервную копию задачи — изменение отменено');
    const file = path.join(backupDir(), `${stamp()}-task-${slug(item.name)}.xml`);
    fs.writeFileSync(file, xml, 'utf8');
    files.push(file);
  } else {
    const a = await exportReg(`${item.hive}\\${APPROVED}\\${item.approved}`, `approved-${item.approved}-${item.hive}`);
    if (a) files.push(a);
    if (item.source === 'registry') {
      const r = await exportReg(`${item.hive}\\${item.key}`, `run-${item.hive}`);
      if (r) files.push(r);
    }
  }
  return files;
}

async function applyState(item, enabled, prevValue) {
  if (item.source === 'task') {
    return withElevation(item, 'schtasks.exe', ['/Change', '/TN', taskFullName(item), enabled ? '/ENABLE' : '/DISABLE']);
  }
  const key = `${item.hive}\\${APPROVED}\\${item.approved}`;
  if (prevValue === undefined) {
    return withElevation(item, 'reg.exe', ['add', key, '/v', item.name, '/t', 'REG_BINARY', '/d', approvedHex(enabled), '/f']);
  }
  // Откат к точному прежнему значению (или его отсутствию).
  if (prevValue === null) return withElevation(item, 'reg.exe', ['delete', key, '/v', item.name, '/f']);
  return withElevation(item, 'reg.exe', ['add', key, '/v', item.name, '/t', 'REG_BINARY', '/d', prevValue, '/f']);
}

function itemId(it) {
  return [it.source, it.hive || '', it.key || it.taskPath || '', it.name].join('|');
}

const api = {
  async list() {
    const out = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('list.ps1')]);
    const items = out.trim() ? [].concat(JSON.parse(out.trim())) : [];
    return items.map((it) => ({ ...it, id: itemId(it), impact: estimate(it) }));
  },
  async setEnabled(item, enabled) {
    const prev = item.source === 'task' ? item.enabled : await readApproved(item);
    const files = await backup(item);
    const elevated = await applyState(item, enabled);
    const journal = readJournal();
    journal.unshift({
      id: Date.now().toString(36), ts: Date.now(), action: enabled ? 'enable' : 'disable',
      item: { source: item.source, scope: item.scope, hive: item.hive, key: item.key, approved: item.approved,
        name: item.name, taskPath: item.taskPath },
      prev, backups: files, elevated,
    });
    ctx.store.writeJSON(journalFile(), journal.slice(0, 500));
    return true;
  },
  journal() {
    return readJournal();
  },
  // Откат записи журнала: возвращает прежнее состояние (тоже с резервной копией).
  async undo(entryId) {
    const journal = readJournal();
    const entry = journal.find((e) => e.id === entryId);
    if (!entry) throw new Error('Запись журнала не найдена');
    if (entry.undone) throw new Error('Уже отменено');
    const files = await backup(entry.item);
    if (entry.item.source === 'task') await applyState(entry.item, !!entry.prev);
    else await applyState(entry.item, null, entry.prev);
    entry.undone = Date.now();
    entry.undoBackups = files;
    ctx.store.writeJSON(journalFile(), journal);
    return true;
  },
  openBackups() {
    return shell.openPath(backupDir());
  },
  // Отчёт о входе: кто и что запустил после входа в Windows (в т.ч. то, чего нет в списке автозагрузки).
  logonReport() {
    return ctx.store.readJSON(reportFile(), null);
  },
  async collectLogon() {
    const out = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('logon.ps1')]);
    const report = JSON.parse(out.trim());
    report.processes = [].concat(report.processes || []);
    report.folders = [].concat(report.folders || []);
    ctx.store.writeJSON(reportFile(), report);
    return report;
  },
  reveal(item) {
    const target = item.file || estimate(item).exe;
    if (target && fs.existsSync(target)) shell.showItemInFolder(target);
    else throw new Error('Файл не найден: ' + (target || item.command));
    return true;
  },
};

module.exports = {
  id: 'startup',
  api,
  async start(c) {
    ctx = c;
    // DeskPilot запущен вместе с Windows — через 2,5 минуты снимаем отчёт о входе.
    if (require('os').uptime() < 600) setTimeout(() => api.collectLogon().catch(() => {}), 150000).unref();
  },
  async stop() {},
};
