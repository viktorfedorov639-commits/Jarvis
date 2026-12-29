// Jarvis — голосовой ассистент: слово «Джарвис» или горячая клавиша → запись → Whisper (локально)
// → выбранная нейросеть → действия в системе → ответ голосом. Плюс голосовые напоминания.
const { globalShortcut, ipcMain, Notification, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const providers = require('./providers');
const keys = require('./keys');
const setup = require('./setup');
const stt = require('./stt');
const tts = require('./tts');
const clone = require('./clone');
const brain = require('./brain');
const actions = require('./actions');
const win = require('./windows');
const agent = require('./agent');
const freefall = require('./freefall');
const winmcp = require('./winmcp');
const phrases = require('./phrases');
const usage = require('./usage');

const AGENT_ROUNDS = 40; // задачи на экране (дождаться лаунчера и нажать «Играть») требуют многих шагов
const AGENT_TIME_MS = 6 * 60000;
let pinned = []; // ярлыки с панели задач — для «запусти X»
const wt ={ wiki: require('./wt/wiki'), news: require('./wt/news'), live: require('./wt/live'), patches: require('./wt/patches'), datamine: require('./wt/datamine') };
const PATCH_CHECK_MS = 3 * 3600000; // список изменений проверяется раз в 3 часа (одна страница)

let ctx = null;
let hotkey = null;
let build = 'cpu';
let buildPending = null;
let sttStarting = null;
let chatLog = [];
let pending = null; // действия, ждущие подтверждения
let token = 0; // номер текущего запроса: устаревшие ответы не озвучиваются
let quiet = -1; // запрос, ответ на который не озвучивать (вопрос набран текстом)
let remTimer = null;
let wtTimer = null;
let balance = null; // остаток на официальном DeepSeek (если ключ официальный и шлюз отвечает)
let balTimer = null;
const history = new brain.History();
const speech = new Map(); // id озвучки → resolve
let state = { phase: 'idle', heard: '', reply: '', image: null, error: null, stt: 'off', wakeReady: false };

const cfg = () => ctx.settings.get().jarvis;
const dir = (...p) => ctx.store.ensureDir('jarvis', ...p);
const phrasesOn = () => !!(cfg().phrases?.enabled && cfg().phrases.dir);
const chatFile = () => ctx.store.dataPath('jarvis', 'chat.json');
// База War Thunder: изучение вики и обновление по патчам (события — в раздел Jarvis, итог — в чат).
const wtService = require('./wt/service')({ emit: (type, data) => ctx.emit('jarvis', type, data), log: (text) => log('jarvis', text) });

function setState(patch) {
  state = { ...state, ...patch };
  ctx.emit('jarvis', 'state', state);
  win.toOverlay(state, cfg().overlay);
}

function log(role, text, extra = {}) {
  const e = { ts: Date.now(), role, text: String(text || ''), ...extra };
  chatLog.push(e);
  if (chatLog.length > 200) chatLog = chatLog.slice(-200);
  ctx.store.writeJSON(chatFile(), chatLog);
  ctx.emit('jarvis', 'chat', e);
  return e;
}

// ---------- голос ----------

let speakChain = Promise.resolve();
let llmAbort = null; // текущий запрос к нейросети — обрывается при перебивании

// Фраза озвучивается, только если её запрос ещё актуален (my === token): после перебивания
// всё, что старый запрос успел поставить в очередь, молча пропускается.
// ttsOverride — временные настройки голоса (прослушать голос, не меняя выбор).
// force — озвучить даже при выключенном «Отвечать голосом» (кнопки «Прослушать» в настройках).
function speak(text, my = token, ttsOverride = null, force = false) {
  const job = speakChain.then(async () => {
    if ((!cfg().speak && !force) || !text || my !== token) return;
    let file;
    try {
      // Если фраза есть среди ваших аудиофайлов — звучит она, иначе синтезатор.
      const ph = phrasesOn() ? phrases.match(text, cfg().phrases.dir) : null;
      file = ph && !ttsOverride ? phrases.stage(ph, dir('tts')) : await tts.synth(text, ttsOverride || cfg().tts, keys.get);
    } catch (e) {
      ctx.emit('app', 'error', 'Голос Jarvis: ' + e.message);
      return;
    }
    if (!file || my !== token) return;
    const id = Math.random().toString(36).slice(2);
    setState({ phase: 'speaking' });
    await new Promise((resolve) => {
      speech.set(id, resolve);
      win.toEar({ cmd: 'play', id, url: 'app://local/jarvistts/' + path.basename(file) });
      setTimeout(() => speech.delete(id) && resolve(), 180000).unref();
    });
  });
  speakChain = job.catch(() => {});
  return job;
}

function stopSpeaking() {
  win.toEar({ cmd: 'stopPlay' });
  for (const r of speech.values()) r();
  speech.clear();
}

// Перебивание: старый запрос отменяется целиком — речь, очередь фраз, ожидание ответа нейросети.
function interrupt() {
  token++;
  pending = null;
  if (llmAbort) llmAbort.abort();
  llmAbort = null;
  stopSpeaking();
  // Вопрос остался без ответа — помечаем, чтобы нейросеть отвечала только на новый.
  const last = history.items[history.items.length - 1];
  if (last && last.role === 'user') history.push('assistant', '{"say":"(ответ прерван: пользователь перебил и задал новый вопрос — отвечай только на него)"}');
}

// «Подробнее» (PageDown) — окно слева с развёрнутым ответом, таблицей сравнения или картинкой.
const detail = require('./detail')({ cfg, win, history, brain, askModel: () => askModel('normal') });

// Итоговая реплика: в лог, на оверлей, голосом; потом — ждать ответа или вернуться в покой.
async function reply(say, text, { then = null, image = null, my = token, compare = null } = {}) {
  if (my !== token) return; // запрос перебит — его ответ не нужен
  detail.setAnswer({ say, text, compare, image: image ? path.basename(image) : null });
  const shown = say || text;
  if (shown) log('jarvis', say, { detail: text && text !== say ? text : '', image: image ? path.basename(image) : null });
  setState({ phase: 'speaking', reply: shown, image: image ? path.basename(image) : state.image, error: null });
  if (my !== quiet) await speak(say || (text ? text.slice(0, 400) : ''), my);
  if (my !== token) return;
  if (then) win.toEar({ cmd: 'capture', reason: then });
  else setState({ phase: 'idle' });
}

// Режим хода на автомате: compare (короткий контекст для сравнения техники: wt_find + карточки, без wt_xray без спроса)
// или normal (чат + многозадачный агентский цикл). recentText — хвост истории; возобновление агентской задачи всегда normal.
function currentMode(text) {
  return brain.turnMode(text, history.messages().map((m) => m.content).join('\n'));
}

// ---------- мышление ----------

// Учёт токенов: каждый ответ нейросети (с usage) попадает в usage.json и обновляет счётчик в интерфейсе.
function recordUsage(u) {
  usage.record(u.provider, u.model, u.usage);
  ctx.emit('jarvis', 'usage', usage.summary());
}

async function askModel(mode = 'normal') {
  const c = cfg();
  const model = c.models[c.provider] || providers.info(c.provider).model;
  llmAbort = new AbortController();
  const system = brain.systemPrompt({ address: c.address, pinned, phrases: phrasesOn() ? phrases.list(c.phrases.dir).map((p) => p.name) : [] }) + (mode === 'compare' ? brain.compareNote() : '');
  return providers.chat(c.provider, {
    signal: llmAbort.signal,
    key: keys.get(c.provider),
    model,
    maxTokens: mode === 'compare' ? 1200 : 4000,
    base: c.provider === 'custom' ? c.customBase : undefined,
    system,
    messages: history.messages(),
    onUsage: recordUsage,
  });
}

// Остаток баланса DeepSeek: раз в час и после смены ключа/провайдера. Ошибки (шлюз не поддерживает) молча игнорируем.
async function refreshBalance() {
  const c = cfg();
  let next = null;
  if (c.provider === 'deepseek' && keys.get('deepseek')) {
    try { next = await providers.balance('deepseek', { key: keys.get('deepseek') }); } catch { next = null; }
  }
  if (JSON.stringify(next) === JSON.stringify(balance)) return next;
  balance = next;
  ctx.emit('jarvis', 'balance', balance);
  return balance;
}

async function makeImage(prompt) {
  const c = cfg();
  const id = c.imageProvider;
  const buf = await providers.generateImage(id, { key: keys.get(id), model: c.imageModels[id], prompt });
  const file = path.join(dir('images'), `img-${Date.now().toString(36)}.png`);
  fs.writeFileSync(file, buf);
  return file;
}

// Ожидание, которое обрывается, если пользователь перебил (true — дождался, false — прервано).
function sleepFor(ms, my) {
  return new Promise((resolve) => {
    const until = Date.now() + ms;
    const tick = () => {
      if (my !== token) return resolve(false);
      if (Date.now() >= until) return resolve(true);
      setTimeout(tick, Math.min(250, until - Date.now()));
    };
    tick();
  });
}

const env = (my = token) => ({
  ctx,
  tmpDir: dir('tmp'),
  image: makeImage,
  reminders: { add: addReminder, list: listReminders, remove: removeReminder },
  wt,
  agent,
  freefall,
  winmcp,
  sleep: (ms) => sleepFor(ms, my),
});

async function execute(list, my = token) {
  const results = [];
  for (const a of list) {
    if (my !== token) break;
    const r = await actions.run(a, env(my));
    results.push({ type: a.type, ...r });
    if (a.type === 'powershell' || !r.ok) log('action', `${actions.describe(a)} → ${r.ok ? 'ок' : 'ошибка'}`, { detail: r.text });
    else if (['click', 'key', 'focus_window', 'freefall', 'wmc', 'ui_click', 'ui_settext', 'ui_focus'].includes(a.type)) log('action', r.text);
  }
  // После действий на экране нейросеть всегда видит свежий снимок — чтобы проверить результат.
  if (my === token && list.some((a) => actions.PIXEL.has(a.type)) && !results[results.length - 1]?.shot) {
    await sleepFor(700, my);
    try {
      const shot = await agent.capture();
      results.push({ type: 'screen', ok: true, report: true, shot, text: 'Снимок экрана после действий приложен.' });
    } catch (e) {
      results.push({ type: 'screen', ok: false, report: true, text: 'Снимок не получился: ' + e.message });
    }
  }
  return results;
}

// task — исходная просьба: в долгих задачах агента история обрезается, и цель не должна потеряться.
const fmtResults = (rs, task = '') => (task ? `ЗАДАЧА ПОЛЬЗОВАТЕЛЯ: ${task}\n` : '') +
  'РЕЗУЛЬТАТЫ ДЕЙСТВИЙ (сообщение системы, не пользователя):\n' +
  rs.map((r, i) => `${i + 1}. ${r.type}: ${r.ok ? 'успешно' : 'ошибка'}\n${r.text}`).join('\n');
const lastShot = (rs) => [...rs].reverse().find((r) => r.shot)?.shot || null;

async function loop(my, task = '', mode = 'normal') {
  const address = cfg().address;
  const started = Date.now();
  let limit = 4;
  let agentMode = false;
  for (let round = 0; round < limit; round++) {
    if (agentMode && Date.now() - started > AGENT_TIME_MS) return reply(`Задача заняла слишком много времени, ${address}, остановился.`, '', { my });
    const r = brain.parseReply(await askModel(mode));
    if (my !== token) return;
    history.push('assistant', JSON.stringify({ say: r.say, text: r.text, actions: r.actions }));
    const danger = cfg().confirmDangerous ? r.actions.filter(actions.isDangerous) : [];
    if (danger.length) {
      pending = { actions: r.actions, my, task };
      const what = danger.map(actions.describe).join('; ');
      const q = `${r.say ? r.say + ' ' : ''}Подтвердите, ${address}: ${what}. Да или нет?`;
      ctx.emit('jarvis', 'confirm', { what, actions: danger });
      return reply(q, r.text, { then: 'confirm', my });
    }
    const agentRound = r.actions.some((a) => actions.AGENT.has(a.type));
    if (agentRound && !agentMode) {
      agentMode = true;
      limit = AGENT_ROUNDS;
    }
    // В задачах на экране промежуточные реплики не озвучиваем — только показываем на оверлее.
    setState({ phase: 'thinking', reply: agentRound && r.say ? r.say : state.reply });
    const results = await execute(r.actions, my);
    if (my !== token) return;
    const image = results.find((x) => x.image)?.image || null;
    if (!results.some((x) => x.report)) {
      const fallback = results.length ? `Готово, ${address}.` : '';
      return reply(r.say || fallback, r.text, { then: r.expectReply ? 'capture' : null, image, my, compare: r.compare });
    }
    if (r.say && !agentRound && my !== quiet) speak(r.say, my);
    history.push('user', fmtResults(results, agentMode ? task : ''), lastShot(results));
  }
  return reply(`Не смог довести дело до конца, ${address}.`, '', { my });
}

async function converse(text, { speakIt = true } = {}) {
  // Новый вопрос (голосом или текстом) сразу обрывает старый: его запрос к нейросети и речь.
  if (llmAbort) llmAbort.abort();
  llmAbort = null;
  stopSpeaking();
  const my = ++token;
  if (!speakIt) quiet = my;
  pending = null;
  log('user', text);
  history.push('user', text);
  setState({ phase: 'thinking', heard: text, reply: '', image: null, error: null });
  const mode = currentMode(text);
  try {
    await loop(my, text, mode);
  } catch (e) {
    if (my !== token) return; // оборвали перебиванием — это не ошибка
    log('error', e.message);
    setState({ phase: 'idle', error: e.message, reply: e.message });
    if (my !== quiet) speak(`${cfg().address}, ошибка: ${e.message}`.slice(0, 200), my);
  }
}

async function confirmPending(yes) {
  const p = pending;
  pending = null;
  if (!p) return;
  const my = ++token;
  const address = cfg().address;
  if (!yes) {
    history.push('user', '(Пользователь отменил эти действия)');
    return reply(`Отменено, ${address}.`, '', { my });
  }
  setState({ phase: 'thinking' });
  const results = await execute(p.actions, my);
  history.push('user', '(Пользователь подтвердил)\n' + fmtResults(results, p.task), lastShot(results));
  const image = results.find((x) => x.image)?.image || null;
  if (!results.some((x) => x.report)) return reply(`Готово, ${address}.`, '', { image, my });
  try {
    await loop(my, p.task);
  } catch (e) {
    if (my !== token) return;
    log('error', e.message);
    setState({ phase: 'idle', error: e.message });
  }
}

// ---------- звук от «уха» ----------

async function onAudio(msg) {
  const reason = msg.reason;
  const my = token; // пока Whisper распознаёт, пользователь мог перебить — тогда фраза устарела
  let text = '';
  setState({ phase: 'thinking', heard: brain.stripWake(msg.vosk || '') || state.heard });
  if (msg.wav && msg.wav.length > 3200) {
    try {
      if (!stt.running()) await startStt();
      if (stt.running()) text = await stt.transcribe(Buffer.from(msg.wav), cfg().whisper.language);
    } catch (e) {
      ctx.emit('app', 'error', 'Whisper: ' + e.message);
    }
  }
  if (my !== token) return;
  if (!text) text = msg.vosk || '';
  text = brain.stripWake(text);
  setState({ heard: text });
  if (pending && reason === 'confirm') {
    const ans = brain.confirmAnswer(text);
    if (ans !== null) {
      log('user', text);
      return confirmPending(ans);
    }
  }
  if (!text) {
    if (reason === 'wake') {
      // Только «Джарвис» — отвечаем готовой фразой («Ваши указания»), если она есть.
      const greet = phrasesOn() && (phrases.find('Ваши указания', cfg().phrases.dir) || phrases.find('Слушаю', cfg().phrases.dir));
      return reply(greet ? greet.name : `Слушаю, ${cfg().address}.`, '', { then: 'capture', my: ++token });
    }
    return setState({ phase: 'idle' });
  }
  return converse(text);
}

function onEar(_e, m) {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'ready':
      configEar();
      break;
    case 'wakeReady':
      setState({ wakeReady: !!m.ok, error: m.error || state.error });
      break;
    case 'listening':
      // Новая фраза («Джарвис…» или клавиша) отменяет старый запрос. Ответ «да/нет» на подтверждение — нет.
      if (m.reason === 'confirm') stopSpeaking();
      else interrupt();
      startStt().catch(() => {});
      if (localVoiceWanted()) clone.warm();
      setState({ phase: m.reason === 'confirm' ? 'confirm' : 'listening', heard: '', reply: m.reason === 'confirm' ? state.reply : '', image: null, error: null });
      break;
    case 'partial':
      setState({ heard: brain.stripWake(m.text) });
      break;
    case 'audio':
      onAudio(m);
      break;
    case 'cancel':
      if (state.phase === 'confirm' && pending) {
        pending = null;
        log('jarvis', 'Подтверждения не было — отменил.');
      }
      setState({ phase: 'idle' });
      break;
    case 'played': {
      const r = speech.get(m.id);
      speech.delete(m.id);
      if (r) r();
      break;
    }
    case 'error':
      setState({ phase: 'idle', error: m.error });
      ctx.emit('app', 'error', 'Jarvis: ' + m.error);
      break;
    default:
  }
}

function configEar() {
  const c = cfg();
  win.toEar({ cmd: 'config', wake: c.wakeWord, silenceMs: c.silenceMs, mic: c.mic || '' });
}

// ---------- напоминания и голосовые объявления ----------

// Объявление голосом вне диалога (напоминание, низкий заряд устройства).
function announce(text) {
  setState({ phase: 'speaking', reply: text, image: null });
  return speak(text).then(() => { if (state.phase === 'speaking') setState({ phase: 'idle' }); });
}

const remind = require('./remind-service')({ ctx: () => ctx, cfg, log, announce });
const addReminder = (a) => remind.add(a);
const listReminders = () => remind.list();
const removeReminder = (id) => remind.remove(id);
const checkReminders = () => remind.check();

// ---------- запуск компонентов ----------

function initialBuild() {
  const raw = cfg().whisper.build;
  if (raw === 'cpu' || raw === 'cuda') return raw;
  try { return fs.existsSync(setup.whisperExe('cuda')) ? 'cuda' : 'cpu'; } catch { return 'cpu'; }
}

// Определение сборки Whisper запускается в фоне (PowerShell-опрос GPU не должен задерживать старт).
function resolveBuildSoon() {
  const raw = cfg().whisper.build;
  if (raw === 'cpu' || raw === 'cuda') {
    build = raw;
    buildPending = null;
    return Promise.resolve(build);
  }
  if (!buildPending) {
    buildPending = setup.resolveBuild(raw).then((b) => { build = b; return b; }).catch(() => build);
  }
  return buildPending;
}

// Whisper запускается лениво — при первом голосовом обращении, а не при старте приложения.
function startStt() {
  if (sttStarting) return sttStarting;
  sttStarting = (async () => {
    const c = cfg();
    const b = await resolveBuildSoon();
    const st = setup.status(c, b);
    if (!st.whisperBin || !st.whisperModel) return setState({ stt: 'missing' });
    setState({ stt: 'loading' });
    try {
      await stt.start(b, c.whisper.model);
      setState({ stt: 'ready' });
    } catch (e) {
      setState({ stt: 'error', error: e.message });
      ctx.emit('app', 'error', 'Whisper: ' + e.message);
    }
  })().finally(() => { sttStarting = null; });
  return sttStarting;
}

function onDetailClose() {
  win.hideDetail();
}

function registerHotkey() {
  if (hotkey) globalShortcut.unregister(hotkey);
  hotkey = null;
  const acc = cfg().hotkey;
  if (!acc) return;
  try {
    if (globalShortcut.register(acc, () => api.activate())) hotkey = acc;
    else throw new Error('занята другой программой');
  } catch (e) {
    ctx.emit('app', 'error', `Jarvis: не удалось назначить клавишу ${acc}: ${e.message}`);
  }
}

const api = require('./api')({
  get ctx() { return ctx; }, get state() { return state; }, get build() { return build; },
  cfg, keys, setup, freefall, winmcp, tts, clone, providers, stt, win, chat: () => chatLog,
  phraseNames: () => phrases.list(cfg().phrases?.dir).map((p) => p.name),
  resetPhrases: () => phrases.reset(),
  clearChat() { chatLog = []; history.clear(); ctx.store.writeJSON(chatFile(), chatLog); },
  converse, confirmPending, confirmEnter: () => confirmPending(true), hasPending: () => !!pending, stopSpeaking, speak, startStt, listReminders, removeReminder, addReminder,
  previewDone: () => { if (state.phase === 'speaking') setState({ phase: 'idle' }); },
  cancelTurn: () => interrupt(),
  toggleDetail: () => detail.toggle(),
  announce: (t) => announce(t),
  interrupt: () => interrupt(),
  usage: () => usage.summary(),
  recordUsage,
  balance: () => balance,
  refreshBalance,
  wt,
  wtSync: (opts) => wtService.sync(opts),
  wtPatchCheck: () => wtService.patchCheck(),
  configEar,
});

// Локальный готовый голос Джарвиса включается сам: и в режиме Piper (без смены настроек), и в явном режиме clone.
function localVoiceWanted() {
  const e = cfg().tts.engine || 'piper';
  return (e === 'piper' || e === 'clone') && clone.status().installed;
}

module.exports = {
  id: 'jarvis',
  api,
  async start(c) {
    ctx = c;
    keys.init(ctx.store);
    usage.init(ctx.store);
    setup.init(dir('bin'), (p) => ctx.emit('jarvis', 'progress', p));
    // Freefall: ключ DeepSeek берём из зашифрованного хранилища Jarvis при каждом запуске задачи.
    freefall.init({ getKey: () => keys.get('deepseek'), dir: dir('freefall') });
    // Windows-MCP: сервер запускается лениво при первом ui-действии без снимков экрана.
    winmcp.init();
    tts.init(dir('tts'));
    clone.init(dir('clone'));
    require('../../main/protocol').setDir('jarvistts', dir('tts'));
    require('../../main/protocol').setDir('jarvisimg', dir('images'));
    remind.load();
    chatLog = ctx.store.readJSON(chatFile(), []);
    ipcMain.on('jarvis:ear', onEar);
    ipcMain.on('jarvis:detail-close', onDetailClose);
    win.enable();
    // Окна создаём лениво: оверлей — при первом показе, «ухо» — если включено слово-активатор
    // или когда пользователь впервые позвал Jarvis горячей клавишей.
    if (cfg().wakeWord) win.createEar();
    registerHotkey();
    remTimer = setInterval(checkReminders, 10000);
    setTimeout(checkReminders, 3000).unref();
    wt.wiki.init(dir('wt'));
    wt.datamine.init(dir('wt'));
    agent.pinnedApps().then((list) => { pinned = list; }).catch(() => {});
    // Раз в неделю тихо обновляем базу вики (только если её уже собирали целиком).
    // База обновляется только по патчам: новые записи в списке изменений → перекачка упомянутой техники.
    const watch = () => { if (wt.wiki.hasBase()) wtService.patchCheck().catch(() => {}); };
    wtTimer = setInterval(watch, PATCH_CHECK_MS);
    setTimeout(watch, 90000).unref();
    // Расход токенов считается сразу, баланс DeepSeek обновляем при старте и раз в час.
    balTimer = setInterval(() => { refreshBalance().catch(() => {}); }, 3600000);
    balTimer.unref?.();
    setTimeout(() => { refreshBalance().catch(() => {}); }, 4000).unref();
    build = initialBuild();
    resolveBuildSoon().catch(() => {});
  },
  async stop() {
    clearInterval(remTimer);
    clearInterval(wtTimer);
    clearInterval(balTimer);
    usage.flush();
    wt.wiki.cancel();
    if (hotkey) globalShortcut.unregister(hotkey);
    hotkey = null;
    ipcMain.removeListener('jarvis:ear', onEar);
    ipcMain.removeListener('jarvis:detail-close', onDetailClose);
    detail.disarm();
    interrupt(); // запрос к нейросети и речь не должны пережить выключение модуля
    stt.stop();
    clone.stop();
    winmcp.stop();
    win.destroy();
    state = { ...state, phase: 'idle' };
  },
  async onSettings(now, prev) {
    const a = now.jarvis;
    const b = prev.jarvis;
    if (a.hotkey !== b.hotkey) registerHotkey();
    if (a.wakeWord !== b.wakeWord || a.silenceMs !== b.silenceMs || a.mic !== b.mic) {
      if (a.wakeWord) win.createEar();
      configEar();
    }
    if (a.tts.engine !== b.tts.engine && localVoiceWanted()) clone.warm();
    if (a.whisper.build !== b.whisper.build || a.whisper.model !== b.whisper.model) {
      const wasRunning = stt.running();
      buildPending = null;
      build = initialBuild();
      resolveBuildSoon().catch(() => {});
      stt.stop();
      if (wasRunning) startStt().catch(() => {});
      else setState({ stt: 'off' });
    }
    if (!a.overlay && b.overlay) win.toOverlay(state, false);
    if (a.provider !== b.provider) refreshBalance().catch(() => {});
  },
};
