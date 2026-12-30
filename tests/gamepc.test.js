// Игровой ПК: разбор FPS от PresentMon, просадки и причины, заряд беспроводных устройств.
const test = require('node:test');
const assert = require('node:assert');

const fps = require('../src/modules/hwmon/fps');
const sessions = require('../src/modules/hwmon/sessions');
const battery = require('../src/modules/battery/logic');
const gamewatch = require('../src/main/gamewatch');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// Опрос nvidia-smi с подменой child_process: сначала расширенный набор полей,
// при ошибке — один раз короткий; без nvidia-smi — null и флаг отказа.
test('железо: расширенный запрос GPU и fallback на короткий', async () => {
  const origLoad = Module._load;
  let mode = 'ok';
  const calls = [];
  Module._load = function (req, ...rest) {
    if (req === 'child_process') {
      return {
        execFile: (file, args, opts, cb) => {
          calls.push(args[0]);
          const extended = args[0].includes('temperature.memory');
          if (mode === 'fail-extended' && extended) return cb(new Error('unknown field'));
          if (mode === 'fail-all') return cb(new Error('no nvidia-smi'));
          const row = extended
            ? 'NVIDIA,50,60,1000,8000,120,2500,40,7000,20,50'
            : 'NVIDIA,50,60,1000,8000,120,2500,40';
          cb(null, row);
        },
      };
    }
    return origLoad.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/modules/hwmon/collector')];
    const collector = require('../src/modules/hwmon/collector');
    mode = 'ok';
    collector.reset();
    const g = await collector.gpu();
    assert.strictEqual(calls.length, 1, 'должен быть один запрос');
    assert.ok(calls[0].includes('temperature.memory'), 'первым идёт расширенный набор');
    assert.deepStrictEqual([g.memClock, g.memUtil, g.memTemp], [7000, 20, 50]);

    mode = 'fail-extended';
    collector.reset();
    calls.length = 0;
    const g2 = await collector.gpu();
    assert.strictEqual(calls.length, 2, 'после ошибки — один короткий запрос');
    assert.ok(!calls[1].includes('temperature.memory'));
    assert.strictEqual(g2.memClock, undefined, 'у короткого набора расширенных полей нет');

    mode = 'fail-all';
    collector.reset();
    calls.length = 0;
    const g3 = await collector.gpu();
    assert.strictEqual(g3, null);
    assert.strictEqual(calls.length, 2, 'два набора перепробованы, дальше молчим');
    await collector.gpu();
    assert.strictEqual(calls.length, 2, 'nvidia-smi больше не вызывается');
  } finally {
    Module._load = origLoad;
    delete require.cache[require.resolve('../src/modules/hwmon/collector')];
  }
});


test('PresentMon: заголовок, строка CSV, кавычки и мусор', () => {
  const head = fps.headerIndex('Application,ProcessID,MsBetweenPresents,TimeInSeconds');
  assert.deepStrictEqual([head.app, head.pid, head.ms, head.time], [0, 1, 2, 3]);
  assert.deepStrictEqual(fps.parseRow('Game.exe,4242,16.7,1.5', head), { app: 'Game.exe', pid: 4242, ms: 16.7, t: 1.5 });
  // Название процесса с запятой внутри кавычек не сдвигает колонки.
  assert.deepStrictEqual(fps.parseRow('"Game, Remastered.exe",7,8.5,2', head), { app: 'Game, Remastered.exe', pid: 7, ms: 8.5, t: 2 });
  assert.strictEqual(fps.parseRow('Game.exe,7,0,2', head), null);
  assert.strictEqual(fps.parseRow('Game.exe,7,999999,2', head), null);
  const legacy = fps.headerIndex('ProcessName,ProcessID,MsBetweenDisplayChange,CPUSTartTime');
  assert.deepStrictEqual([legacy.app, legacy.pid, legacy.ms, legacy.time], [0, 1, 2, 3]);
});

test('FPS-счётчик: среднее, 1% low, минимум и ряд по 5 секунд', () => {
  const m = new fps.FpsMeter();
  assert.strictEqual(m.snapshot(), null);
  let t = 1000000;
  for (let i = 0; i < 100; i++) m.add(10, (t += 10)); // 100 FPS
  for (let i = 0; i < 10; i++) m.add(40, (t += 10)); // редкие тяжёлые кадры
  const s = m.snapshot();
  assert.strictEqual(s.frames, 110);
  assert.ok(s.avg > 60 && s.avg < 80, `avg=${s.avg}`);
  assert.ok(s.low1 != null && s.low1 < s.avg, '1% low должен быть ниже среднего');
  assert.strictEqual(s.min, 25);
  // 55 кадров по 10 мс с метками по 100 мс дают минимум две пятисекундные точки.
  const m2 = new fps.FpsMeter();
  for (let i = 0; i < 120; i++) m2.add(10, 2000000 + i * 100);
  assert.ok(m2.snapshot().series.length >= 2);
  assert.ok(m2.snapshot().series.every((p) => p.fps === 100));
});

test('сессии: просадка ниже 70% медианы, причина и отчёт', () => {
  const base = Date.now() - 60000;
  const series = [];
  // 30 секунд нормальных 60 FPS, затем 12 секунд по 20 FPS, затем снова норма.
  for (let i = 0; i < 6; i++) series.push({ t: base + i * 5000, fps: 60 });
  for (let i = 0; i < 3; i++) series.push({ t: base + 30000 + i * 5000, fps: 20 });
  for (let i = 0; i < 4; i++) series.push({ t: base + 45000 + i * 5000, fps: 60 });
  const samples = [];
  for (let i = 0; i < 120; i++) {
    const inDip = i >= 60 && i < 86;
    samples.push({
      t: base + i * 500, cpu: inDip ? 95 : 40, cpuMax: inDip ? 100 : 60,
      ramUsed: 8 * 1024 ** 3, ramTotal: 16 * 1024 ** 3, ramAvail: 8 * 1024 ** 3,
      gpu: { util: inDip ? 40 : 90, temp: 70, clock: 2500 },
      diskBusy: inDip ? 30 : 5, pagesIn: 10, cpuTemp: 70,
    });
  }
  const dips = sessions.findDips(series, samples);
  assert.strictEqual(dips.length, 1);
  assert.strictEqual(dips[0].fromFps, 60);
  assert.strictEqual(dips[0].toFps, 20);
  assert.ok(dips[0].seconds >= 9);
  assert.strictEqual(dips[0].cause, 'cpu');
  const r = sessions.analyze({ start: base, end: base + 60000, game: { name: 'Тест' }, samples, fps: { avg: 45, low1: 22, min: 18, frames: 999, series } });
  assert.strictEqual(r.summary.dips, 1);
  assert.strictEqual(r.summary.fpsAvg, 45);
  assert.ok(r.tips.length >= 1);
  const text = sessions.reportText({ game: { name: 'Тест' }, report: r });
  assert.match(text, /Игра: Тест/);
  assert.match(text, /Просадок: 1/);
  assert.match(text, /Совет:/);
});

test('сессии: память и температура видеокарты важнее загрузки процессора', () => {
  const s = (over) => ({ t: 1, cpu: 50, cpuMax: 60, ramUsed: 15 * 1024 ** 3, ramTotal: 16 * 1024 ** 3, ramAvail: 700 * 1024 ** 2, gpu: { util: 40, temp: 70, clock: 2400 }, diskBusy: 10, pagesIn: 0, ...over });
  assert.strictEqual(sessions.causeOf([s()]).cause, 'ram');
  assert.strictEqual(sessions.causeOf([s({ ramUsed: 8 * 1024 ** 3, ramAvail: 8 * 1024 ** 3, gpu: { util: 40, temp: 86, clock: 1800 } })]).cause, 'gpu-heat');
  assert.strictEqual(sessions.causeOf([s({ ramUsed: 8 * 1024 ** 3, ramAvail: 8 * 1024 ** 3, diskBusy: 99 })]).cause, 'disk');
  assert.strictEqual(sessions.causeOf([s({ ramUsed: 8 * 1024 ** 3, ramAvail: 8 * 1024 ** 3, gpu: { util: 40, temp: 70, clock: 2400 }, cpu: 95 })]).cause, 'cpu');
  assert.strictEqual(sessions.causeOf([s({ ramUsed: 8 * 1024 ** 3, ramAvail: 8 * 1024 ** 3, gpu: { util: 40, temp: 70, clock: 2400 }, cpu: 40, cpuMax: 100 })]).cause, 'cpu');
  assert.strictEqual(sessions.causeOf([s({ ramUsed: 8 * 1024 ** 3, ramAvail: 8 * 1024 ** 3, gpu: { util: 30, temp: 70, clock: 2400 }, cpu: 40 })]).cause, 'gpu');
  assert.strictEqual(sessions.causeOf([]).cause, 'unknown');
});

test('заряд: спящее устройство, зарядка и последнее известное значение', () => {  const now = 1000000;
  const list = battery.merge([
    { key: 'bt:1', name: 'Наушники', kind: 'headphones', level: 80, charging: true, connected: true, source: 'Logitech HID++' },
    { key: 'bt:2', name: 'Геймпад', kind: 'gamepad', level: 55, connected: true, source: 'Sony HID' },
  ], [], now, {
    'bt:3': { name: 'Мышь', kind: 'mouse', level: 30, source: 'bluetooth', at: now - 3600000 },
    'bt:4': { name: 'Старая', kind: 'mouse', level: 10, source: 'bluetooth', at: now - 40 * 86400000 },
  });
  assert.deepStrictEqual(list.map((d) => d.key), ['bt:1', 'bt:2', 'bt:3']);
  const mouse = list.find((d) => d.key === 'bt:3');
  assert.deepStrictEqual([mouse.asleep, mouse.connected, mouse.level], [true, false, 30]);
  assert.deepStrictEqual([mouse.lastLevel, mouse.lastSeen, mouse.stale], [30, now - 3600000, true]);
  assert.strictEqual(list[0].charging, true);
  // Устройство пропало (спит) — не напоминать, даже если заряд низкий.
  assert.strictEqual(battery.checkAlert({ notify: true, warned: false, asleep: true }, 10, 20).alert, false);
  assert.strictEqual(battery.checkAlert({ notify: true, warned: false, charging: true }, 10, 20).alert, false);
  // При зарядке и полном заряде флаг напоминания сбрасывается.
  assert.deepStrictEqual(battery.checkAlert({ notify: true, warned: true, full: true }, 100, 20), { alert: false, warned: false });
  // Запоминаем только свежие реальные значения, без ручных и спящих.
  const known = battery.remember([...list, { key: 'm:1', name: 'Ручная', level: 50, source: 'manual' }], now);
  assert.deepStrictEqual(Object.keys(known).sort(), ['bt:1', 'bt:2']);
  assert.strictEqual(known['bt:1'].at, now);
});

test('заряд: спящий HID не показывает старый процент как живой, старые ключи X11 отброшены', () => {
  const battery = require('../src/modules/battery/logic');
  const now = 10 * 3600000;
  const key = 'hid:1D57:FA60:d:EA48B697';
  const list = battery.merge(
    [{ key, name: 'Attack Shark X11 (EA48)', kind: 'mouse', level: null, asleep: true, source: 'Attack Shark HID', connected: true }],
    [], now, {
      [key]: { name: 'Attack Shark X11 (EA48)', kind: 'mouse', level: 100, source: 'Attack Shark HID', at: now - 7200000 },
      'hid:1D57:FA60': { name: 'Attack Shark X11', kind: 'mouse', level: 100, source: 'Attack Shark HID', at: now - 60000 },
      'hid:1D57:FA55': { name: 'Attack Shark X11', kind: 'mouse', level: 0, source: 'Attack Shark HID', at: now - 60000 },
      'hid:1D57:FA60:50C5352F': { name: 'Attack Shark X11 (50C5352F)', kind: 'mouse', level: 100, source: 'Attack Shark HID', at: now - 60000 },
    });
  assert.deepStrictEqual(list.map((d) => d.key), [key]);
  assert.deepStrictEqual([list[0].level, list[0].lastLevel, list[0].asleep, list[0].connected], [null, 100, true, true]);
  // Выдернутый приёмник: показываем «не в сети» без живого процента, но только 15 минут.
  const recent = battery.merge([], [], now, { [key]: { name: 'X', kind: 'mouse', level: 100, source: 'Attack Shark HID', at: now - 60000 } });
  assert.deepStrictEqual([recent[0].level, recent[0].lastLevel, recent[0].connected], [null, 100, false]);
  const gone = battery.merge([], [], now, { [key]: { name: 'X', kind: 'mouse', level: 100, source: 'Attack Shark HID', at: now - battery.ABSENT_KEEP_MS - 1 } });
  assert.strictEqual(gone.length, 0);
  // Свежая телеметрия — живой процент.
  const live = battery.merge([{ key, name: 'X', kind: 'mouse', level: 37, source: 'Attack Shark HID', asleep: false }], [], now, {});
  assert.strictEqual(live[0].level, 37);
});

test('сессии: хранение на диске — обрезка по keepSessions и без массива ядер', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-sess-'));
  const file = path.join(dir, 'sessions.json');
  const ctx = {
    settings: { get: () => ({ hwmon: { keepSessions: 7 } }) },
    store: {
      dataPath: () => file,
      ensureDir: () => dir,
      readJSON: (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } },
      writeJSON: (f, v) => fs.writeFileSync(f, JSON.stringify(v)),
    },
  };
  try {
    sessions.init(ctx);
    for (let i = 0; i < 9; i++) {
      const cur = sessions.begin({ exe: 'game.exe', name: `Игра ${i}`, pid: 1 });
      sessions.addSample({ t: cur.start, cpu: 50, cpuMax: 90, cores: new Array(16).fill(1), ramUsed: 1, ramTotal: 2, ramAvail: 1, gpu: null, diskBusy: 1, pagesIn: 0, cpuTemp: 50 });
      sessions.setFps({ avg: 60, low1: 30, min: 20, frames: 100, series: [] });
      assert.ok(sessions.finish(cur.start + 20000), `сессия ${i}`);
    }
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(saved.sessions.length, 7, 'храним ровно keepSessions');
    assert.ok(!('cores' in saved.sessions[0].samples[0]), 'массив ядер не попадает на диск');
    assert.strictEqual(saved.sessions[0].report.summary.fpsAvg, 60);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gamewatch: свои игры, Steam-манифесты и отсев лаунчеров', () => {
  const { normalizeExe, vdfPaths, acfValue, findExes } = gamewatch._test;
  assert.strictEqual(normalizeExe('C:\\Games\\My Game\\GAME.EXE'), 'GAME.EXE');
  assert.strictEqual(normalizeExe('C:\\Games\\readme.txt'), '');
  assert.deepStrictEqual(vdfPaths('"path" "D:\\\\SteamLibrary"\n"path" "E:\\\\Games"'), ['D:\\SteamLibrary', 'E:\\Games']);
  assert.strictEqual(acfValue('"AppState"\n{\n "name" "My Game"\n "installdir" "MyGame"\n}', 'name'), 'My Game');

  // Своя игра: путь в настройках сводится к имени exe и находится в tasklist.
  gamewatch.setCustom([{ exe: 'C:\\Games\\My Game\\mygame.exe', name: 'Своя игра' }]);
  assert.deepStrictEqual(gamewatch.findGame([['explorer.exe', '1'], ['MYGAME.EXE', '77']]), { exe: 'MYGAME.EXE', name: 'Своя игра', pid: 77 });

  // Папка игры: крупный exe берём, лаунчер/краш-репорт/античит — нет.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-game-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'game.exe'), Buffer.alloc(300 * 1024));
    fs.writeFileSync(path.join(dir, 'launcher.exe'), Buffer.alloc(400 * 1024));
    fs.writeFileSync(path.join(dir, 'UnityCrashHandler64.exe'), Buffer.alloc(400 * 1024));
    fs.writeFileSync(path.join(dir, 'easyanticheat.exe'), Buffer.alloc(400 * 1024));
    fs.writeFileSync(path.join(dir, 'small.exe'), Buffer.alloc(1000));
    fs.writeFileSync(path.join(dir, 'bin', 'game-win64.exe'), Buffer.alloc(350 * 1024));
    const found = findExes(dir).map((x) => x.exe).sort();
    assert.deepStrictEqual(found, ['game-win64.exe', 'game.exe']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    gamewatch.setCustom([]);
  }
});
