// Действия Jarvis в системе: PowerShell (в т.ч. от администратора), запуск программ и ссылок,
// мультимедиа и громкость, ввод текста, буфер обмена, напоминания, картинки.
const { execFile } = require('child_process');
const { shell, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Команды, которые меняют или удаляют что-то в системе — их Jarvis сначала подтверждает голосом.
const DANGER_RE = new RegExp([
  '\\bRemove-Item\\b', '\\b(rm|del|erase|rd|rmdir|ri)\\s', 'Format-Volume', '\\bformat\\s+[a-z]:', 'diskpart', 'Clear-Disk', 'Initialize-Disk',
  'Stop-Computer', 'Restart-Computer', '\\bshutdown\\b', '\\blogoff\\b', 'Remove-ItemProperty', 'Set-ItemProperty', 'New-ItemProperty',
  '\\breg(\\.exe)?\\s+(add|delete|import|restore)', 'bcdedit', 'Set-ExecutionPolicy', 'Stop-Process', '\\bkill\\b', 'taskkill', 'Stop-Service',
  'Set-Service', '\\bsc(\\.exe)?\\s+(delete|stop|config)', 'Uninstall-', 'Remove-Appx', 'Disable-', 'Clear-RecycleBin', 'Move-Item', 'Rename-Item',
  'Set-Content', 'Add-Content', 'Out-File', '(^|[^-=2])>\\s*(?!\\$null)[^&\\s]', 'cipher\\s+/w', 'vssadmin', 'wevtutil\\s+cl', 'netsh', 'Set-MpPreference',
  'Add-MpPreference', 'Invoke-Expression', '\\biex\\b', 'RunAs', 'icacls', 'takeown', 'Remove-LocalUser', '\\bnet\\s+user', 'Set-NetFirewall',
  'New-NetFirewall', 'Remove-Net', 'schtasks\\s+/(create|delete)', 'Register-ScheduledTask', 'Unregister-', 'Reset-', 'Clear-Content',
  // Сеть (скачать и запустить, отправить файл наружу), запись файлов в обход командлетов, запуск чужого кода.
  'Invoke-WebRequest', 'Invoke-RestMethod', '\\b(iwr|irm|curl|wget)(\\.exe)?\\b', 'WebClient', 'HttpClient', 'Download(File|String|Data)', 'Upload(File|String|Data)',
  'Start-BitsTransfer', 'bitsadmin', 'certutil', '\\[(System\\.)?Reflection', '\\[scriptblock\\]', 'Add-Type',
  // .NET: чтение (Exists, ReadAllText, GetFiles, Path, Dns) безопасно; запись, удаление, сокеты и веб-запросы — нет.
  '\\[(System\\.)?IO\\.(File|Directory|FileInfo|DirectoryInfo)\\]::(?!(Exists|ReadAll\\w*|ReadLines|GetFiles|GetDirectories|Enumerate\\w*|Get\\w*Time\\w*|GetAttributes)\\b)',
  'IO\\.(Stream|File)(Writer|Stream)', 'Net\\.Sockets', 'Net\\.(Http)?WebRequest', 'Net\\.Mail', 'FromBase64String',
  'Copy-Item', 'New-Item', '\\b(ni|cp|copy|cpi|mv|move|mi|ren|ac)\\s', 'Expand-Archive', 'Compress-Archive', 'Export-', 'Tee-Object', 'Start-Process', '\\b(saps|start)\\s',
  'Invoke-Command', 'Invoke-Item', '\\b(icm|ii)\\s', 'EncodedCommand', '-enc\\b', 'mshta', 'rundll32', 'regsvr32', 'wscript', 'cscript', '\\bcmd(\\.exe)?\\s', 'New-Service',
  'Set-Clipboard', 'New-Object\\s+-Com', '(^|[;|{(]\\s*)[&.]\\s+[\\$\'"(.\\\\\\w]', '(^|[;|{(]\\s*)&\\s*[\\$\'"(]',
  '`', '\\b(mkdir|md|robocopy|xcopy|spps|clip|ssh|scp|sftp|ftp|nc|ncat|telnet|winget|choco|scoop|msiexec)(\\.exe)?\\b', '\\bsc(\\.exe)?\\s+(?!query\\b|qc\\b)',
  '(Start|Restart|Suspend|Resume)-Service', '(Enter|New|Invoke)-PSSession', 'New-PSDrive', '\\bnet\\s+use\\b', 'Install-', 'Invoke-(Wmi|Cim)Method',
  '\\.(Terminate|Delete|Kill)\\(', '\\b(powershell|pwsh)(\\.exe)?\\b', 'Set-(Acl|Date|TimeZone|DnsClient\\w*|NetIP\\w*)', 'Rename-Computer', 'Clear-EventLog', 'Send-MailMessage',
].join('|'), 'im');

// Белый список: без голосового подтверждения выполняются только чтение, вычисления и вывод.
// Незнакомая команда (или метод .NET) считается опасной — Jarvis спросит голосом. DANGER_RE
// остаётся второй линией защиты от известных «плохих» шаблонов вроде Remove-Item и Out-File.
const SAFE_COMMANDS = new Set([
  // файлы и папки — только чтение
  'get-childitem', 'gci', 'ls', 'dir', 'get-content', 'gc', 'cat', 'type', 'select-string', 'sls',
  'get-item', 'gi', 'get-itemproperty', 'gp', 'test-path', 'get-filehash', 'get-acl', 'resolve-path',
  'get-psdrive', 'gv', 'get-volume', 'get-disk', 'gd', 'get-partition', 'get-physicaldisk',
  // процессы, службы, железо
  'get-process', 'gps', 'ps', 'get-service', 'gsv', 'get-ciminstance', 'gcim', 'get-wmiobject', 'gwmi',
  'get-computerinfo', 'get-battery', 'get-uptime', 'get-pnpdevice', 'get-hotfix', 'get-counter',
  'get-eventlog', 'get-winevent', 'get-scheduledtask', 'get-mpcomputerstatus', 'get-appxpackage',
  'get-package', 'get-installedmodule', 'get-module', 'get-localuser', 'get-localgroup',
  'get-printer', 'get-smbshare', 'get-variable', 'get-history', 'get-alias', 'get-command', 'gcm',
  'get-help', 'help', 'get-member', 'gm', 'get-host', 'get-culture', 'get-timezone',
  'get-winsystemlocale', 'get-location', 'pwd', 'gl', 'get-date', 'get-random', 'get-clipboard',
  // сеть — только чтение состояния
  'get-netadapter', 'get-netadapterstatistics', 'get-netipaddress', 'get-netipconfiguration',
  'get-netroute', 'get-nettcpconnection', 'get-netfirewallprofile', 'get-netfirewallrule',
  'get-dnsclient', 'get-dnsclientcache', 'get-dnsclientserveraddress', 'test-connection',
  'test-netconnection', 'resolve-dnsname',
  // конвейер, форматирование и вывод
  'select-object', 'select', 'where-object', 'where', '?', '%', 'sort-object', 'sort', 'group-object', 'group',
  'measure-object', 'measure', 'foreach-object', 'foreach', 'format-table', 'ft', 'format-list', 'fl',
  'format-wide', 'fw', 'format-custom', 'fc', 'out-string', 'out-host', 'out-null', 'out-default',
  'convertto-json', 'convertfrom-json', 'convertto-csv', 'convertfrom-csv', 'convertto-html',
  'write-output', 'write-host', 'echo', 'write-verbose', 'write-warning', 'start-sleep', 'sleep',
  // ключевые слова и внешние программы только для чтения
  'if', 'else', 'elseif', 'try', 'catch', 'finally', 'for', 'while', 'do', 'switch', 'throw', 'return',
  'break', 'continue', 'ipconfig', 'systeminfo', 'hostname', 'whoami', 'tasklist', 'ping', 'nslookup',
  'tracert', 'arp', 'getmac', 'set', 'ver',
]);

// Методы .NET, которые ничего не меняют (вызов любого другого метода требует подтверждения).
const SAFE_METHODS = new Set([
  'tostring', 'trim', 'trimstart', 'trimend', 'tolower', 'toupper', 'substring', 'padleft', 'padright',
  'adddays', 'addhours', 'addminutes', 'addseconds', 'addmilliseconds', 'addmonths', 'addyears',
  'replace', 'split', 'indexof', 'lastindexof', 'startswith', 'endswith', 'contains', 'concat',
]);

// Статические вызовы [Тип]::Член: только известные типы и только читающие члены.
const SAFE_TYPES = new Set([
  'math', 'datetime', 'datetimeoffset', 'environment', 'system.environment', 'console', 'system.console',
  'io.path', 'system.io.path', 'io.file', 'system.io.file', 'io.directory', 'system.io.directory',
  'system.net.dns', 'net.dns', 'system.diagnostics.process', 'int', 'int32', 'int64', 'double', 'decimal',
  'string', 'boolean', 'timespan', 'convert', 'system.convert', 'guid', 'system.guid',
]);
const SAFE_MEMBERS = new Set([
  'round', 'floor', 'ceiling', 'abs', 'min', 'max', 'now', 'utcnow', 'today', 'machinename', 'username',
  'userdomainname', 'osversion', 'outputencoding', 'getprocesses', 'gethostname', 'gettemppath',
  'getfilename', 'getfileextension', 'getfilenamewithoutextension', 'getfullpath', 'combine',
  'getcurrentdirectory', 'readalltext', 'readalllines', 'readallbytes', 'readlines', 'exists',
  'getfiles', 'getdirectories', 'enumeratefiles', 'enumeratedirectories', 'parse', 'tryparse',
  'newguid', 'empty',
]);

// Команда — первый токен после начала строки, ; | ( { } = && или пробела в начале.
const CMD_RE = /(?:^|[;|\n({}=&])\s*([A-Za-z?%][\w?-]*)/g;
// Экранирование/подстановки: обфускация в обход списка команд.
const BAD_SCRIPT_RE = /`|\b(Invoke-Expression|iex)\b/i;

function safeScript(script) {
  const src = String(script || '');
  if (!src.trim()) return false;
  if (BAD_SCRIPT_RE.test(src)) return false;
  // Методы вида $obj.Method(...) — только из белого списка.
  for (const m of src.matchAll(/\.([A-Za-z_]\w*)\s*\(/g)) {
    if (!SAFE_METHODS.has(m[1].toLowerCase())) return false;
  }
  // Статические вызовы [Тип]::Член(...) — только известные типы и читающие члены.
  for (const m of src.matchAll(/\[([\w.]+)\]::([A-Za-z_]\w*)/g)) {
    const type = m[1].toLowerCase();
    if (!SAFE_TYPES.has(type) || !SAFE_MEMBERS.has(m[2].toLowerCase())) return false;
  }
  // Строки в кавычках не выполняются — из них команду не извлекаем.
  const plain = src.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
  for (const m of plain.matchAll(CMD_RE)) {
    // «имя=» — ключ хэш-таблицы (@{n="MB";e={...}}), а не команда.
    if (/^\s*=/.test(plain.slice(m.index + m[0].length, m.index + m[0].length + 8))) continue;
    if (!SAFE_COMMANDS.has(m[1].toLowerCase())) return false;
  }
  return true;
}

function isDangerous(a) {
  if (!a || a.type !== 'powershell') return false;
  if (a.dangerous || a.admin) return true;
  const script = String(a.script || '');
  if (!script.trim()) return false; // пустой сценарий ничего не делает
  return DANGER_RE.test(script) || !safeScript(script);
}

const MEDIA_KEYS = { mute: 173, volume_down: 174, volume_up: 175, next: 176, prev: 177, stop: 178, play_pause: 179 };
const OUT_LIMIT = 4000;

function describe(a) {
  if (a.description) return String(a.description);
  if (a.type === 'powershell') return 'выполнить команду: ' + String(a.script || '').slice(0, 120);
  if (a.type === 'freefall') return 'Freefall: ' + String(a.text || '').slice(0, 120);
  if (a.type === 'wmc') return 'Windows-MCP: ' + String(a.tool || '');
  return a.type;
}

function clip(s) {
  const t = String(s || '').trim();
  return t.length > OUT_LIMIT ? t.slice(0, OUT_LIMIT) + `\n…(обрезано, всего ${t.length} символов)` : t;
}

function encode(script) {
  return Buffer.from('[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";' + script, 'utf16le').toString('base64');
}

function powershell(script, timeout = 60000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(script)],
      { windowsHide: true, timeout, maxBuffer: 4 << 20 },
      (err, out, stderr) => {
        const text = clip([out, stderr].filter(Boolean).join('\n'));
        if (err && err.killed) resolve({ ok: false, output: text + '\nПревышено время выполнения (60 с)' });
        else resolve({ ok: !err, output: text || (err ? err.message : 'Готово, вывода нет') });
      });
  });
}

// От администратора: Windows покажет окно UAC, вывод собираем через временный файл.
async function powershellAdmin(script, tmpDir) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const id = Date.now().toString(36);
  const ps1 = path.join(tmpDir, `admin-${id}.ps1`);
  const out = path.join(tmpDir, `admin-${id}.txt`);
  const q = (s) => "'" + s.replace(/'/g, "''") + "'";
  fs.writeFileSync(ps1, '﻿' + `try { & {\n${script}\n} *>&1 | Out-String -Width 200 | Set-Content -Encoding UTF8 -LiteralPath ${q(out)} } catch { $_ | Out-String | Set-Content -Encoding UTF8 -LiteralPath ${q(out)} }`, 'utf8');
  const launcher = `try { Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${q('"' + ps1 + '"')}; 'ok' } catch { 'cancel' }`;
  const r = await powershell(launcher, 10 * 60000);
  let output = '';
  try { output = fs.readFileSync(out, 'utf8').replace(/^﻿/, ''); } catch { /* нет вывода */ }
  fs.rmSync(ps1, { force: true });
  fs.rmSync(out, { force: true });
  if (/cancel/.test(r.output)) return { ok: false, output: 'Запуск от администратора отменён в окне UAC' };
  return { ok: true, output: clip(output) || 'Готово, вывода нет' };
}

async function open(target) {
  const t = String(target || '').trim();
  if (!t) throw new Error('Не указано, что открыть');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(mailto|ms-settings|steam):/i.test(t)) {
    await shell.openExternal(t);
    return 'Открыто: ' + t;
  }
  const full = t.replace(/%([^%]+)%/g, (_, v) => process.env[v] || '');
  if (fs.existsSync(full)) {
    const err = await shell.openPath(full);
    if (err) throw new Error(err);
    return 'Открыто: ' + full;
  }
  // Имя программы: start найдёт её по App Paths и PATH.
  const r = await powershell(`Start-Process ${"'" + t.replace(/'/g, "''") + "'"}`);
  if (!r.ok) throw new Error('Не удалось запустить «' + t + '»: ' + r.output.slice(0, 200));
  return 'Запущено: ' + t;
}

async function media(key, times = 1) {
  const code = MEDIA_KEYS[key];
  if (!code) throw new Error('Неизвестная клавиша: ' + key);
  const n = Math.max(1, Math.min(50, Number(times) || 1));
  await powershell(`$w=New-Object -ComObject WScript.Shell; 1..${n} | % { $w.SendKeys([char]${code}) }`);
  return 'Готово';
}

function systemInfo() {
  const mem = (b) => (b / 1024 ** 3).toFixed(1) + ' ГБ';
  return [
    `Компьютер: ${os.hostname()}, пользователь ${os.userInfo().username}`,
    `Windows ${os.release()}, ${os.arch()}`,
    `Процессор: ${os.cpus()[0]?.model} (${os.cpus().length} потоков)`,
    `Память: свободно ${mem(os.freemem())} из ${mem(os.totalmem())}`,
    `Работает без перезагрузки: ${(os.uptime() / 3600).toFixed(1)} ч`,
  ].join('\n');
}

// Действия агента: меняют экран — после них Jarvis сам делает свежий снимок для нейросети.
const AGENT = new Set(['screen', 'click', 'scroll', 'key', 'wait', 'focus_window', 'windows', 'freefall', 'wmc',
  'ui_tree', 'ui_click', 'ui_settext', 'ui_focus']);
// Из них по пикселям (после них нужен свежий снимок экрана); ui_* смотрят через дерево элементов.
const PIXEL = new Set(['screen', 'click', 'scroll', 'key', 'wait', 'focus_window', 'windows']);

// env: { ctx, reminders: {add, list, remove}, image(prompt), tmpDir, wt: {wiki, news, live}, agent: {capture, toScreen}, freefall, winmcp, sleep(ms) }
// Возвращает { ok, text, report } — report: результат нужно показать нейросети для ответа.
async function run(a, env) {
  try {
    switch (a.type) {
      case 'reminder_add': {
        const r = env.reminders.add(a);
        return { ok: true, text: `Напоминание создано (${r.id}): «${r.text}» — ${r.when}` };
      }
      case 'reminder_list': {
        const list = env.reminders.list();
        return { ok: true, report: true, text: list.length ? list.map((r) => `${r.id}: «${r.text}» — ${r.when}`).join('\n') : 'Активных напоминаний нет' };
      }
      case 'reminder_delete':
        env.reminders.remove(a.id);
        return { ok: true, text: 'Напоминание удалено' };
      case 'powershell': {
        const r = a.admin ? await powershellAdmin(String(a.script || ''), env.tmpDir) : await powershell(String(a.script || ''));
        return { ok: r.ok, report: true, text: r.output };
      }
      case 'open':
        return { ok: true, text: await open(a.target) };
      case 'media':
        return { ok: true, text: await media(a.key, a.times) };
      case 'type_text':
        await env.ctx.winhelper.typeText(String(a.text || ''));
        return { ok: true, text: 'Текст напечатан' };
      case 'clipboard_read':
        return { ok: true, report: true, text: clip(await clipboard.readText()) || 'Буфер обмена пуст' };
      case 'clipboard_write':
        await clipboard.writeText(String(a.text || ''));
        return { ok: true, text: 'Скопировано в буфер обмена' };
      case 'system_info':
        return { ok: true, report: true, text: systemInfo() };
      case 'wt_vehicle': {
        const id = a.id || env.wt.wiki.search(String(a.query || ''), {}, 1)[0]?.id;
        if (!id) return { ok: false, report: true, text: `Техника «${a.query}» не найдена в вики. Попробуй wt_find с другим написанием (латиницей, как в игре).` };
        const others = a.id ? [] : env.wt.wiki.search(String(a.query || ''), {}, 6).slice(1);
        const card = await env.wt.wiki.card(id);
        return { ok: true, report: true, text: card + (others.length ? `\n\nПохожие: ${others.map((o) => `${o.name} (${o.id})`).join(', ')}` : '') };
      }
      case 'wt_find': {
        const list = env.wt.wiki.search(String(a.query || ''), a, Math.min(40, Number(a.limit) || 25));
        const fmt = (u) => `${u.name} | ${u.id} | ${u.nation || '?'} | ${u.kind || '?'} | ранг ${u.rank || '?'} | БР ${u.br ? u.br.map((x) => x ?? '—').join('/') : '?'} | ${u.role || ''}${u.status ? ' | ' + u.status : ''}`;
        const st = env.wt.wiki.stats();
        const note = st.cached < st.all * 0.9 ? `\n(Внимание: локальная база вики собрана не полностью — ${st.cached} из ${st.all || '?'}; фильтры по БР/нации видят только изученную технику.)` : '';
        return { ok: true, report: true, text: (list.length ? 'название | id | нация | тип | ранг | БР АБ/РБ/СБ | роль\n' + list.map(fmt).join('\n') : 'Ничего не найдено') + note };
      }
      case 'wt_news': {
        const list = await env.wt.news.find(String(a.query || ''), { lang: a.lang === 'en' ? 'en' : 'ru', pages: Math.min(10, Number(a.pages) || 5) });
        return { ok: true, report: true, text: list.length ? list.map((n) => `${n.date} — ${n.title}\n${n.summary}\n${n.url}`).join('\n\n') : 'Подходящих новостей не нашлось' };
      }
      case 'wt_patches': {
        const list = await env.wt.patches.latest(Number(a.n) || 3);
        return { ok: true, report: true, text: list.map((p) => `${p.date} — ${p.title}${p.version ? ' (версия ' + p.version + ')' : ''}\n${p.url}`).join('\n\n') };
      }
      case 'wt_article':
        return { ok: true, report: true, text: await env.wt.news.article(a.url) };
      // Данные самой игры (датамайн): полные ТТХ как в рентгене.
      case 'wt_weapon': {
        const veh = a.vehicle ? (env.wt.wiki.search(String(a.vehicle), {}, 1)[0]?.id || String(a.vehicle)) : '';
        return { ok: true, report: true, text: await env.wt.datamine.weapon(String(a.query || ''), veh) };
      }
      case 'wt_xray': {
        const id = a.id || env.wt.wiki.search(String(a.query || ''), {}, 1)[0]?.id;
        if (!id) return { ok: false, report: true, text: `Техника «${a.query}» не найдена. Попробуй wt_find или точный id.` };
        const sections = ['all', 'armor', 'mobility', 'crew', 'modules', 'weapons', 'sensors'];
        return { ok: true, report: true, text: await env.wt.datamine.xray(id, sections.includes(a.section) ? a.section : 'all') };
      }
      case 'wt_battles': {
        const m = env.ctx.module?.('battles');
        if (!m) return { ok: false, report: true, text: 'Модуль «Журнал боёв» выключен в настройках DeskPilot' };
        return { ok: true, report: true, text: m.api.jarvis({ period: a.period, vehicle: a.vehicle }) };
      }
      case 'hardware': {
        const m = env.ctx.module?.('hwmon');
        if (!m) return { ok: false, report: true, text: 'Модуль «Монитор железа» выключен в настройках DeskPilot' };
        if (a.show) m.api.toggleOverlay();
        return { ok: true, report: true, text: await m.api.jarvis() };
      }
      case 'wt_live':
        return { ok: true, report: true, text: await env.wt.live.snapshot() };
      case 'phone': {
        const ph = env.ctx.module?.('phone');
        if (!ph) return { ok: false, report: true, text: 'Модуль «Телефон» выключен в настройках DeskPilot' };
        ph.api.sendText(String(a.text || ''));
        return { ok: true, text: ph.api.overview().enabled ? 'Текст отправлен на страницу телефона' : 'Текст сохранён; включите обмен по Wi-Fi в разделе «Телефон», чтобы телефон его получил' };
      }
      case 'battery': {
        const bat = env.ctx.module?.('battery');
        if (!bat) return { ok: false, report: true, text: 'Модуль «Заряд устройств» выключен в настройках DeskPilot' };
        return { ok: true, report: true, text: await bat.api.jarvis({ show: a.show !== false }) };
      }
      case 'music': {
        const music = env.ctx.module?.('music');
        if (!music) return { ok: false, report: true, text: 'Модуль «Музыка» выключен в настройках DeskPilot' };
        return { ok: true, report: true, text: await music.api.jarvis({ cmd: a.cmd, query: a.query, value: a.value }) };
      }
      case 'vpn': {
        const vpn = env.ctx.module?.('vpn');
        if (!vpn) return { ok: false, report: true, text: 'Модуль VPN выключен в настройках DeskPilot' };
        return { ok: true, report: true, text: await vpn.api.jarvis({ on: a.on, server: a.server }) };
      }
      // ---- агент: экран, мышь, клавиатура, окна ----
      case 'screen': {
        const shot = await env.agent.capture();
        return { ok: true, report: true, shot, text: `Снимок экрана приложен (${shot.width}×${shot.height}). Координаты для click/scroll: x и y от 0 до 1000 по этому снимку.` };
      }
      case 'click': {
        const p = env.agent.toScreen(a.x, a.y);
        const button = ['right', 'middle'].includes(a.button) ? a.button : 'left';
        await env.ctx.winhelper.click(p.x, p.y, button, !!a.double);
        return { ok: true, report: true, text: `${a.double ? 'Двойной клик' : 'Клик'} (${button}) в точке ${Math.round(a.x)},${Math.round(a.y)}${a.target ? ' — ' + a.target : ''}` };
      }
      case 'scroll': {
        const p = env.agent.toScreen(a.x ?? 500, a.y ?? 500);
        const n = Math.max(-20, Math.min(20, Math.round(Number(a.amount) || -3)));
        await env.ctx.winhelper.scroll(p.x, p.y, n);
        return { ok: true, report: true, text: `Прокрутка на ${n}` };
      }
      case 'key':
        await env.ctx.winhelper.keys(String(a.keys || ''));
        return { ok: true, report: true, text: 'Нажато: ' + a.keys };
      case 'wait': {
        const s = Math.max(0.5, Math.min(30, Number(a.seconds) || 2));
        const done = await env.sleep(s * 1000);
        return { ok: done, report: true, text: done ? `Подождал ${s} с` : 'Ожидание прервано' };
      }
      case 'focus_window': {
        const title = await env.ctx.winhelper.activate(String(a.title || ''));
        return { ok: !!title, report: true, text: title ? `Окно на переднем плане: «${title}»` : `Окно с «${a.title}» в заголовке не найдено` };
      }
      case 'windows': {
        const list = await env.ctx.winhelper.windows();
        return { ok: true, report: true, text: 'Открытые окна:\n' + (Array.isArray(list) ? list.join('\n') : String(list)) };
      }
      // ---- агент: приложение через UI Automation (текстовое дерево, без снимков экрана) ----
      case 'ui_tree': {
        const tree = await env.ctx.winhelper.uiTree({ title: a.title, hwnd: a.hwnd, depth: a.depth, max: a.max });
        return { ok: true, report: true, text: String(tree) };
      }
      case 'ui_click': {
        const how = await env.ctx.winhelper.uiClick({ index: a.index, title: a.title, name: a.name, role: a.role, aid: a.aid, nth: a.nth, button: a.button, double: !!a.double });
        return { ok: true, report: true, text: String(how) };
      }
      case 'ui_settext': {
        const how = await env.ctx.winhelper.uiSetText({ index: a.index, title: a.title, name: a.name, role: a.role, aid: a.aid, nth: a.nth, text: String(a.text ?? '') });
        return { ok: true, report: true, text: String(how) };
      }
      case 'ui_focus': {
        const how = await env.ctx.winhelper.uiFocus({ index: a.index, title: a.title, name: a.name, role: a.role, aid: a.aid, nth: a.nth });
        return { ok: true, report: true, text: String(how) };
      }
      // ---- Windows-MCP: UI Automation без снимков экрана ----
      case 'wmc':
        return { report: true, ...(await env.winmcp.callTool(a.tool, a.args || {})) };
      // ---- агент Freefall: задача внутри одной программы ----
      case 'freefall':
        return { report: true, ...(await env.freefall.runTask(a)) };
      case 'image': {
        const img = await env.image(String(a.prompt || ''));
        return { ok: true, text: 'Картинка готова', image: img };
      }
      default:
        return { ok: false, report: true, text: 'Неизвестное действие: ' + a.type };
    }
  } catch (e) {
    return { ok: false, report: true, text: 'Ошибка: ' + (e.message || e) };
  }
}

module.exports = { DANGER_RE, AGENT, PIXEL, isDangerous, describe, run, powershell, systemInfo };
