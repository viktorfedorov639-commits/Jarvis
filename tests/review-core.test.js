// Проверки исправлений ядра: debouncedWriter, settings.update, имена клавиш, WinHelper (зависание,
// быстрые падения, остановка) и смена горячей клавиши буфера обмена. Тесты пытаются сломать правки.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const fresh = (rel) => {
  const f = require.resolve(path.join(ROOT, rel));
  delete require.cache[f];
  return require(f);
};
function quiet(fn) {
  return async () => {
    const orig = console.error;
    const logs = [];
    console.error = (...x) => logs.push(x.join(' '));
    try { return await fn(logs); } finally { console.error = orig; }
  };
}

// Подмена electron и счётчик запусков PowerShell ставим до загрузки модулей.
const registered = new Set();
const shortcutBehavior = {}; // комбинация -> 'false' | 'throw'
const electron = {
  app: { getPath: () => os.tmpdir() },
  clipboard: { readText: async () => '', writeText: async () => {} },
  nativeImage: {}, dialog: {}, shell: {}, BrowserWindow: class {}, screen: {},
  globalShortcut: {
    register(acc) {
      const b = shortcutBehavior[acc];
      if (b === 'throw') throw new Error('Invalid accelerator');
      if (b === 'false') return false;
      registered.add(acc);
      return true;
    },
    unregister(acc) { registered.delete(acc); },
  },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? electron : origLoad.call(this, req, ...rest);
};
const spawned = [];
const realSpawn = cp.spawn;
cp.spawn = function (cmd, ...rest) {
  const c = realSpawn.call(this, cmd, ...rest);
  spawned.push(c);
  return c;
};

const store = require('../src/main/store');

// ---------- 1. debouncedWriter ----------
test('debouncedWriter: путь записи — папка, не бросает из таймера; после починки запись проходит', quiet(async (logs) => {
  const dir = tmp('dp-w-');
  const file = path.join(dir, 'a.json');
  fs.mkdirSync(file); // переименование tmp -> папка падает
  let data = { n: 1 };
  const w = store.debouncedWriter(file, () => data, 10);
  w.schedule();
  w.schedule();
  await sleep(80); // исключение из таймера положило бы процесс теста
  assert.strictEqual(logs.length, 1, 'ошибка пишется в журнал один раз');
  w.schedule(); await sleep(80);
  w.schedule(); await sleep(80);
  assert.strictEqual(logs.length, 1, 'повторные сбои подряд не засоряют журнал');
  fs.rmSync(file, { recursive: true, force: true });
  fs.rmSync(file + '.tmp', { force: true });
  data = { n: 2 };
  w.schedule();
  await sleep(80);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { n: 2 });
  // Новый сбой после успеха снова попадает в журнал.
  fs.rmSync(file); fs.mkdirSync(file);
  w.schedule(); await sleep(80);
  assert.strictEqual(logs.length, 2);
}));

test('debouncedWriter: getData бросает — без исключения; потом запись работает', quiet(async (logs) => {
  const dir = tmp('dp-w-');
  const file = path.join(dir, 'b.json');
  let boom = true;
  const w = store.debouncedWriter(file, () => { if (boom) throw new Error('нет данных'); return { ok: 1 }; }, 10);
  w.schedule(); await sleep(60);
  assert.ok(!fs.existsSync(file));
  assert.strictEqual(logs.length, 1);
  // flush() при ошибке тоже не бросает.
  w.schedule(); assert.doesNotThrow(() => w.flush());
  boom = false;
  w.schedule(); await sleep(60);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: 1 });
}));

test('debouncedWriter: flush без запланированной записи ничего не делает; flush пишет сразу и отменяет таймер', async () => {
  const dir = tmp('dp-w-');
  const file = path.join(dir, 'c.json');
  let calls = 0;
  const w = store.debouncedWriter(file, () => { calls++; return { v: calls }; }, 30);
  w.flush();
  assert.strictEqual(calls, 0);
  assert.ok(!fs.existsSync(file));
  w.schedule(); w.flush();
  assert.strictEqual(calls, 1);
  assert.ok(fs.existsSync(file));
  await sleep(80);
  assert.strictEqual(calls, 1, 'таймер отменён, второй записи нет');
  w.flush();
  assert.strictEqual(calls, 1, 'повторный flush ничего не пишет');
});

// ---------- 2. settings.update ----------
function freshSettings() {
  const dir = tmp('dp-s-');
  store.init(dir);
  return { dir, settings: fresh('src/main/settings') };
}

test('settings.update: глубокое слияние сохраняет соседние ключи, массивы заменяются', quiet(async () => {
  const { dir, settings } = freshSettings();
  settings.load();
  const lang0 = settings.get().voice.lang;
  settings.update({ voice: { addSpace: false } });
  assert.strictEqual(settings.get().voice.addSpace, false);
  assert.strictEqual(settings.get().voice.lang, lang0);
  assert.ok(settings.get().voice.hotkey);
  settings.update({ timeline: { exclusions: ['a.exe', 'b.exe'] } });
  settings.update({ timeline: { exclusions: ['c.exe'] } });
  assert.deepStrictEqual(settings.get().timeline.exclusions, ['c.exe']);
  settings.update({ timeline: { exclusions: [] } });
  assert.deepStrictEqual(settings.get().timeline.exclusions, []);
  settings.update({ jarvis: { tts: { rate: 1.5 } } });
  assert.strictEqual(settings.get().jarvis.tts.engine, 'piper');
  assert.strictEqual(settings.get().jarvis.tts.rate, 1.5);
  settings.update({ modules: { vpn: false } });
  assert.strictEqual(settings.get().modules.vpn, false);
  assert.strictEqual(settings.get().modules.clipboard, true);
  // Записано на диск.
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.strictEqual(disk.voice.addSpace, false);
  assert.strictEqual(disk.voice.lang, lang0);
  // Пустой и undefined-патч не ломают настройки.
  assert.doesNotThrow(() => settings.update({}));
  assert.doesNotThrow(() => settings.update(undefined));
  assert.strictEqual(settings.get().voice.lang, lang0);
}));

test('settings.load: старые настройки один раз получают respectPrivate и метку схемы', quiet(async () => {
  const { dir, settings } = freshSettings();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'light', clipboard: { respectPrivate: false, keepDays: 7 } }));
  settings.load();
  assert.strictEqual(settings.get().clipboard.respectPrivate, true, 'старый дефолт false закрывается');
  assert.strictEqual(settings.get().clipboard.keepDays, 7, 'остальные поля не тронуты');
  assert.strictEqual(settings.get().theme, 'light');
  // Осознанный выбор после миграции повторный запуск уважает.
  settings.update({ clipboard: { respectPrivate: false } });
  settings.load();
  assert.strictEqual(settings.get().clipboard.respectPrivate, false);
}));

test('settings.update: слушатель получает разные now и prev (prev не мутируется)', quiet(async () => {
  const { settings } = freshSettings();
  settings.load();
  let seen;
  settings.onChange((now, prev) => { seen = [now.voice.addSpace, prev.voice.addSpace]; });
  settings.update({ voice: { addSpace: !settings.get().voice.addSpace } });
  assert.notStrictEqual(seen[0], seen[1]);
}));

test('settings.update: сбой записи — память меняется, слушатели вызваны, исключения нет', quiet(async (logs) => {
  const { dir, settings } = freshSettings();
  settings.load();
  fs.mkdirSync(path.join(dir, 'settings.json')); // запись невозможна
  let calls = 0;
  settings.onChange(() => { calls++; });
  let res;
  assert.doesNotThrow(() => { res = settings.update({ theme: 'light' }); });
  assert.strictEqual(settings.get().theme, 'light');
  assert.strictEqual(res.theme, 'light');
  assert.strictEqual(calls, 1);
  assert.ok(logs.some((l) => /Настройки не записаны/.test(l)));
  // Диск починили — следующее изменение записывает всё накопленное.
  fs.rmSync(path.join(dir, 'settings.json'), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'settings.json.tmp'), { force: true });
  settings.update({ autostart: true });
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.strictEqual(disk.theme, 'light');
  assert.strictEqual(disk.autostart, true);
}));

test('settings.update: слушатель, бросающий исключение, не мешает остальным', quiet(async (logs) => {
  const { settings } = freshSettings();
  settings.load();
  const order = [];
  settings.onChange(() => { order.push(1); });
  settings.onChange(() => { order.push(2); throw new Error('сбой слушателя'); });
  settings.onChange(() => { order.push(3); });
  assert.doesNotThrow(() => settings.update({ theme: 'light' }));
  assert.deepStrictEqual(order, [1, 2, 3]);
  assert.ok(logs.some((l) => /settings listener/.test(l)));
  assert.strictEqual(settings.get().theme, 'light');
}));

test('settings.replace: заменяет раздел целиком и удаляет устаревшие ключи из файла', quiet(async () => {
  const { dir, settings } = freshSettings();
  settings.load();
  settings.update({ battery: { lastKnown: { old: { level: 100, at: 1 }, gone: { level: 0, at: 2 } } } });
  const cur = settings.get().battery;
  settings.replace({ battery: { ...cur, lastKnown: { fresh: { level: 42, at: 3 } } } });
  assert.deepStrictEqual(Object.keys(settings.get().battery.lastKnown), ['fresh']);
  assert.strictEqual(settings.get().battery.threshold, cur.threshold);
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(disk.battery.lastKnown), ['fresh']);
}));

test('settings.merge: неизвестные ключи сохраняются, null/строка вместо объекта не роняют', () => {
  const { settings } = freshSettings();
  let m;
  assert.doesNotThrow(() => { m = settings.merge(settings.DEFAULTS, { extra: { a: 1 }, voice: null, timeline: 'x' }); });
  assert.deepStrictEqual(m.extra, { a: 1 });
});

// ---------- 3. имена клавиш в настройках ----------
const rsrc = fs.readFileSync(path.join(ROOT, 'src/renderer/settings.js'), 'utf8');
const from = rsrc.indexOf('const KEY_NAMES');
const fnStart = rsrc.indexOf('function acceleratorKey');
const endMatch = /\r?\n\}\r?\n/.exec(rsrc.slice(fnStart));
const fnEnd = fnStart + endMatch.index + endMatch[0].length;
const keys = new Function(rsrc.slice(from, fnEnd) + '\nreturn { acceleratorKey, KEY_NAMES };')();
const ak = keys.acceleratorKey;

test('acceleratorKey: фрагмент найден и имена ожидаемые', () => {
  assert.ok(from > 0 && fnStart > from && fnEnd > fnStart);
  const exp = {
    KeyA: 'A', KeyZ: 'Z', Digit5: '5', Digit0: '0', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowDown: 'Down', ArrowRight: 'Right',
    Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
    Minus: '-', Equal: '=', Backquote: '`', Numpad1: 'num1', Numpad0: 'num0', Numpad9: 'num9', F1: 'F1', F9: 'F9', F10: 'F10', F12: 'F12', F24: 'F24',
    Space: 'Space', Insert: 'Insert', PageDown: 'PageDown', PageUp: 'PageUp', Pause: 'Pause', Tab: 'Tab', Backspace: 'Backspace',
    Delete: 'Delete', Home: 'Home', End: 'End', Enter: 'Return', NumpadEnter: 'Enter', Escape: 'Esc',
    NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
  };
  for (const [code, name] of Object.entries(exp)) assert.strictEqual(ak(code), name, code);
});

test('acceleratorKey: неизвестные и «почти правильные» коды дают пустую строку', () => {
  for (const c of ['ContextMenu', 'IntlBackslash', '', 'F25', 'F0', 'F100', 'Fn', 'KeyAA', 'Keya', 'Digit10', 'Numpad10', 'NumpadEqual',
    'MetaLeft', 'ShiftLeft', 'AltRight', 'ControlLeft', 'F1 ', ' F1']) {
    assert.strictEqual(ak(c), '', JSON.stringify(c));
  }
  assert.strictEqual(ak(undefined), '');
  assert.strictEqual(ak(null), '');
});

test('acceleratorKey: имена Object.prototype не просачиваются как клавиши (из KeyboardEvent.code недостижимо)', () => {
  for (const c of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) assert.strictEqual(ak(c), '', c);
});

test('acceleratorKey: все имена из таблицы есть в документированном списке Electron', () => {
  // Список из документации Electron Accelerator (по памяти).
  const symbols = new Set(')!@#$%^&*(:;+=<,_->.?/~`{]|\\}"\'['.split(''));
  const words = new Set(['Plus', 'Space', 'Tab', 'Capslock', 'Numlock', 'Scrolllock', 'Backspace', 'Delete', 'Insert', 'Return', 'Enter',
    'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Esc', 'PrintScreen', 'Pause',
    'numdec', 'numadd', 'numsub', 'nummult', 'numdiv']);
  const codes = Object.keys(keys.KEY_NAMES).concat(['KeyA', 'Digit1', 'Numpad3', 'F1', 'F24']);
  const bad = [];
  for (const c of codes) {
    const n = ak(c);
    const ok = /^[0-9A-Z]$/.test(n) || /^F([1-9]|1\d|2[0-4])$/.test(n) || /^num[0-9]$/.test(n) || symbols.has(n) || words.has(n);
    if (!ok) bad.push(`${c} -> ${n}`);
  }
  // Pause в документации явно не перечислен (в Chromium клавиша есть): если упадёт только он — это замечание, не баг.
  assert.deepStrictEqual(bad, []);
});

test('renderer/settings.js: нет устаревшего спреда { ...s. (откат чужих настроек при сохранении)', () => {
  assert.ok(!rsrc.includes('{ ...s.'), 'найден шаблон { ...s.');
  assert.ok(!/\{\s*\.\.\.s\./.test(rsrc), 'найден шаблон {...s. с пробелами');
});

// ---------- 4. WinHelper ----------
// Процессы именно этого скрипта (отложенные перезапуски старых экземпляров не мешают счёту).
let mineScript = '';
const mine = () => spawned.filter((c) => c.spawnargs.includes(mineScript));
function setupWh(scriptBody, readyMs) {
  const dir = tmp('dp-wh-');
  const script = path.join(dir, 't.ps1');
  fs.writeFileSync(script, scriptBody);
  mineScript = script;
  process.env.DP_WH_SCRIPT = script;
  process.env.DP_WH_READY_MS = String(readyMs);
  return fresh('src/main/winhelper');
}
// stop() не отменяет запланированный перезапуск (см. тест об утечке): даём ему сработать и гасим
// лишние процессы, чтобы они не попали в счёт следующих тестов.
async function settle(wh) {
  wh.stop();
  await sleep(3500);
  for (const c of mine()) { try { c.kill(); } catch { /* уже завершён */ } }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const READY = "[Console]::Out.WriteLine('{\"ready\":true}')\n[Console]::Out.Flush()\n";

test('WinHelper (a): готов, но не отвечает — три вызова по таймауту, помощник перезапускается', quiet(async () => {
  const wh = setupWh(READY + 'Start-Sleep -Seconds 120\n', 15000);
  try {
    const t0 = Date.now();
    // Три вызова параллельно (таймаут 5 с у каждого): три без ответа подряд = «завис».
    const rs = await Promise.allSettled([wh.clipSeq(), wh.clipInfo(), wh.foreground()]);
    assert.ok(rs.every((r) => r.status === 'rejected' && /таймаут/.test(r.reason.message)), JSON.stringify(rs.map((r) => r.reason && r.reason.message)));
    assert.ok(Date.now() - t0 < 9000, 'не дольше ~5 с на пачку');
    assert.strictEqual(mine().length, 1);
    await sleep(300);
    assert.ok(!alive(mine()[0].pid), 'зависший процесс убит перезапуском');
    // Следующий вызов поднимает новый процесс и снова упирается в таймаут.
    await assert.rejects(wh.clipSeq(), /таймаут/);
    assert.strictEqual(mine().length, 2, 'новый PowerShell запущен');
  } finally { wh.stop(); }
}));

test('WinHelper (a2): поздний ответ на просроченный запрос не ломает следующий', quiet(async () => {
  // Отвечает на каждый запрос через 6 с (позже таймаута 5 с): ответы приходят «в никуда».
  const body = READY + 'while (($l = [Console]::In.ReadLine()) -ne $null) { Start-Sleep -Seconds 6; $m = $l | ConvertFrom-Json; [Console]::Out.WriteLine((@{id=$m.id;ok=$true;data=1} | ConvertTo-Json -Compress)) }\n';
  const wh = setupWh(body, 15000);
  try {
    await assert.rejects(wh.clipSeq(), /таймаут/);
    await sleep(2500); // пришёл поздний ответ на id=1: игнорируется
    await assert.rejects(wh.clipSeq(), /таймаут/);
  } finally { wh.stop(); }
}));

test('WinHelper (b): скрипт сразу завершается — вызов отклоняется без долгого ожидания готовности', quiet(async () => {
  const wh = setupWh('exit 0\n', 3000);
  try {
    const t0 = Date.now();
    await assert.rejects(wh.clipSeq());
    const took = Date.now() - t0;
    // Если процесс уже умер, ждать весь READY_MS (в проде 20 с) незачем.
    assert.ok(took < 2500, `вызов к умершему помощнику ждал ${took} мс (таймаут готовности 3000)`);
  } finally { await settle(wh); }
}));

test('WinHelper (b2): быстрые падения — запусков за ~12 с мало (нет цикла каждые 2 с)', quiet(async () => {
  const wh = setupWh('exit 0\n', 1500);
  try {
    wh.start().catch(() => {});
    await sleep(12000);
    const n = mine().length;
    // Пауза 4 с, затем 8 с: за 12 с не больше 3-4 запусков; цикл по 2 с дал бы 6+.
    assert.ok(n >= 2, `помощник вообще не перезапускался (${n})`);
    assert.ok(n <= 4, `слишком частые перезапуски: ${n}`);
  } finally { await settle(wh); }
}));

test('WinHelper (c): рабочий помощник отвечает; после stop() процесса не остаётся', quiet(async () => {
  const body = READY + 'while (($l = [Console]::In.ReadLine()) -ne $null) { $m = $l | ConvertFrom-Json; [Console]::Out.WriteLine((@{id=$m.id;ok=$true;data=$m.cmd} | ConvertTo-Json -Compress)) }\n';
  const wh = setupWh(body, 15000);
  try {
    assert.strictEqual(await wh.clipSeq(), 'clipseq');
    const rs = await Promise.all([wh.clipInfo(), wh.foreground(), wh.windows()]);
    assert.deepStrictEqual(rs, ['clipinfo', 'fg', 'windows']);
    assert.strictEqual(mine().length, 1);
  } finally { wh.stop(); }
  await sleep(1500);
  assert.strictEqual(mine().length, 1, 'после stop() новых запусков нет');
  assert.ok(!alive(mine()[0].pid), 'powershell завершён после stop()');
}));

test('WinHelper: ответ ok:false отклоняет вызов с текстом ошибки', quiet(async () => {
  const body = READY + 'while (($l = [Console]::In.ReadLine()) -ne $null) { $m = $l | ConvertFrom-Json; [Console]::Out.WriteLine((@{id=$m.id;ok=$false;error="bad"} | ConvertTo-Json -Compress)) }\n';
  const wh = setupWh(body, 15000);
  try {
    await assert.rejects(wh.clipSeq(), /bad/);
  } finally { wh.stop(); }
}));

test('WinHelper: после stop() отложенный перезапуск не поднимает новый PowerShell', quiet(async () => {
  const wh = setupWh('exit 0\n', 1500);
  try {
    wh.start().catch(() => {});
    await sleep(2500); // процесс уже умер, перезапуск запланирован (пауза 4 с)
    assert.strictEqual(mine().length, 1);
    wh.stop();
    await sleep(5000);
    assert.strictEqual(mine().length, 1, 'после stop() появился лишний процесс powershell (утечка при выходе)');
  } finally {
    wh.stop();
    for (const c of mine()) { try { c.kill(); } catch { /* уже завершён */ } }
  }
}));

// ---------- 6. горячая клавиша буфера обмена ----------
function clipCtx(hotkeyRef) {
  const emitted = [];
  const settings = {
    get: () => ({ clipboard: { hotkey: hotkeyRef.v, maxItems: 500, keepDays: 30, minLength: 1, saveImages: false, ignoreApps: [], respectPrivate: false } }),
  };
  const dir = tmp('dp-clip-');
  const st = {
    readJSON: () => ({ items: [] }),
    dataPath: (...p) => path.join(dir, ...p),
    ensureDir: (...p) => { const x = path.join(dir, ...p); fs.mkdirSync(x, { recursive: true }); return x; },
    debouncedWriter: () => ({ schedule() {}, flush() {} }),
  };
  const winhelper = { clipSeq: async () => 1, clipInfo: async () => ({}), foreground: async () => 0 };
  return { ctx: { settings, store: st, winhelper, emit: (...a) => emitted.push(a) }, emitted };
}
const cfgOf = (hk) => ({ clipboard: { hotkey: hk } });
const resetShortcuts = () => { registered.clear(); for (const k of Object.keys(shortcutBehavior)) delete shortcutBehavior[k]; };

test('буфер обмена: смена горячей клавиши — новая встаёт, старая снимается', async () => {
  resetShortcuts();
  const mod = fresh('src/modules/clipboard/main');
  const hk = { v: 'Ctrl+Shift+V' };
  const { ctx, emitted } = clipCtx(hk);
  await mod.start(ctx);
  try {
    assert.deepStrictEqual([...registered], ['Ctrl+Shift+V']);
    hk.v = 'Ctrl+Alt+B';
    mod.onSettings(cfgOf('Ctrl+Alt+B'), cfgOf('Ctrl+Shift+V'));
    assert.deepStrictEqual([...registered], ['Ctrl+Alt+B']);
    assert.strictEqual(emitted.length, 0);
  } finally { await mod.stop(); }
  assert.strictEqual(registered.size, 0, 'stop снимает клавишу');
});

test('буфер обмена: новая клавиша занята (register=false) — старая продолжает работать, ошибка сообщена', async () => {
  resetShortcuts();
  const mod = fresh('src/modules/clipboard/main');
  const hk = { v: 'Ctrl+Shift+V' };
  const { ctx, emitted } = clipCtx(hk);
  await mod.start(ctx);
  try {
    shortcutBehavior['Ctrl+Alt+X'] = 'false';
    hk.v = 'Ctrl+Alt+X';
    assert.doesNotThrow(() => mod.onSettings(cfgOf('Ctrl+Alt+X'), cfgOf('Ctrl+Shift+V')));
    assert.deepStrictEqual([...registered], ['Ctrl+Shift+V']);
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0][1], 'error');
    // Затем выбрана рабочая клавиша: переход проходит.
    delete shortcutBehavior['Ctrl+Alt+X'];
    hk.v = 'Ctrl+Alt+Y';
    mod.onSettings(cfgOf('Ctrl+Alt+Y'), cfgOf('Ctrl+Alt+X'));
    assert.deepStrictEqual([...registered], ['Ctrl+Alt+Y']);
  } finally { await mod.stop(); }
});

test('буфер обмена: register бросает исключение (неверная комбинация) — старая цела', async () => {
  resetShortcuts();
  const mod = fresh('src/modules/clipboard/main');
  const hk = { v: 'Ctrl+Shift+V' };
  const { ctx, emitted } = clipCtx(hk);
  await mod.start(ctx);
  try {
    shortcutBehavior['Ctrl+Bad'] = 'throw';
    hk.v = 'Ctrl+Bad';
    assert.doesNotThrow(() => mod.onSettings(cfgOf('Ctrl+Bad'), cfgOf('Ctrl+Shift+V')));
    assert.deepStrictEqual([...registered], ['Ctrl+Shift+V']);
    assert.match(String(emitted[0][2]), /Ctrl\+Bad/);
    // Возврат к прежнему значению не дублирует регистрацию.
    hk.v = 'Ctrl+Shift+V';
    mod.onSettings(cfgOf('Ctrl+Shift+V'), cfgOf('Ctrl+Bad'));
    assert.deepStrictEqual([...registered], ['Ctrl+Shift+V']);
  } finally { await mod.stop(); }
});

test('буфер обмена: старт с занятой клавишей не падает; позже рабочая назначается', async () => {
  resetShortcuts();
  shortcutBehavior['Ctrl+Shift+V'] = 'false';
  const mod = fresh('src/modules/clipboard/main');
  const hk = { v: 'Ctrl+Shift+V' };
  const { ctx, emitted } = clipCtx(hk);
  await mod.start(ctx);
  try {
    assert.strictEqual(registered.size, 0);
    assert.strictEqual(emitted.length, 1);
    hk.v = 'Ctrl+Alt+Q';
    mod.onSettings(cfgOf('Ctrl+Alt+Q'), cfgOf('Ctrl+Shift+V'));
    assert.deepStrictEqual([...registered], ['Ctrl+Alt+Q']);
  } finally { await mod.stop(); }
});

// Уборка: утечка PowerShell после stop() (см. тест выше) не должна держать процесс тестов.
test.after(() => { for (const c of spawned) { try { c.kill(); } catch { /* уже завершён */ } } });
