// Пульт ПК для страницы телефона: состояние (процессор, память, громкость, активное окно),
// медиаклавиши, громкость, печать текста, блокировка, сон, выключение и перезагрузка с отменой.
const os = require('os');
const { execFile } = require('child_process');

const MEDIA = { play_pause: 0xB3, next: 0xB0, prev: 0xB1, stop: 0xB2 };
const POWER_DELAY = { min: 0, max: 3600, def: 30 }; // секунды до выключения/перезагрузки

let winhelper = null;
let notify = () => {};
let pending = null; // { action: 'shutdown'|'restart', at }
let pendingTimer = null;
let cpuPrev = null;

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').toString().trim().slice(0, 200)));
      else resolve(String(stdout || ''));
    });
  });
}

const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);

// Загрузка процессора между двумя вызовами (первый вызов — с начала работы системы).
function cpuPercent(now = os.cpus()) {
  const sum = now.reduce((a, c) => {
    const t = c.times;
    a.idle += t.idle;
    a.total += t.user + t.nice + t.sys + t.irq + t.idle;
    return a;
  }, { idle: 0, total: 0 });
  const prev = cpuPrev || { idle: 0, total: 0 };
  cpuPrev = sum;
  const dt = sum.total - prev.total;
  if (dt <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - (sum.idle - prev.idle) / dt))));
}

function clampDelay(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return POWER_DELAY.def;
  return Math.max(POWER_DELAY.min, Math.min(POWER_DELAY.max, n));
}

// Разбор команды со страницы: возвращает нормализованную команду или бросает ошибку с понятным текстом.
function parse(body) {
  const b = body && typeof body === 'object' ? body : {};
  const action = String(b.action || '');
  switch (action) {
    case 'media':
      if (!MEDIA[b.key]) throw new Error('Неизвестная клавиша');
      return { action, key: b.key };
    case 'volume': {
      const out = { action };
      if (b.level !== undefined) {
        const l = Math.round(Number(b.level));
        if (!Number.isFinite(l)) throw new Error('Громкость — число 0–100');
        out.level = Math.max(0, Math.min(100, l));
      }
      if (b.muted !== undefined) out.muted = !!b.muted;
      if (out.level === undefined && out.muted === undefined) throw new Error('Нечего менять');
      return out;
    }
    case 'type': {
      const text = String(b.text || '');
      if (!text) throw new Error('Пустой текст');
      if (text.length > 5000) throw new Error('Слишком длинный текст (до 5000 символов)');
      return { action, text, enter: !!b.enter };
    }
    case 'mouse_move': {
      const relative = !!b.relative;
      const x = Number(b.x);
      const y = Number(b.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Некорректные координаты');
      const limit = relative ? 2000 : 20000;
      return { action, x: Math.max(-limit, Math.min(limit, Math.round(x))), y: Math.max(-limit, Math.min(limit, Math.round(y))), relative };
    }
    case 'mouse_button': {
      if (!['left', 'right', 'middle'].includes(b.button)) throw new Error('Неизвестная кнопка мыши');
      if (typeof b.down !== 'boolean') throw new Error('Не указано состояние кнопки');
      return { action, button: b.button, down: b.down };
    }
    case 'click': {
      const x = Number(b.x);
      const y = Number(b.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 20000 || y > 20000) throw new Error('Некорректные координаты');
      if (!['left', 'right', 'middle'].includes(b.button || 'left')) throw new Error('Неизвестная кнопка мыши');
      return { action, x: Math.round(x), y: Math.round(y), button: b.button || 'left', double: !!b.double };
    }
    case 'scroll': {
      const x = Number(b.x);
      const y = Number(b.y);
      const amount = Math.round(Number(b.amount));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(amount)) throw new Error('Некорректная прокрутка');
      return { action, x: Math.round(x), y: Math.round(y), amount: Math.max(-20, Math.min(20, amount)) };
    }
    case 'wheel': {
      const amount = Math.round(Number(b.amount));
      if (!Number.isFinite(amount)) throw new Error('Некорректная прокрутка');
      return { action, amount: Math.max(-20, Math.min(20, amount)) };
    }
    case 'keys': {
      const keys = String(b.keys || '').trim();
      if (!keys || keys.length > 80 || !/^[a-z0-9+]+$/i.test(keys)) throw new Error('Некорректное сочетание клавиш');
      return { action, keys };
    }
    case 'lock':
    case 'sleep':
    case 'monitor_off':
    case 'cancel':
      return { action };
    case 'shutdown':
    case 'restart':
      return { action, delay: clampDelay(b.delay ?? POWER_DELAY.def) };
    default:
      throw new Error('Неизвестная команда');
  }
}

function clearPending() {
  pending = null;
  clearTimeout(pendingTimer);
  pendingTimer = null;
}

async function exec(cmd) {
  switch (cmd.action) {
    case 'media':
      await winhelper.mediaKey(MEDIA[cmd.key]);
      return 'Готово';
    case 'volume':
      return winhelper.setVolume({ level: cmd.level, muted: cmd.muted });
    case 'type':
      await winhelper.typeText(cmd.text + (cmd.enter ? '\n' : ''));
      return 'Напечатано';
    case 'mouse_move':
      await winhelper.moveMouse(cmd.x, cmd.y, cmd.relative);
      return null;
    case 'mouse_button':
      await winhelper.mouseButton(cmd.button, cmd.down);
      return null;
    case 'click':
      await winhelper.click(cmd.x, cmd.y, cmd.button, cmd.double);
      return null;
    case 'scroll':
      await winhelper.scroll(cmd.x, cmd.y, cmd.amount);
      return null;
    case 'wheel':
      await winhelper.wheel(cmd.amount);
      return null;
    case 'keys':
      await winhelper.keys(cmd.keys);
      return null;
    case 'lock':
      await run('rundll32.exe', ['user32.dll,LockWorkStation']);
      return 'ПК заблокирован';
    case 'monitor_off':
      // SC_MONITORPOWER = 2 (выключить). Монитор включится от мыши, клавиатуры или удалённого входа.
      await ps("Add-Type -Name M -Namespace W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern int PostMessage(int h,int m,int w,int l);'; [W.M]::PostMessage(0xFFFF,0x0112,0xF170,2) | Out-Null");
      return 'Экран выключен';
    case 'sleep':
      // Через SetSuspendState('Suspend'): rundll32 powrprof при включённой гибернации уводил бы в гибернацию.
      setTimeout(() => ps("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false) | Out-Null").catch(() => {}), 1500);
      notify('😴 Сон по команде с телефона', 'Компьютер уходит в спящий режим');
      return 'Уходит в сон';
    case 'shutdown':
    case 'restart': {
      const flag = cmd.action === 'shutdown' ? '/s' : '/r';
      await run('shutdown.exe', ['/a']).catch(() => {}); // прошлый таймер, если был
      await run('shutdown.exe', [flag, '/t', String(cmd.delay), '/c', 'DeskPilot: команда с телефона']);
      clearPending();
      pending = { action: cmd.action, at: Date.now() + cmd.delay * 1000 };
      pendingTimer = setTimeout(clearPending, cmd.delay * 1000 + 5000);
      const what = cmd.action === 'shutdown' ? 'Выключение' : 'Перезагрузка';
      notify(`⏻ ${what} по команде с телефона`, cmd.delay ? `Через ${cmd.delay} с. Отменить: кнопка на телефоне или shutdown /a` : 'Сейчас');
      return cmd.delay ? `${what} через ${cmd.delay} с` : `${what} сейчас`;
    }
    case 'cancel':
      await run('shutdown.exe', ['/a']).catch(() => {}); // нечего отменять — не ошибка
      clearPending();
      notify('⏻ Выключение отменено', 'Команда с телефона');
      return 'Отменено';
    default:
      throw new Error('Неизвестная команда');
  }
}

async function status() {
  const out = {
    cpu: cpuPercent(),
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    ramTotal: os.totalmem(),
    uptime: Math.round(os.uptime()),
    host: os.hostname(),
    pending: pending && pending.at > Date.now() ? { action: pending.action, left: Math.ceil((pending.at - Date.now()) / 1000) } : null,
    volume: null,
    window: '',
  };
  try { out.volume = await winhelper.volume(); } catch { /* нет устройства вывода */ }
  try {
    const fg = await winhelper.foreground();
    out.window = String((fg && (fg.desc || fg.title)) || '').slice(0, 120);
  } catch { /* помощник перезапускается */ }
  return out;
}

function init(opts) {
  winhelper = opts.winhelper;
  notify = opts.notify || notify;
}

module.exports = { init, parse, exec, status, cpuPercent, MEDIA, _reset: () => { clearPending(); cpuPrev = null; } };
