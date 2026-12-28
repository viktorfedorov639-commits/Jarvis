// Игровые сессии: замеры во время игры, поиск просадок FPS, вероятные причины и отчёт после игры.
// Данные живут только в памяти, пока игра запущена; на диск попадают свёрнутые сессии (последние keepSessions).
const os = require('os');
const path = require('path');

const MAX_SAMPLES = 4000; // ~100 минут при замере раз в 1,5 с
const STORED_SAMPLES = 600; // столько точек храним на диске

let ctx = null;
let list = [];
let current = null; // { id, game, start, samples, fps, dips, report }
let endTimer = null;

const file = () => ctx.store.dataPath('hwmon', 'sessions.json');

function trimSamples(samples, limit = STORED_SAMPLES) {
  if (samples.length <= limit) return samples;
  const step = samples.length / limit;
  return Array.from({ length: limit }, (_, i) => samples[Math.min(samples.length - 1, Math.floor(i * step))]);
}

function median(values) {
  const a = values.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const avg = (values) => {
  const a = values.filter((v) => Number.isFinite(v));
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
};
const max = (values) => {
  const a = values.filter((v) => Number.isFinite(v));
  return a.length ? Math.max(...a) : null;
};
const min = (values) => {
  const a = values.filter((v) => Number.isFinite(v));
  return a.length ? Math.min(...a) : null;
};

// Причина просадки по замерам в её окне. Порядок важен: сначала то, что видно однозначно.
function causeOf(samples) {
  if (!samples.length) return { cause: 'unknown', detail: 'нет замеров железа в этот момент' };
  const ramPct = max(samples.map((s) => (s.ramTotal ? (s.ramUsed / s.ramTotal) * 100 : null)));
  const ramAvail = min(samples.map((s) => s.ramAvail));
  const cpu = avg(samples.map((s) => s.cpu));
  const cpuMax = max(samples.map((s) => s.cpuMax));
  const gpuUtil = avg(samples.map((s) => s.gpu?.util));
  const gpuTemp = max(samples.map((s) => s.gpu?.temp));
  const gpuClock = avg(samples.map((s) => s.gpu?.clock));
  const disk = max(samples.map((s) => s.diskBusy));
  const pages = max(samples.map((s) => s.pagesIn));
  const cpuTemp = max(samples.map((s) => s.cpuTemp));

  if ((ramPct != null && ramPct >= 92) || (ramAvail != null && ramAvail < 1.5 * 1024 ** 3)) {
    return {
      cause: 'ram',
      detail: `память занята на ${Math.round(ramPct ?? 0)}%${ramAvail != null ? `, свободно ${(ramAvail / 1024 ** 3).toFixed(1)} ГБ` : ''}`,
    };
  }
  if (gpuTemp != null && gpuTemp >= 83) {
    return { cause: 'gpu-heat', detail: `видеокарта ${Math.round(gpuTemp)}°C${gpuClock ? `, ${Math.round(gpuClock)} МГц` : ''} — вероятен тепловой предел` };
  }
  if (disk != null && disk >= 85) return { cause: 'disk', detail: `диск занят на ${Math.round(disk)}%` };
  if (pages != null && pages >= 1000) return { cause: 'disk', detail: `подкачка читает ${Math.round(pages)} страниц/с — не хватает памяти` };
  if (cpu != null && cpu >= 90 && (gpuUtil == null || gpuUtil < 75)) {
    return { cause: 'cpu', detail: `процессор ${Math.round(cpu)}%${cpuMax ? `, самый загруженный поток ${Math.round(cpuMax)}%` : ''}` };
  }
  // Игра упирается в один поток: в среднем ЦП занят слабо, но отдельный поток — под 100%.
  if (cpuMax != null && cpuMax >= 95 && (cpu == null || cpu < 80)) {
    return { cause: 'cpu', detail: `упор в один поток: самый загруженный ${Math.round(cpuMax)}%, средний ЦП ${cpu == null ? '?' : Math.round(cpu) + '%'}` };
  }
  if (gpuUtil != null && gpuUtil < 50 && (cpu == null || cpu < 80)) {
    return { cause: 'gpu', detail: `видеокарта загружена на ${Math.round(gpuUtil)}% — ограничение не в процессоре` };
  }
  const parts = [];
  if (cpu != null) parts.push(`ЦП ${Math.round(cpu)}%`);
  if (gpuUtil != null) parts.push(`ГП ${Math.round(gpuUtil)}%`);
  if (gpuTemp != null) parts.push(`${Math.round(gpuTemp)}°C`);
  if (cpuTemp != null) parts.push(`ЦП ${Math.round(cpuTemp)}°C`);
  return { cause: 'unknown', detail: parts.join(', ') || 'данных мало' };
}

const TIPS = {
  ram: 'Закройте лишние программы и браузерные вкладки: памяти не хватает, Windows уходит в подкачку.',
  'gpu-heat': 'Проверьте продув корпуса и настройки вентиляторов: видеокарта упирается в температуру и сбрасывает частоту.',
  disk: 'Освободите место на системном диске и закройте программы, которые постоянно пишут на диск.',
  cpu: 'Ограничьте фоновые задачи (обновления, индексация, браузер) и проверьте, не упирается ли игра в один поток.',
  gpu: 'Игра не загружает видеокарту полностью: проверьте ограничитель FPS, вертикальную синхронизацию и настройки драйвера.',
  unknown: 'Явной причины по датчикам нет: посмотрите, не совпала ли просадка с загрузкой уровня или работой античита.',
};

// Просадка: ряд точек FPS ниже 70% медианы не меньше 10 секунд.
function findDips(fpsSeries, samples) {
  const values = (fpsSeries || []).map((p) => p.fps).filter((v) => Number.isFinite(v) && v > 0);
  const med = median(values);
  if (!med || !fpsSeries || fpsSeries.length < 3) return [];
  const limit = Math.max(10, med * 0.7);
  const dips = [];
  let run = null;
  const close = () => {
    if (!run) return;
    const seconds = Math.round((run.end - run.start) / 1000);
    if (seconds >= 9 && run.points.length >= 2) {
      const window = samples.filter((s) => s.t >= run.start && s.t <= run.end + 500);
      const c = causeOf(window);
      dips.push({ at: run.start, seconds, fromFps: Math.round(med), toFps: Math.round(run.low), cause: c.cause, detail: c.detail });
    }
    run = null;
  };
  for (const p of fpsSeries) {
    if (p.fps < limit) {
      if (!run) run = { start: p.t, end: p.t, low: p.fps, points: [p] };
      else { run.end = p.t; run.low = Math.min(run.low, p.fps); run.points.push(p); }
    } else close();
  }
  close();
  return dips;
}

// Чистый разбор сессии: средние, просадки, причины, подсказки. Используется и тестами.
function analyze(session) {
  const samples = session.samples || [];
  const fps = session.fps || null;
  const dips = findDips(fps?.series, samples);
  const causes = {};
  for (const d of dips) causes[d.cause] = (causes[d.cause] || 0) + 1;
  const worst = dips.slice().sort((a, b) => b.seconds - a.seconds)[0] || null;
  const lastGpu = [...samples].reverse().find((s) => s.gpu)?.gpu || null;
  const cpu = os.cpus()[0];
  return {
    summary: {
      durationMs: Math.max(0, (session.end || Date.now()) - session.start),
      fpsAvg: fps?.avg ?? null,
      fpsLow1: fps?.low1 ?? null,
      fpsMin: fps?.min ?? null,
      frames: fps?.frames ?? 0,
      samples: samples.length,
      dips: dips.length,
      worst,
    },
    dips,
    causes,
    tips: Object.keys(causes).map((c) => TIPS[c] || TIPS.unknown),
    system: {
      cpu: cpu?.model?.trim() || 'процессор',
      cores: cpu ? os.cpus().length : null,
      ramGb: Math.round(os.totalmem() / 1024 ** 3),
      gpu: lastGpu?.name || '',
    },
  };
}

function reportText(session) {
  const r = session.report || analyze(session);
  const s = r.summary;
  const lines = [];
  lines.push(`Игра: ${session.game?.name || session.game?.exe || 'неизвестная'}`);
  lines.push(`Длительность: ${Math.round(s.durationMs / 60000)} мин ${Math.round((s.durationMs % 60000) / 1000)} с`);
  if (s.fpsAvg != null) lines.push(`FPS: средний ${s.fpsAvg}, 1% low ${s.fpsLow1 ?? '—'}, минимум ${s.fpsMin ?? '—'}, кадров ${s.frames}`);
  else lines.push('FPS: нет данных (PresentMon не запускался или игра не отдавала кадры)');
  if (s.dips) {
    lines.push(`Просадок: ${s.dips}. Самая долгая: ${s.worst.seconds} с, до ${s.worst.toFps} FPS — ${s.worst.detail}.`);
  } else if (s.fpsAvg != null) lines.push('Просадок не найдено.');
  else lines.push('Просадки не оценить: нет ряда FPS.');
  for (const d of r.dips.slice(0, 5)) {
    lines.push(`• ${new Date(d.at).toLocaleTimeString('ru-RU')} — ${d.seconds} с, ${d.fromFps} → ${d.toFps} FPS, причина: ${d.cause} (${d.detail})`);
  }
  if (r.tips.length) {
    lines.push('');
    for (const t of r.tips) lines.push('Совет: ' + t);
  }
  return lines.join('\n');
}

function payload(session) {
  return { ...session, report: session.report || analyze(session) };
}

function init(c) {
  ctx = c;
  ctx.store.ensureDir('hwmon');
  list = ctx.store.readJSON(file(), { sessions: [] }).sessions || [];
}

function overview() {
  return {
    sessions: list.map((s) => ({ id: s.id, game: s.game, start: s.start, end: s.end, report: s.report || analyze(s) })),
    current: current ? payload(current) : null,
  };
}

function begin(game) {
  if (current) return current;
  current = { id: Date.now().toString(36), game: { exe: game?.exe || '', name: game?.name || game?.exe || '', pid: game?.pid || 0 }, start: Date.now(), samples: [], fps: null, dips: [], report: null };
  return current;
}

function addSample(sample) {
  if (!current) return;
  current.samples.push(sample);
  if (current.samples.length > MAX_SAMPLES) current.samples.splice(0, current.samples.length - MAX_SAMPLES);
}

function setFps(snapshot) {
  if (!current || !snapshot) return;
  current.fps = snapshot;
}

function finish(end = Date.now()) {
  if (!current) return null;
  const done = current;
  current = null;
  done.end = end;
  if (done.end - done.start < 15000) return null; // запуск/выход, а не игра
  done.report = analyze(done);
  // Массив загрузок по потокам анализу не нужен: выкидываем, чтобы sessions.json не разрастался.
  done.samples = trimSamples(done.samples).map(({ cores, ...rest }) => rest);
  if (done.fps?.series) done.fps.series = done.fps.series.slice(-720);
  list.unshift(done);
  const keep = Math.max(5, Math.min(200, Number(ctx.settings.get().hwmon.keepSessions) || 30));
  list = list.slice(0, keep);
  try { ctx.store.writeJSON(file(), { sessions: list }); } catch (e) { console.error('hwmon: сессии', e.message); }
  return done;
}

function remove(id) {
  list = list.filter((s) => s.id !== id);
  try { ctx.store.writeJSON(file(), { sessions: list }); } catch { /* нечего хранить */ }
  return overview();
}

function clear() {
  list = [];
  try { ctx.store.writeJSON(file(), { sessions: [] }); } catch { /* пусто */ }
  return overview();
}

module.exports = {
  init, overview, begin, addSample, setFps, finish, remove, clear,
  analyze, findDips, causeOf, reportText, payload,
  _current: () => current,
  _list: () => list,
};
