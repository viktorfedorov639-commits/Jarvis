// Локальное автообновление установленной копии (закреплённой на панели задач):
// сборка (npm run build) кладёт свежий dist\win-unpacked\resources\app.asar в %LOCALAPPDATA%\DeskPilot\updates\app.asar
// (скрипт scripts/stage-local-update.js, хук postbuild). При старте упакованное приложение сравнивает хэш своего
// resources/app.asar со стадированным: если там новее и содержимое отличается — бэкап своего asar, подмена, перезапуск.
// «Проверить обновление» (app:checkUpdate) делает ту же подмену по требованию из настроек.
// Срабатывает ТОЛЬКО в собранной версии (app.isPackaged), в dev никогда. Отключить: DP_NO_AUTOUPDATE=1.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function hashFile(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return ''; }
}

function log(base, msg) {
  try { fs.appendFileSync(path.join(base, 'last-update.log'), new Date().toISOString() + ' ' + msg + '\n'); } catch { /* лог не критичен */ }
}

// Разовая проверка/применение (при старте и для кнопки «Проверить обновление»).
// status: 'uptodate' | 'swapped' | 'nostaging' | 'skipdev' | 'error'. message — человекочитаемое.
function applyNow(app) {
  try {
    if (!app || !app.isPackaged || process.env.DP_NO_AUTOUPDATE) return { status: 'skipdev', message: 'Автообновление работает только в установленной версии (запусти DeskPilot с панели задач, не npm start)' };
    const base = (process.env.LOCALAPPDATA || '') && path.join(process.env.LOCALAPPDATA, 'DeskPilot', 'updates');
    if (!base) return { status: 'error', message: 'Нет %LOCALAPPDATA%' };
    const staging = path.join(base, 'app.asar');
    const own = path.join(process.resourcesPath, 'app.asar');
    if (!fs.existsSync(staging)) return { status: 'nostaging', message: 'Свежей сборки нет — собери проект (npm run build), и она подхватится при следующем запуске' };
    if (!fs.existsSync(own)) return { status: 'error', message: 'Не найден собственный app.asar' };
    if (hashFile(staging) === hashFile(own)) return { status: 'uptodate', message: 'Уже установлена свежая версия — перезапуск не нужен' };
    const bak = own + '.bak';
    try { if (fs.existsSync(bak)) fs.rmSync(bak, { force: true }); fs.copyFileSync(own, bak); } catch (e) { log(base, 'backup failed: ' + e.message); }
    try { fs.copyFileSync(staging, own); } catch (e) { log(base, 'swap failed (in-use?): ' + e.message); return { status: 'error', message: 'Не удалось подменить сборку (файл занят). Выйди из DeskPilot полностью и запусти заново' }; }
    log(base, 'swapped to newer build' + (app.isPackaged ? ' (startup)' : ''));
    return { status: 'swapped', message: 'Обновление установлено — перезапускаю…' };
  } catch (e) {
    return { status: 'error', message: 'Ошибка автообновления: ' + e.message };
  }
}

// Старт: новее в стадии → подмена и перезапуск (тот же билд не перезапускает).
function start(app) {
  const r = applyNow(app);
  if (r.status === 'swapped') {
    try { app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--updated') }); app.exit(0); } catch (e) { try { console.error('auto-update relaunch:', e.message); } catch { /* nothing */ } }
  }
  try { console.log('[auto-update]', r.status, r.message); } catch { /* nothing */ }
}

module.exports = { start, applyNow };