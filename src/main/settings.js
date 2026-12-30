// Настройки приложения: значения по умолчанию + сохранение в settings.json.
const store = require('./store');

const DEFAULTS = {
  theme: 'dark', // dark | light | system
  autostart: false,
  startHidden: true,
  closeToTray: true,
  shellMenu: true, // пункт «Отправить на телефон (DeskPilot)» в меню Проводника
  shellMenuStamp: '', // время создания папки установки при последней удачной регистрации пакета меню
  explorerHotkey: true, // Shift+C в Проводнике — выделенные файлы на телефон
  modules: {
    timeline: true,
    clipboard: true,
    voice: true,
    habits: true,
    disk: true,
    startup: true,
    vpn: true,
    localai: true,
    music: true,
    battery: true,
    phone: true,
    jarvis: true,
    launcher: true,
    screentext: true,
    network: true,
    moments: true,
    gamemode: true,
    hwmon: true,
    battles: true,
    updates: true,
    backup: true,
  },
  timeline: {
    paused: false,
    recordTitles: true,
    idleMinutes: 5,
    exclusions: [], // имена exe в нижнем регистре, например "keepass.exe"
    categories: {}, // exe -> категория (пользовательские правила)
  },
  clipboard: {
    hotkey: 'Ctrl+Shift+V',
    maxItems: 500,
    keepDays: 30,
    minLength: 1,
    saveImages: true,
    ignoreApps: [], // без ограничений: сохраняется всё (можно добавить программы в настройках)
    respectPrivate: true, // true — не сохранять то, что менеджеры паролей помечают как секрет
    favHotkeys: true, // Ctrl+Alt+1…9 — мгновенная вставка 1–9-й записи избранного
  },
  launcher: {
    hotkey: 'Alt+Space',
    searchUrl: 'https://yandex.ru/search/?text=',
    folders: [], // дополнительные папки для поиска файлов (без Everything)
  },
  screentext: {
    hotkey: 'Ctrl+Alt+O',
    translateHotkey: 'Ctrl+Alt+T', // выделить область → распознать → перевести
    translateTo: 'ru', // язык перевода
    lang: 'auto', // auto | ru | en
    copy: true,
  },
  moments: {
    target: '', // куда переносить ролики NVIDIA (по умолчанию — не выбрано, задаётся в разделе)
    sources: [], // доп. папки-источники; стандартная %TEMP%\Highlights — всегда
    autoMove: true,
    limitGB: 150,
    guard: true, // следить за местом на C:
    minFreeGB: 10,
  },
  gamemode: {
    auto: true,
    priority: 'high', // high | abovenormal | ''
    powerPlan: true,
    stopLocalAi: true,
    restartLocalAi: false,
    closeApps: [],
    notify: true,
  },
  hwmon: {
    hotkey: 'Ctrl+Alt+H',
    corner: 'top-left',
    netOverlay: true, // отдельное окно скорости сети и пинга
    netCorner: 'top-right',
    gpuTempLimit: 83,
    ramLimit: 92,
    always: false,
    sessions: true, // записывать игровые сессии и делать отчёт после игры
    fps: true, // снимать FPS через PresentMon (MIT), пока идёт игра
    keepSessions: 30, // сколько последних сессий хранить
    customGames: [], // игры вне Steam: { name, exe }
  },
  battles: {
    nick: '',
  },
  backup: {
    target: '', // куда складывать копии (по умолчанию — не выбрано, задаётся в разделе)
    auto: true,
    everyHours: 24,
    keep: 7,
    jobs: {}, // id задания → вкл/выкл (по умолчанию — как в задании)
  },
  network: {
    targets: [
      { kind: 'icmp', host: 'gateway', name: 'Роутер' },
      { kind: 'http', host: 'http://1.1.1.1/', name: 'Cloudflare' },
      { kind: 'http', host: 'http://ya.ru/', name: 'Яндекс' },
    ],
    background: false, // мерить всегда, а не только когда открыт раздел
    duringGame: true, // мерить во время игры и сохранять итоги сессии
  },
  voice: {
    hotkey: 'Ctrl+Alt+Space',
    langHotkey: 'Ctrl+Alt+L',
    lang: 'ru', // ru | en
    addSpace: true,
  },
  habits: {
    reminders: true,
  },
  phone: {
    enabled: false, // обмен по Wi-Fi включается кнопкой в разделе «Телефон»
    tls: true, // страница по https с самоподписанным сертификатом: PIN и файлы не идут открытым текстом
    port: 47900,
    pin: '',
    qrKey: '', // ключ из QR-кода: сканирование подключает телефон без PIN
    devices: [], // телефоны, вошедшие по PIN или QR: { key, name, added }
    localsend: false, // совместимость с приложением LocalSend (порт 53317)
    lsTrusted: [], // отпечатки устройств LocalSend, с которых принимаем без вопроса
    fails: 0,
    lockedUntil: 0,
  },
  battery: {
    threshold: 20, // напомнить о зарядке при этом проценте
    thresholds: {}, // свой порог для устройства
    mute: {}, // устройства без напоминаний
    voice: true, // напоминать голосом Jarvis
    manual: [], // устройства без HID-протокола: { id, name, kind, lifeDays, chargedAt }
    warned: {},
    refreshSec: 120, // как часто опрашивать HID/Bluetooth, секунд
    lastKnown: {}, // key → { name, kind, level, charging, at }: для спящих устройств
  },
  localai: {
    model: '', // путь к файлу .gguf
    build: 'vulkan', // vulkan | cuda | cpu
    ctx: 8192,
    think: false, // «размышления» модели: точнее, но заметно медленнее
    vision: false, // проектор картинок (mmproj), если лежит рядом с моделью
    moe: 'auto', // MoE-модели: off | auto | all | число слоёв, чьи эксперты держать в ОЗУ
    autostart: false,
    extraDirs: [],
  },
  vpn: {
    mainOn: false, // основной VPN (системный прокси Windows)
    mainServer: '',
    aiTunnel: true, // запросы нейросетей Jarvis — всегда через VPN
    aiServer: '',
    ruDirect: true, // российские сайты — напрямую, мимо VPN
    proxyOwned: false, // системный прокси включён нами (чтобы убрать после сбоя)
  },
  jarvis: {
    provider: 'anthropic',
    models: {}, // провайдер -> выбранная модель
    customBase: '', // Base URL своего OpenAI-совместимого API (провайдер custom)
    imageProvider: 'openai',
    imageModels: {},
    address: 'сэр',
    hotkey: 'Ctrl+Alt+J', // слушать сразу, без слова «Джарвис»
    detailHotkey: 'PageDown', // «подробнее»: окно слева (активна 2 минуты после ответа)
    wakeWord: true,
    silenceMs: 1300, // пауза, после которой фраза считается законченной
    mic: '', // deviceId микрофона для Jarvis; пусто — системный вход по умолчанию
    confirmDangerous: true,
    overlay: true,
    speak: true,
    whisper: { model: 'large-v3-turbo-q5_0', build: 'auto', language: 'auto' },
    phrases: { enabled: true, dir: '' }, // папка с готовыми репликами (mp3/wav), имя файла = текст фразы
    tts: {
      engine: 'piper', // piper | clone | windows | openai | elevenlabs | gemini
      voiceRu: 'ru_RU-denis-medium',
      voiceEn: 'en_GB-jarvis-high', // голос J.A.R.V.I.S. (Piper, английский)
      windowsVoiceRu: '',
      windowsVoiceEn: '',
      openaiVoice: 'onyx',
      elevenVoice: '',
      geminiVoice: 'Charon', // голоса Gemini: 6 мужских и 6 женских
      geminiModel: 'gemini-3.8-flash-tts',
      rate: 1.0,
    },
  },
};

let current = null;
const listeners = new Set();
// Версия формата настроек — для однократных миграций старых settings.json.
const SCHEMA = 1;

// На выходе: дожимаем запись настроек на диск сразу (запись и так мгновенная, см. update).
function flush() {
  if (!current) return;
  try { store.writeJSON(file(), current); } catch (e) { console.error('Настройки не записаны:', e.message); }
}

function file() {
  return store.dataPath('settings.json');
}

// Глубокое слияние: новые ключи из DEFAULTS появляются и у старых настроек.
function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = k in base ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

function load() {
  const raw = store.readJSON(file(), {});
  const stored = raw && typeof raw === 'object' ? raw : {};
  // До схемы 1 секреты из менеджеров паролей сохранялись по умолчанию: там, где в старом файле
  // стоит false, это был дефолт, а не осознанный выбор, — закрываем у всех.
  if (!stored.schema) {
    stored.clipboard = { ...(stored.clipboard || {}), respectPrivate: true };
    stored.schema = SCHEMA;
  }
  current = merge(DEFAULTS, stored);
  return current;
}

function get() {
  return current || load();
}

function commit(next, prev) {
  current = next;
  // Сбой записи не должен оставлять программу в половинчатом состоянии: настройки применяются
  // в памяти, слушатели уведомляются, запись повторится при следующем изменении.
  try { store.writeJSON(file(), current); } catch (e) { console.error('Настройки не записаны:', e.message); }
  for (const fn of listeners) {
    try { fn(current, prev); } catch (e) { console.error('settings listener:', e); }
  }
  return current;
}

function update(patch) {
  const prev = get();
  return commit(merge(prev, patch), prev);
}

// Заменить указанные разделы целиком, без глубокого слияния. Нужно для карт вроде
// battery.lastKnown, где удалённый ключ при обычном update() оставался бы в памяти и на диске.
function replace(patch) {
  const prev = get();
  const p = patch && typeof patch === 'object' ? patch : {};
  return commit({ ...prev, ...p }, prev);
}

function onChange(fn) {
  listeners.add(fn);
}

module.exports = { DEFAULTS, load, get, update, replace, onChange, merge, flush };
