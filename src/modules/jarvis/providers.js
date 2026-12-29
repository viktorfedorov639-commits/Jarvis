// Каталог нейросетей для Jarvis: чат, список моделей, генерация картинок.
// Почти все провайдеры совместимы с OpenAI API, отдельно — Anthropic (Claude).
// Запросы идут через aifetch: если в модуле VPN включён туннель для нейросетей — через него.
const aifetch = require('../../main/aifetch');
const { randomUUID } = require('crypto');
const GIGACHAT_RQID = randomUUID();

// Ключ GigaChat сначала из настроек Jarvis, затем — из окружения запуска (ваш os.environ["API_KEY"]).
// cloud.ru: API_KEY из проекта Cloud.ru (Bearer); Сбер OAuth: API_KEY/ГIGACHAT_API_KEY тоже подойдут, если там OAuth-токен.
function envKeyFor(id) {
  if (!id || !String(id).startsWith('gigachat')) return '';
  return String(process.env.API_KEY || process.env.GIGACHAT_API_KEY || process.env.GIGACHAT_OAUTH_TOKEN || '').trim();
}

const PROVIDERS = {
  anthropic: { title: 'Claude (Anthropic)', format: 'anthropic', base: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5', keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { title: 'ChatGPT (OpenAI)', format: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-5', image: 'gpt-image-1', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { title: 'Gemini (Google)', format: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-pro', image: 'imagen-4.0-generate-001', keyUrl: 'https://aistudio.google.com/apikey' },
  gigachat: { title: 'GigaChat (Сбер)', format: 'openai', base: 'https://gigachat.devices.sberbank.ru/api/v2', model: 'GigaChat-Pro', staticModels: ['GigaChat-2-Pro', 'GigaChat-2', 'GigaChat-Pro', 'GigaChat-Plus', 'GigaChat'], keyUrl: 'https://developers.sber.ru/portal/products/gigachat-api', note: 'Ключ — OAuth-токен GigaChat (Bearer). Картинки Jarvis на GigaChat не генерирует — только текст.' },
  gigachatcloud: { title: 'GigaChat (Cloud.ru / foundation-models)', format: 'openai', base: 'https://foundation-models.api.cloud.ru/v1', model: 'GigaChat/GigaChat-4-708B-A41', staticModels: ['GigaChat/GigaChat-4-708B-A41', 'GigaChat/GigaChat-Pro', 'GigaChat/GigaChat-2-Pro', 'GigaChat/GigaChat-2', 'GigaChat/GigaChat-Plus', 'GigaChat/GigaChat'], keyUrl: 'https://console.cloud.ru/', note: 'Ключ — API-ключ проекта Cloud.ru (os.environ["API_KEY"], Bearer), не OAuth. Адрес из твоего сниппета: foundation-models.api.cloud.ru/v1.' },
  xai: { title: 'Grok (xAI)', format: 'openai', base: 'https://api.x.ai/v1', model: 'grok-4', image: 'grok-2-image', keyUrl: 'https://console.x.ai' },
  deepseek: { title: 'DeepSeek', format: 'openai', base: 'https://api.deepseek.com/v1', model: 'deepseek-flash', keyUrl: 'https://platform.deepseek.com/api_keys' },
  mistral: { title: 'Mistral', format: 'openai', base: 'https://api.mistral.ai/v1', model: 'mistral-large-latest', keyUrl: 'https://console.mistral.ai/api-keys' },
  qwen: { title: 'Qwen (Alibaba)', format: 'openai', base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-max', keyUrl: 'https://modelstudio.console.alibabacloud.com' },
  perplexity: { title: 'Perplexity (с поиском в интернете)', format: 'openai', base: 'https://api.perplexity.ai', model: 'sonar-pro', staticModels: ['sonar', 'sonar-pro', 'sonar-reasoning-pro', 'sonar-deep-research'], keyUrl: 'https://www.perplexity.ai/settings/api' },
  groq: { title: 'Groq (Llama, быстрый)', format: 'openai', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { title: 'OpenRouter (сотни моделей)', format: 'openai', base: 'https://openrouter.ai/api/v1', model: 'openrouter/auto', keyUrl: 'https://openrouter.ai/keys' },
  moonshot: { title: 'Kimi (Moonshot)', format: 'openai', base: 'https://api.moonshot.ai/v1', model: 'kimi-k2-turbo-preview', keyUrl: 'https://platform.moonshot.ai/console/api-keys' },
  // Адрес подставляет раздел «Локальный ИИ», когда модель запущена.
  deskpilot: { title: 'Локальный ИИ (DeskPilot, без интернета)', format: 'openai', base: 'http://127.0.0.1:1/v1', model: 'local', noKey: true, staticModels: ['local'], keyUrl: '' },
  // OmniRoute — свой шлюз на этом ПК: одна точка, сотни моделей, бесплатные лимиты, автопереключение.
  // Ключ необязателен (шлюз слушает только 127.0.0.1); если в OmniRoute включено REQUIRE_API_KEY — вставить ключ.
  omniroute: { title: 'OmniRoute (шлюз на этом ПК, сотни моделей)', format: 'openai', base: 'http://127.0.0.1:20128/v1', model: 'auto', optionalKey: true, keyUrl: 'http://localhost:20128/dashboard' },
  ollama: { title: 'Ollama (локально, без ключа)', format: 'openai', base: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', noKey: true, keyUrl: 'https://ollama.com/download' },
  // Свой OpenAI-совместимый API (шлюзы FunPay и т. п.): адрес и модель задаются в настройках Jarvis.
  custom: { title: 'Свой API (OpenAI-совместимый)', format: 'openai', base: '', model: '', needBase: true, keyUrl: '' },
};

const IMAGE_PROVIDERS = ['openai', 'gemini', 'xai'];
const TIMEOUT = 120000;
// Серверные инструменты DeepSeek (Chat Completions): поиск в интернете и чтение ссылок.
// Работают на deepseek-flash; в режиме размышлений поиск становится «глубоким» и тратит больше токенов.
const DEEPSEEK_WEB_TOOLS = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }];

function info(id) {
  const p = PROVIDERS[id];
  if (!p) throw new Error('Неизвестный провайдер: ' + id);
  return p;
}

function headers(id, key) {
  const p = info(id);
  if (p.format === 'anthropic') {
    return { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  }
  const h = { 'content-type': 'application/json' };
  const cred = String(key || '').trim() || envKeyFor(id);
  if (cred) h.authorization = 'Bearer ' + cred;
  if (id === 'openrouter') {
    h['HTTP-Referer'] = 'https://deskpilot.local';
    h['X-Title'] = 'DeskPilot Jarvis';
  }
  if (id === 'gigachat' || id === 'gigachatcloud') h.RqUID = GIGACHAT_RQID;
  return h;
}

async function request(url, { signal, ...opts } = {}) {
  let res;
  const limit = AbortSignal.timeout(TIMEOUT);
  try {
    res = await aifetch.fetch(url, { ...opts, signal: signal ? AbortSignal.any([signal, limit]) : limit });
  } catch (e) {
    if (signal?.aborted) throw new Error('Запрос прерван');
    throw new Error(e.name === 'TimeoutError' ? 'Нейросеть не ответила вовремя' : 'Нет связи: ' + e.message);
  }
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* не JSON */ }
  if (!res.ok) {
    const msg = body?.error?.message || body?.error || body?.message || text.slice(0, 300);
    if (res.status === 401 || res.status === 403) throw new Error('Ключ не подходит (' + res.status + '): ' + msg);
    throw new Error(`Ошибка ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return body ?? text;
}

function needKey(id, key) {
  const have = String(key || '').trim() || envKeyFor(id);
  if (!have && !info(id).noKey && !info(id).optionalKey) throw new Error(`Не указан ключ для «${info(id).title}». Добавьте его в разделе Jarvis → Нейросеть, или задайте переменную окружения API_KEY (для GigaChat).`);
  if (!String(key || '').trim() && have) return have; // сообщаем вызывающему разрешённый env-ключ
  return key;
}

// Адрес API: из настроек (свой шлюз), иначе из каталога.
function baseOf(id, base) {
  const p = info(id);
  const b = String(base ?? '').trim() || String(p.base || '').trim();
  if (!b) throw new Error(`Не указан адрес API для «${p.title}». Добавьте Base URL в разделе Jarvis → Нейросеть.`);
  if (!/^https?:\/\/[^\s]+$/i.test(b)) throw new Error('Адрес API должен начинаться с http:// или https://');
  return b.replace(/\/+$/, '');
}

// usage из ответа — в колбэк (учёт токенов); ошибки колбэка не должны ломать ответ.
function report(onUsage, info) {
  if (typeof onUsage !== 'function') return;
  try { onUsage(info); } catch { /* учёт токенов не должен мешать чату */ }
}

// Сообщение со снимком экрана ({ image: { b64, mime } }) в формате нужного API.
function withImage(msg, format) {
  if (!msg.image) return { role: msg.role, content: msg.content };
  const { b64, mime } = msg.image;
  if (format === 'anthropic') {
    return { role: msg.role, content: [{ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }, { type: 'text', text: msg.content }] };
  }
  return { role: msg.role, content: [{ type: 'text', text: msg.content }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] };
}

// messages: [{role:'user'|'assistant', content, image?}] — system передаётся отдельно.
// base — свой адрес API (для провайдера custom). onUsage({provider, model, usage}) — учёт токенов.
// webSearch: false — не объявлять серверный поиск DeepSeek (перевод, проверка связи).
// thinking: 'enabled' — оставить размышления DeepSeek включёнными (по умолчанию выключены).
async function chat(id, { key, model, system, messages: raw, maxTokens = 4000, signal, onUsage, webSearch, thinking, base }) {
  const p = info(id);
  needKey(id, key);
  const m = String(model || p.model || '').trim();
  if (!m) throw new Error(`Не указана модель для «${p.title}». Впишите её в разделе Jarvis → Нейросеть.`);
  const url = baseOf(id, base);
  const messages = raw.map((x) => withImage(x, p.format));
  if (p.format === 'anthropic') {
    const body = await request(`${url}/messages`, {
      method: 'POST',
      headers: headers(id, key),
      body: JSON.stringify({ model: m, max_tokens: maxTokens, system, messages }),
      signal,
    });
    report(onUsage, { provider: id, model: m, usage: body?.usage || null });
    return (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  }
  const payload = { model: m, messages: [{ role: 'system', content: system }, ...messages] };
  if (id === 'deepseek') {
    // V4 по умолчанию размышляет (и тратит на это выходные токены) — для голосового Jarvis отключаем.
    if (/^deepseek-(flash|v4)/i.test(m) && thinking !== 'enabled') payload.thinking = { type: 'disabled' };
    // Интернет: модель сама решает, искать ли в сети и читать ли ссылки. Только deepseek-flash без размышлений.
    if (webSearch !== false && thinking !== 'enabled' && /^deepseek-flash/i.test(m)) payload.tools = DEEPSEEK_WEB_TOOLS;
  }
  const body = await request(`${url}/chat/completions`, {
    method: 'POST',
    headers: headers(id, key),
    body: JSON.stringify(payload),
    signal,
  });
  report(onUsage, { provider: id, model: m, usage: body?.usage || null });
  const msg = body.choices?.[0]?.message;
  if (!msg) throw new Error('Пустой ответ нейросети');
  return typeof msg.content === 'string' ? msg.content : (msg.content || []).map((c) => c.text || '').join('');
}

const SKIP_MODELS = /embed|whisper|tts|audio|transcri|moderation|dall-e|image|realtime|search-preview|rerank|guard|vision-preview|ocr/i;

async function listModels(id, key, base) {
  const p = info(id);
  if (p.staticModels) return p.staticModels;
  needKey(id, key);
  const url = baseOf(id, base);
  const target = p.format === 'anthropic' ? `${url}/models?limit=100` : `${url}/models`;
  const body = await request(target, { headers: headers(id, key) });
  const list = (body.data || body.models || []).map((x) => String(x.id || x.name || '').replace(/^models\//, '')).filter(Boolean);
  return [...new Set(list.filter((x) => !SKIP_MODELS.test(x)))].sort();
}

// Возвращает Buffer с PNG/JPEG.
async function generateImage(id, { key, model, prompt, base }) {
  const p = info(id);
  if (!IMAGE_PROVIDERS.includes(id)) throw new Error(`«${p.title}» не умеет рисовать картинки`);
  needKey(id, key);
  const url = baseOf(id, base);
  const payload = { model: model || p.image, prompt, n: 1 };
  if (id === 'openai') payload.size = '1024x1024';
  else payload.response_format = 'b64_json';
  const body = await request(`${url}/images/generations`, { method: 'POST', headers: headers(id, key), body: JSON.stringify(payload) });
  const item = body.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item?.url) {
    const res = await aifetch.fetch(item.url, { signal: AbortSignal.timeout(TIMEOUT) });
    return Buffer.from(await res.arrayBuffer());
  }
  throw new Error('Нейросеть не вернула картинку');
}

// Остаток баланса официального DeepSeek: GET /user/balance (у шлюзов-посредников может не быть).
async function balance(id, { key, base } = {}) {
  if (id !== 'deepseek') return null;
  needKey(id, key);
  const root = baseOf(id, base).replace(/\/v1$/i, '');
  const body = await request(`${root}/user/balance`, { headers: headers(id, key) });
  const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : [];
  if (!infos.length) return null;
  const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  return {
    available: !!body.is_available,
    infos: infos.map((x) => ({ currency: String(x.currency || ''), total: num(x.total_balance), granted: num(x.granted_balance), toppedUp: num(x.topped_up_balance) })),
  };
}

function catalog() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({
    id, title: p.title, model: p.model, noKey: !!p.noKey, optionalKey: !!p.optionalKey, needBase: !!p.needBase, keyUrl: p.keyUrl, image: IMAGE_PROVIDERS.includes(id) ? p.image : null,
  }));
}

module.exports = { PROVIDERS, IMAGE_PROVIDERS, chat, listModels, generateImage, balance, catalog, info, DEEPSEEK_WEB_TOOLS };
