// Анализ установленных программ: что большое, что давно не запускалось, что типовой предустановленный софт.
// Чистая логика (без Electron): на вход — сырые записи из реестра + карта последних запусков из UserAssist.
const DAY = 86400000;

// Системное: не предлагаем к удалению (рантаймы, компоненты Windows, драйверы).
const SYSTEM_RE = /(microsoft (visual c\+\+|\.net|edge(?!.*webview)|windows (sdk|defender|update))|redistributable|vc_redist|vulkan run|directx|webview2 runtime|nvidia (graphics driver|cuda)|intel\W.{0,25}driver|realtek|amd software: adrenalin|microsoft gameinput)/i;

// Типовой предустановленный софт: только пометка «проверьте», не автоматическое удаление.
const BLOAT = [
  [/wildtangent|wild tangent/i, 'игровые демо WildTangent — типовой предустановленный мусор'],
  [/candy crush|bubble witch|royal revolt/i, 'казуальная игра-плитка Windows — обычно не нужна'],
  [/tiktok|booking\.com|snapchat|instagram|pinterest/i, 'плитка-ссылка на сервис — не программа'],
  [/mcafee (webadvisor|livesafe|security|personal security)/i, 'пробный антивирус McAfee, чаще всего предустановлен'],
  [/dropbox .{0,20}(installer|promo)/i, 'промо-установщик Dropbox'],
  [/xbox game speech window|xbox game bar plugin/i, 'компонент Xbox, нужен только при стриминге с Xbox'],
];

// InstallDate из реестра: yyyyMMdd, yyyy-MM-dd или ISO.
function normDate(s) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(s || '').trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

// Publisher, которым лучше не советовать ничего (своё мнение у пользователя может отличаться).
const CAUTION_PUBLISHERS = /(nvidia|intel|amd|realtek|dolby|asus|lenovo|hp inc\.|dell|acer|msi|sony|samsung)/i;

// entries: [{ name, version, publisher, installDate, sizeKb, location, uninstall, system }]
// lastRun: { '<dirname lower>' -> ts } из UserAssist (каталог exe → время последнего запуска).
// appRuns: { '<normalized app id>' -> ts } из UserAssist (UWP-приложения вида microsoft.windowsfeedbackhub).
// folderMtime: { '<location lower>' -> ts } — самый свежий mtime в папке установки (кап по файлам — снаружи).
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '');

function analyze(entries, { lastRun = {}, appRuns = {}, folderMtime = {}, now = Date.now(), minSizeMB = 50, idleDays = 60, limit = 100 } = {}) {
  const out = [];
  let scanned = 0;
  let skipped = 0;
  for (const e of entries || []) {
    if (!e || !e.name) continue;
    scanned++;
    const system = !!e.system || SYSTEM_RE.test(e.name) || SYSTEM_RE.test(e.publisher || '');
    if (system) { skipped++; continue; }
    const size = Number(e.sizeKb) > 0 ? e.sizeKb * 1024 : null;
    const bloat = [];
    for (const [re, why] of BLOAT) if (re.test(e.name) || re.test(e.publisher || '')) bloat.push(why);
    const big = size != null && size >= minSizeMB * 1024 * 1024;

    const reasons = [...bloat];
    let used = null;
    const loc = String(e.location || '').trim();
    if (loc) {
      const dirKey = loc.toLowerCase().replace(/[/\\]+$/, '');
      used = Math.max(lastRun[dirKey] || 0, folderMtime[dirKey] || 0) || null;
      // UserAssist иногда хранит путь к exe — ищем по родительской папке.
      if (!used) {
        for (const [k, ts] of Object.entries(lastRun)) {
          if (dirKey && (k === dirKey || k.startsWith(dirKey + '\\') || dirKey.startsWith(k + '\\'))) { used = Math.max(used || 0, ts); }
        }
      }
    }
    // UWP-приложения: UserAssist знает их по пакету, а не по папке — ищем по имени.
    if (!used) {
      const pn = norm(e.name);
      if (pn.length >= 5) {
        for (const [k, ts] of Object.entries(appRuns)) {
          if (k.includes(pn) || pn.includes(k)) { used = Math.max(used || 0, ts); break; }
        }
      }
    }
    const idle = used ? Math.floor((now - used) / DAY) : null;
    if (idle != null && idle >= idleDays) reasons.push(`не запускалась ~${Math.round(idle / 30)} мес.`);
    if (big) reasons.push(`занимает ${(size / 1024 ** 3).toFixed(1)} ГБ`);

    // В подборку попадает только то, по чему есть сигнал: bloat, давно не used или большая.
    if (!reasons.length) { skipped++; continue; }
    out.push({
      name: e.name,
      version: e.version || '',
      publisher: e.publisher || '',
      location: loc,
      size,
      installed: normDate(e.installDate),
      used,
      idleDays: idle,
      caution: CAUTION_PUBLISHERS.test(e.publisher || '') && !bloat.length,
      reasons,
      uninstall: e.uninstall || '',
    });
  }
  out.sort((a, b) => (b.reasons.length - a.reasons.length) || ((b.size || 0) - (a.size || 0)));
  return { programs: out.slice(0, limit), scanned, skipped };
}

module.exports = { analyze, normDate, SYSTEM_RE, BLOAT };
