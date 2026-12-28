// Локальный ИИ: модель .gguf на этом компьютере (как в Bionic), без интернета и без передачи данных.
// Запуск/остановка, выбор модели, чат в разделе, встроенный веб-чат движка, нейросеть для Jarvis.
const { BrowserWindow, shell } = require('electron');
const engine = require('./engine');
const gguf = require('./gguf');

let ctx = null;
let state = { status: 'off', error: '', loadingSince: 0, model: '', installing: null };

const cfg = () => ctx.settings.get().localai;
const patch = (p) => ctx.settings.update({ localai: p });
const emit = () => ctx.emit('localai', 'state', overview());

// Jarvis видит локальный ИИ как нейросеть «Локальный ИИ (DeskPilot)».
function publishEndpoint() {
  try {
    const p = require('../jarvis/providers');
    if (p.PROVIDERS.deskpilot) p.PROVIDERS.deskpilot.base = engine.endpoint() || 'http://127.0.0.1:1/v1';
  } catch { /* Jarvis не установлен */ }
}

function overview() {
  const c = cfg();
  return {
    ...state,
    settings: c,
    builds: engine.BUILDS,
    installed: Object.fromEntries(Object.keys(engine.BUILDS).map((b) => [b, engine.installed(b)])),
    models: engine.scan(c.extraDirs),
    dirs: engine.modelDirs(c.extraDirs),
    endpoint: engine.endpoint(),
    meta: c.model ? metaOf(c.model) : null,
    log: state.status === 'error' || state.status === 'loading' ? engine.log() : '',
  };
}

// MoE-модель: эксперты частично в ОЗУ, остальное на видеокарте — быстрее, чем обычная раскладка по слоям.
function metaOf(file) {
  try { return gguf.readMeta(file); } catch { return null; }
}
async function layout(model, c) {
  if (c.build === 'cpu') return { args: [], note: '' };
  const vram = await engine.vram().catch(() => 0);
  return gguf.moePlan({ meta: metaOf(model.path), fileSize: model.size, vram, mode: c.moe ?? 'auto' });
}

async function start() {
  const c = cfg();
  const model = engine.scan(c.extraDirs).find((m) => m.path === c.model);
  if (!model) throw new Error('Выберите модель');
  state = { ...state, status: 'loading', error: '', loadingSince: Date.now(), model: model.name };
  emit();
  try {
    const plan = await layout(model, c);
    state = { ...state, moe: plan.note };
    await engine.start({ model: model.path, mmproj: c.vision ? model.mmproj : '', ctx: c.ctx, think: c.think, build: c.build, extra: plan.args }, (s) => {
      state = { ...state, ...s };
      publishEndpoint();
      emit();
    });
    state = { ...state, status: 'ready' };
  } catch (e) {
    state = { ...state, status: 'error', error: e.message };
  }
  publishEndpoint();
  emit();
  return overview();
}

const api = {
  overview,
  setModel(p) {
    patch({ model: String(p) });
    return overview();
  },
  setOptions(o) {
    const allowed = {};
    if ('ctx' in o) allowed.ctx = Math.max(2048, Math.min(131072, Number(o.ctx) || 8192));
    if ('think' in o) allowed.think = !!o.think;
    if ('vision' in o) allowed.vision = !!o.vision;
    if ('build' in o && engine.BUILDS[o.build]) allowed.build = String(o.build);
    if ('autostart' in o) allowed.autostart = !!o.autostart;
    if ('moe' in o) allowed.moe = ['off', 'auto', 'all'].includes(o.moe) ? o.moe : Number.isInteger(+o.moe) && +o.moe >= 0 && +o.moe <= 256 ? String(+o.moe) : 'auto';
    patch(allowed);
    return overview();
  },
  addDir(d) {
    const dir = String(d || '').trim();
    if (!dir) throw new Error('Укажите папку');
    patch({ extraDirs: [...new Set([...cfg().extraDirs, dir])] });
    return overview();
  },
  start,
  stop() {
    engine.stop();
    state = { ...state, status: 'off', error: '' };
    publishEndpoint();
    emit();
    return overview();
  },
  async install(build) {
    const b = build || cfg().build;
    state.installing = { got: 0, total: 0 };
    emit();
    try {
      await engine.install(b, (p) => ctx.emit('localai', 'progress', p));
      patch({ build: b });
    } finally {
      state.installing = null;
      emit();
    }
    return overview();
  },
  // Чат в разделе: история приходит из интерфейса целиком.
  chat(messages) {
    const list = (Array.isArray(messages) ? messages : []).slice(-30).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 20000) }));
    return engine.chat(list);
  },
  openWebUi() {
    if (!engine.running()) throw new Error('Сначала запустите модель');
    const w = new BrowserWindow({ width: 1100, height: 800, title: 'Локальный ИИ', autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true } });
    w.loadURL(engine.endpoint().replace(/\/v1$/, '/'));
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    return true;
  },
};

module.exports = {
  id: 'localai',
  api,
  async start(c) {
    ctx = c;
    engine.init(ctx.store.ensureDir('localai', 'bin'));
    publishEndpoint();
    if (cfg().autostart && cfg().model) start().catch(() => {});
  },
  async stop() {
    engine.stop();
    publishEndpoint();
    state = { ...state, status: 'off' };
  },
};
