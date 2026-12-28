// Данные из текущего боя: War Thunder сам отдаёт телеметрию на http://127.0.0.1:8111 (пока идёт бой).
const API = 'http://127.0.0.1:8111/';

async function get(p) {
  try {
    const r = await fetch(API + p, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function dump(obj, limit = 45) {
  return Object.entries(obj || {})
    .filter(([k, v]) => k !== 'valid' && (typeof v === 'number' || typeof v === 'string') && v !== '')
    .slice(0, limit)
    .map(([k, v]) => `${k}: ${typeof v === 'number' ? Math.round(v * 100) / 100 : v}`)
    .join('\n');
}

async function snapshot() {
  const [state, ind, info, hud] = await Promise.all([get('state'), get('indicators'), get('map_info.json'), get('hudmsg?lastEvt=0&lastDmg=0')]);
  if (!state && !ind && !info) return 'War Thunder не отвечает: игра не запущена или вы не в бою (телеметрия 127.0.0.1:8111 доступна только в бою).';
  const out = [];
  if (info) out.push(`Карта загружена: ${info.valid ? 'да' : 'нет'}${info.grid_steps ? `, шаг сетки ${info.grid_steps.join('×')} м` : ''}`);
  if (ind && ind.valid) out.push(`Приборы (${ind.army || ind.type || 'техника'}${ind.type ? ', ' + ind.type : ''}):\n${dump(ind)}`);
  if (state && state.valid) out.push(`Состояние:\n${dump(state)}`);
  const dmg = (hud?.damage || []).slice(-10).map((d) => d.msg).filter(Boolean);
  if (dmg.length) out.push('Последние события боя:\n' + dmg.join('\n'));
  return out.join('\n\n') || 'Бой не идёт: данных телеметрии нет.';
}

module.exports = { snapshot };
