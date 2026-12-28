// Точка входа DeskPilot: окно, трей, настройки и жизненный цикл модулей.
const { app, BrowserWindow, ipcMain, nativeTheme, session, globalShortcut, shell } = require('electron');
const path = require('path');
const store = require('./store');
const settings = require('./settings');
const winhelper = require('./winhelper');
const protocol = require('./protocol');
const tray = require('./tray');
const shellmenu = require('./shellmenu');
const explorerhook = require('./explorerhook');

const MODULES = {
  timeline: require('../modules/timeline/main'),
  clipboard: require('../modules/clipboard/main'),
  voice: require('../modules/voice/main'),
  habits: require('../modules/habits/main'),
  disk: require('../modules/disk/main'),
  startup: require('../modules/startup/main'),
  vpn: require('../modules/vpn/main'),
  localai: require('../modules/localai/main'),
  music: require('../modules/music/main'),
  battery: require('../modules/battery/main'),
  phone: require('../modules/phone/main'), // раньше Jarvis: туннель для нейросетей готов к первому вопросу
  jarvis: require('../modules/jarvis/main'),
  launcher: require('../modules/launcher/main'),
  screentext: require('../modules/screentext/main'),
  network: require('../modules/network/main'),
  moments: require('../modules/moments/main'),
  gamemode: require('../modules/gamemode/main'),
  hwmon: require('../modules/hwmon/main'),
  battles: require('../modules/battles/main'),
  updates: require('../modules/updates/main'),
  backup: require('../modules/backup/main'),
};

const started = new Set();
const starting = new Set();
let mainWindow = null;
let quitting = false;

protocol.registerScheme();

// Дымовой тест работает в отдельной папке данных, чтобы не трогать настоящие.
if (!app.isPackaged && process.env.DP_SMOKE) app.setPath('userData', path.join(process.env.DP_SMOKE, 'userdata'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Второй запуск: из меню Проводника («Отправить на телефон») — только принять файлы, окно не показывать.
  app.on('second-instance', (_e, argv) => {
    const files = shellmenu.parseArgs(argv);
    if (files) queueSend(files);
    else showMain();
  });
  app.whenReady().then(init);
}

app.setAppUserModelId('local.deskpilot.app');

const ctx = {
  app,
  store,
  settings,
  winhelper,
  mainWindow: () => mainWindow,
  // Запущенный модуль по id (или null) — для связей между модулями, например Jarvis → VPN.
  module: (id) => (started.has(id) ? MODULES[id] : null),
  showMain: (route) => showMain(route),
  // Событие в интерфейс: модуль, тип, данные.
  emit(module, type, data) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('evt', { module, type, data });
  },
};

function createWindow() {
  const s = settings.get();
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'DeskPilot',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors || s.theme === 'dark' ? '#14161b' : '#f5f6f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  mainWindow.removeMenu();
  mainWindow.loadURL('app://local/renderer/index.html');
  mainWindow.once('ready-to-show', () => {
    if (!(process.argv.includes('--hidden') && s.startHidden) && !shellmenu.parseArgs(process.argv)) mainWindow.show();
  });
  mainWindow.on('close', (e) => {
    if (!quitting && settings.get().closeToTray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  // Внешние ссылки открываем в браузере, а не внутри приложения.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Навигация внутри окна запрещена: там всегда app://local. Иначе внешняя страница получила бы
  // доступ к window.api (preload) — то есть к методам всех модулей и настройкам.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!String(url).startsWith('app://local/')) e.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (e) => e.preventDefault());
}

function showMain(route) {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (route) ctx.emit('app', 'navigate', route);
}

// Файлы из меню Проводника → страница телефона (обмен по Wi-Fi включается, если был выключен).
const queueSend = shellmenu.batcher(async (files) => {
  const phone = started.has('phone') ? MODULES.phone : null;
  if (!phone) {
    ctx.emit('app', 'error', 'Модуль «Телефон» выключен в настройках');
    return;
  }
  try {
    if (!phone.api.overview().enabled) phone.api.setEnabled(true);
    await phone.api.shareFiles(files);
  } catch (e) {
    console.error('send-to-phone', e);
  }
});

async function applyShellMenu(enabled) {
  if (!app.isPackaged) return; // в разработке пункт указывал бы на electron.exe
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  try {
    await shellmenu.sync(enabled, exe);
  } catch (e) {
    ctx.emit('app', 'error', 'Меню Проводника: ' + e.message);
  }
}

// Shift+C в Проводнике — отдельный процесс-перехватчик (только в собранной версии).
function applyExplorerHotkey(enabled) {
  if (!app.isPackaged && !process.env.DP_EXPLORER_HOOK) return;
  if (enabled) explorerhook.start(queueSend);
  else explorerhook.stop();
}

// Пакет для нового меню Windows 11 (только в собранной версии: нужен рядом DeskPilotShell.dll).
const modernPaths = () => ({
  msix: path.join(process.resourcesPath, 'shellext', 'DeskPilot-ContextMenu.msix'),
  cer: path.join(process.resourcesPath, 'shellext', 'DeskPilot-Signing.cer'),
  dir: path.dirname(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath),
});

async function modernMenu(action) {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return { available: false };
  const p = modernPaths();
  let st = await shellmenu.modernStatus(p.cer, p.dir);
  if (action === 'install' || (action === 'auto' && st.trusted && settings.get().shellMenu !== false)) {
    if (!st.trusted) throw new Error('Сертификат DeskPilot ещё не добавлен в доверенные');
    // Перерегистрация нужна, если пакета нет, версия другая, объект меню не создаётся или папку установки
    // пересоздали (обновление DeskPilot) — тогда разрешения пакета на папке потеряны.
    const stale = st.dirCreated !== (settings.get().shellMenuStamp || '');
    if (action === 'install' || !st.installed || st.version !== shellmenu.MODERN_VERSION || !st.works || stale) {
      await shellmenu.modernInstall(p.msix, p.dir);
      st = await shellmenu.modernStatus(p.cer, p.dir);
      if (st.works) settings.update({ shellMenuStamp: st.dirCreated });
    }
  }
  if (action === 'remove' && st.installed) {
    await shellmenu.modernRemove();
    st = await shellmenu.modernStatus(p.cer, p.dir);
    settings.update({ shellMenuStamp: '' });
  }
  return { available: true, ...st, cerPath: p.cer };
}

function applyAutostart(enabled) {
  // Для portable-версии нужно указывать исходный .exe, а не временную распаковку.
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!enabled, path: exe, args: ['--hidden'] });
}

function applyTheme(theme) {
  nativeTheme.themeSource = theme === 'system' ? 'system' : theme;
}

// Запуски и остановки модулей идут строго по очереди: два одновременных прохода могли дважды
// остановить модуль или оставить его выключенным в памяти при включённой настройке.
let syncChain = Promise.resolve();
function syncModules() {
  syncChain = syncChain.then(doSyncModules, doSyncModules);
  return syncChain;
}

async function doSyncModules() {
  if (shutdown) return; // программа закрывается — ничего не запускаем
  const enabled = settings.get().modules;
  for (const [id, mod] of Object.entries(MODULES)) {
    try {
      if (enabled[id] && !started.has(id) && !starting.has(id)) {
        // Модуль, который долго запускается (сеть или PowerShell после входа в Windows), не должен
        // задерживать остальные: через 15 с идём дальше, а он допишется в started, когда запустится.
        starting.add(id);
        const run = Promise.resolve().then(() => mod.start(ctx)).then(() => {
          started.add(id);
          tray.refresh();
          // Модуль выключили, пока он запускался, — останавливаем, иначе он остался бы работать.
          if (!settings.get().modules[id]) setImmediate(syncModules);
        }).finally(() => starting.delete(id));
        const slow = await Promise.race([run.then(() => false), new Promise((r) => setTimeout(() => r(true), 15000).unref())]);
        if (slow) {
          console.error(`Модуль ${id}: запуск дольше 15 с, продолжаю без ожидания`);
          run.catch((e) => { console.error(`Модуль ${id}:`, e); ctx.emit('app', 'error', `Модуль «${id}»: ${e.message}`); });
        }
      } else if (!enabled[id] && started.has(id)) {
        await mod.stop();
        started.delete(id);
      }
    } catch (e) {
      // Старт упал на середине (VPN уже поднял прокси, localai — процесс): убираем то, что модуль
      // успел запустить, иначе оно переживёт выключение модуля.
      await Promise.resolve().then(() => mod.stop()).catch(() => {});
      started.delete(id);
      console.error(`Модуль ${id}:`, e);
      ctx.emit('app', 'error', `Модуль «${id}»: ${e.message}`);
    }
  }
  tray.refresh();
}

function registerIpc() {
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:update', (_e, patch) => settings.update(patch));
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: store.dataPath(),
    portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
  }));
  ipcMain.handle('app:openData', () => shell.openPath(store.dataPath()));
  ipcMain.handle('app:modernMenu', (_e, action) => modernMenu(['install', 'remove'].includes(action) ? action : 'status'));
  // Единая точка вызова методов модулей: mod(id, method, ...args).
  ipcMain.handle('mod', async (_e, id, method, ...args) => {
    const mod = MODULES[id];
    if (!mod || !mod.api || typeof mod.api[method] !== 'function') throw new Error(`Нет метода ${id}.${method}`);
    if (!started.has(id) && !mod.api[method].allowWhenStopped) throw new Error('Модуль выключен в настройках');
    return mod.api[method](...args);
  });
}

async function init() {
  store.init(path.join(app.getPath('userData'), 'data'));
  settings.load();
  protocol.setClipImageDir(store.ensureDir('clipboard', 'images'));
  protocol.handle();
  applyTheme(settings.get().theme);

  // Микрофон разрешаем только собственным страницам приложения.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(permission === 'media' && wc.getURL().startsWith('app://local/'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) =>
    permission === 'media' && String(origin).startsWith('app://local'));

  registerIpc();
  createWindow();
  tray.create(ctx, MODULES, started, () => { quitting = true; app.quit(); });
  winhelper.start().catch((e) => console.error('winhelper', e));
  // Обновление пересоздаёт папку установки, а закреп на панели задач может слететь — восстанавливаем.
  // Только установленная копия: при разработке (electron .) закреплять electron.exe не нужно.
  if (app.isPackaged) {
    winhelper.pinTaskbar(process.execPath).catch((e) => console.error('taskbar pin:', e.message));
  }
  await syncModules();
  applyShellMenu(settings.get().shellMenu !== false);
  applyExplorerHotkey(settings.get().explorerHotkey !== false);
  modernMenu('auto').catch((e) => console.error('modern menu', e));
  const firstFiles = shellmenu.parseArgs(process.argv);
  if (firstFiles) queueSend(firstFiles);

  settings.onChange((now, prev) => {
    if (now.theme !== prev.theme) applyTheme(now.theme);
    if (now.shellMenu !== prev.shellMenu) applyShellMenu(now.shellMenu !== false);
    if (now.explorerHotkey !== prev.explorerHotkey) applyExplorerHotkey(now.explorerHotkey !== false);
    if (now.autostart !== prev.autostart) applyAutostart(now.autostart);
    if (JSON.stringify(now.modules) !== JSON.stringify(prev.modules)) {
      syncModules().catch((e) => console.error('syncModules:', e));
    }
    for (const id of started) {
      // onSettings бывает асинхронным (Jarvis перезапускает распознавание): его ошибка не должна
      // становиться необработанным отказом в главном процессе.
      try {
        const r = MODULES[id].onSettings?.(now, prev);
        if (r && typeof r.catch === 'function') r.catch((e) => console.error(`Модуль ${id} (onSettings):`, e));
      } catch (e) {
        console.error(`Модуль ${id} (onSettings):`, e);
      }
    }
    ctx.emit('app', 'settings', now);
  });

  // DP_SMOKE_SCRIPT — свой сценарий прогона вместо общего (только при разработке).
  if (!app.isPackaged && process.env.DP_SMOKE) require(process.env.DP_SMOKE_SCRIPT || '../../tests/smoke')(ctx, process.env.DP_SMOKE);
}

// Выход: Electron не ждёт асинхронных обработчиков, поэтому откладываем завершение сами, пока модули
// не остановятся — иначе в Windows оставался системный прокси VPN на мёртвый порт (нет интернета),
// а Xray, llama-server и whisper-server продолжали работать сиротами.
let shutdown = null;
app.on('before-quit', (e) => {
  quitting = true;
  if (shutdown === 'done') return;
  e.preventDefault();
  if (shutdown) return;
  shutdown = 'running';
  globalShortcut.unregisterAll();
  const stops = [...started].map((id) => Promise.resolve().then(() => MODULES[id].stop()).catch((err) => console.error(`Модуль ${id} (stop):`, err)));
  const limit = new Promise((r) => setTimeout(r, 6000));
  Promise.race([Promise.allSettled(stops), limit]).then(() => {
    winhelper.stop();
    explorerhook.stop();
    shutdown = 'done';
    app.quit();
  });
});
// У события нет аргументов (см. electron.d.ts): смысл обработчика — просто не закрывать приложение
// при закрытии последнего окна, оно живёт в трее.
app.on('window-all-closed', () => {});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  winhelper.stop();
  explorerhook.stop();
});
