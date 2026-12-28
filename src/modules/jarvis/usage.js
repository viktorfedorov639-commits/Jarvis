// Учёт токенов Jarvis по дням и моделям (jarvis/usage.json) и оценка в рублях.
// Считаем по usage из ответов API (вход + выход, включая токены размышлений), храним ~2 месяца.
const KEEP_DAYS = 62;
const RATE_RUB_PER_M = 1; // ₽ за 1 млн токенов — для оценки стоимости

const FIELDS = ['prompt', 'completion', 'total', 'cacheHit', 'cacheMiss', 'reasoning', 'searches', 'fetches'];

let store = null;
let file = null;
let writer = null;
let data = { days: {} };
let last = null;

const num = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : 0; };
const empty = () => ({ requests: 0, ...Object.fromEntries(FIELDS.map((k) => [k, 0])), noUsage: 0 });
const pad = (x) => String(x).padStart(2, '0');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

// usage из ответа API → единый вид. null — провайдер не вернул usage (некоторые шлюзы).
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const prompt = num(raw.prompt_tokens ?? raw.input_tokens);
  const completion = num(raw.completion_tokens ?? raw.output_tokens);
  const total = num(raw.total_tokens) || prompt + completion;
  if (!total && !prompt && !completion) return null;
  const cacheHit = num(raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_input_tokens ?? raw.input_tokens_details?.cached_tokens);
  const cacheMiss = raw.prompt_cache_miss_tokens !== undefined ? num(raw.prompt_cache_miss_tokens) : Math.max(0, prompt - cacheHit);
  const reasoning = num(raw.completion_tokens_details?.reasoning_tokens ?? raw.output_tokens_details?.thinking_tokens ?? raw.reasoning_tokens);
  const st = raw.server_tool_use && typeof raw.server_tool_use === 'object' ? raw.server_tool_use : {};
  const searches = num(st.web_search_requests ?? raw.web_search_requests) + num(st.tool_search);
  const fetches = num(st.web_fetch_requests ?? raw.web_fetch_requests) + num(st.tool_fetch);
  return { prompt, completion, total, cacheHit, cacheMiss, reasoning, searches, fetches };
}

function fixEntry(e) {
  const src = e && typeof e === 'object' ? e : {};
  const out = empty();
  out.requests = num(src.requests);
  out.noUsage = num(src.noUsage);
  for (const k of FIELDS) out[k] = num(src[k]);
  out.models = {};
  for (const [mk, mv] of Object.entries(src.models && typeof src.models === 'object' ? src.models : {})) {
    const m = empty();
    m.requests = num(mv?.requests);
    m.noUsage = num(mv?.noUsage);
    for (const k of FIELDS) m[k] = num(mv?.[k]);
    delete m.models;
    out.models[mk] = m;
  }
  return out;
}

function prune(now = Date.now()) {
  const cutoff = dayKey(new Date(now - KEEP_DAYS * 86400000));
  for (const k of Object.keys(data.days)) if (k < cutoff) delete data.days[k];
}

function init(s) {
  store = s;
  file = store.dataPath('jarvis', 'usage.json');
  const raw = store.readJSON(file, {});
  data = { days: {} };
  for (const [k, v] of Object.entries(raw?.days || {})) if (/^\d{4}-\d{2}-\d{2}$/.test(k)) data.days[k] = fixEntry(v);
  last = raw?.last && typeof raw.last === 'object' ? raw.last : null;
  writer = store.debouncedWriter(file, () => data, 1000);
  prune();
}

// Запись одного ответа нейросети. raw — блок usage из ответа API (или null).
function record(provider, model, raw, at = Date.now()) {
  if (!data || !data.days) data = { days: {} };
  const key = dayKey(new Date(at));
  const day = data.days[key] || (data.days[key] = { ...empty(), models: {} });
  const u = normalize(raw);
  const mkey = `${provider || '?'}/${model || '?'}`;
  const slot = day.models[mkey] || (day.models[mkey] = empty());
  for (const target of [day, slot]) {
    target.requests++;
    if (!u) { target.noUsage++; continue; }
    for (const k of FIELDS) target[k] += u[k];
  }
  last = { at, provider: provider || '', model: model || '', ...(u || { noUsage: true }) };
  prune(at);
  writer?.schedule();
  return last;
}

const addTo = (acc, e) => { for (const k of ['requests', ...FIELDS, 'noUsage']) acc[k] += num(e?.[k]); };
const withRub = (t) => ({ ...t, rub: Number((t.total / 1e6 * RATE_RUB_PER_M).toFixed(6)) });

// Итоги: сегодня, с начала месяца, за всё хранимое время + последний запрос.
function summary(now = Date.now()) {
  const d = new Date(now);
  const todayKey = dayKey(d);
  const monKey = monthKey(d);
  const today = empty();
  const month = empty();
  const total = empty();
  for (const [k, e] of Object.entries(data?.days || {})) {
    addTo(total, e);
    if (k === todayKey) addTo(today, e);
    if (k.startsWith(monKey)) addTo(month, e);
  }
  return {
    today: withRub(today),
    month: withRub(month),
    total: withRub(total),
    last,
    rate: RATE_RUB_PER_M,
    days: KEEP_DAYS,
  };
}

function flush() {
  writer?.flush();
}

module.exports = { init, record, summary, flush, normalize, RATE_RUB_PER_M, KEEP_DAYS };
