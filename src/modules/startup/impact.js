// Оценка влияния программы на скорость загрузки Windows (эвристика, без замеров).
const fs = require('fs');

const HEAVY = ['teams', 'onedrive', 'steam', 'discord', 'epicgameslauncher', 'creative cloud', 'adobe', 'spotify',
  'skype', 'dropbox', 'googledrivesync', 'googledrive', 'icloud', 'geforce', 'nvidia', 'razer', 'lghub', 'icue',
  'battle.net', 'origin', 'eadesktop', 'ubisoft', 'yandex', 'opera', 'telegram', 'zoom', 'slack', 'utorrent',
  'qbittorrent', 'outlook', 'whatsapp', 'roblox', 'gaijin'];
const LIGHT = ['securityhealth', 'ctfmon', 'rtkaud', 'igfx', 'update', 'updater', 'helper', 'tray', 'agent'];

// Достаёт путь к exe из командной строки ("C:\a b\x.exe" -arg или C:\x.exe -arg).
function exeFromCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return '';
  if (s.startsWith('"')) return s.slice(1, s.indexOf('"', 1));
  const m = s.match(/^(.+?\.(exe|bat|cmd|com|lnk|vbs|ps1))(\s|$)/i);
  return m ? m[1] : s.split(' ')[0];
}

function expandEnv(p) {
  return p.replace(/%([^%]+)%/g, (_, v) => process.env[v] || `%${v}%`);
}

function estimate(item) {
  const exe = expandEnv(exeFromCommand(item.command));
  const hay = `${item.name} ${exe}`.toLowerCase();
  let size = 0;
  try {
    size = fs.statSync(exe).size;
  } catch {
    // файл недоступен — оцениваем только по имени
  }
  let score = size > 80e6 ? 3 : size > 15e6 ? 2 : 1;
  if (HEAVY.some((h) => hay.includes(h))) score = Math.max(score, 3);
  else if (LIGHT.some((h) => hay.includes(h))) score = Math.min(score, 2);
  if (item.source === 'task' && score === 3) score = 2; // задачи часто стартуют с задержкой
  const level = ['low', 'medium', 'high'][score - 1];
  const label = { low: 'Низкое', medium: 'Среднее', high: 'Высокое' }[level];
  return { level, label, exe, size, exists: size > 0 };
}

module.exports = { estimate, exeFromCommand };
