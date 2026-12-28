// Категории программ по умолчанию (по имени exe). Пользователь может переопределить.
const CATEGORIES = {
  browser: { name: 'Браузеры', color: '#4f8cff' },
  dev: { name: 'Разработка', color: '#22c39a' },
  communication: { name: 'Общение', color: '#b46cff' },
  office: { name: 'Документы', color: '#ffb547' },
  design: { name: 'Дизайн', color: '#ff6fa8' },
  media: { name: 'Медиа', color: '#ff7a59' },
  games: { name: 'Игры', color: '#e2483d' },
  system: { name: 'Система', color: '#8a93a6' },
  other: { name: 'Прочее', color: '#5d6577' },
};

const DEFAULT_MAP = {
  browser: ['chrome', 'msedge', 'firefox', 'opera', 'brave', 'browser', 'vivaldi', 'iexplore', 'arc', 'zen'],
  dev: ['code', 'cursor', 'devenv', 'idea64', 'pycharm64', 'webstorm64', 'rider64', 'clion64', 'windowsterminal',
    'cmd', 'powershell', 'pwsh', 'wt', 'mintty', 'sublime_text', 'notepad++', 'android studio', 'studio64', 'claude',
    'postman', 'dbeaver', 'githubdesktop'],
  communication: ['telegram', 'discord', 'slack', 'teams', 'ms-teams', 'zoom', 'skype', 'whatsapp', 'outlook',
    'thunderbird', 'viber', 'signal'],
  office: ['winword', 'excel', 'powerpnt', 'onenote', 'acrobat', 'acrord32', 'obsidian', 'notion', 'notepad',
    'soffice', 'swriter', 'scalc', 'wps', 'sumatrapdf', 'foxitpdfreader'],
  design: ['photoshop', 'illustrator', 'figma', 'blender', 'gimp', 'inkscape', 'krita', 'afterfx', 'premiere',
    'resolve', 'paint.net', 'mspaint'],
  media: ['spotify', 'vlc', 'mpc-hc64', 'mpc-be64', 'potplayermini64', 'music.ui', 'video.ui', 'wmplayer',
    'aimp', 'foobar2000', 'yandexmusic', 'obs64'],
  games: ['steam', 'steamwebhelper', 'epicgameslauncher', 'battle.net', 'riotclientservices', 'galaxyclient'],
  system: ['explorer', 'taskmgr', 'systemsettings', 'applicationframehost', 'mmc', 'regedit', 'control',
    'searchhost', 'shellexperiencehost', 'lockapp', 'deskpilot', 'electron'],
};

const lookup = new Map();
for (const [cat, list] of Object.entries(DEFAULT_MAP)) for (const exe of list) lookup.set(exe, cat);

// exe — имя файла в нижнем регистре ("chrome.exe"), path — полный путь (для игр из Steam и т.п.).
function categorize(exe, path, userMap = {}) {
  if (userMap[exe]) return userMap[exe];
  const base = exe.replace(/\.exe$/, '');
  if (lookup.has(base)) return lookup.get(base);
  const p = (path || '').toLowerCase();
  if (p.includes('\\steamapps\\') || p.includes('\\epic games\\') || p.includes('\\games\\')) return 'games';
  if (p.includes('\\windows\\system32\\')) return 'system';
  return 'other';
}

module.exports = { CATEGORIES, categorize };
