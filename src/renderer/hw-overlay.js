// Окно «Игровой ПК» поверх игры: FPS, видеокарта, процессор, ОЗУ.
const color = (v, warn, bad) => (v == null ? '#8a93a6' : v >= bad ? '#ef5b52' : v >= warn ? '#ffb547' : '#22c39a');

function row(k, v, c, title, cls) {
  const r = document.createElement('div');
  r.className = 'row';
  const a = document.createElement('span');
  a.className = 'k';
  a.textContent = k;
  const b = document.createElement('span');
  b.className = 'v' + (cls ? ' ' + cls : '');
  b.textContent = v;
  if (c) b.style.color = c;
  if (title) b.title = title;
  r.append(a, b);
  return r;
}

window.api.on('hwmon:overlay', (s) => {
  const g = s.gpu;
  const ram = Math.round((s.ramUsed / s.ramTotal) * 100);
  const f = s.fps;
  const rows = [];
  // Счётчик FPS показываем всегда: без данных — прочерк, чтобы было видно, что он есть.
  if (f) rows.push(row('FPS', `${f.live ?? f.avg}${f.low1 != null ? ` · 1% ${f.low1}` : ''}`, color(f.live ?? f.avg, 45, 30), '', 'fps'));
  else rows.push(row('FPS', /access|denied|admin|прав/i.test(s.fpsError || '') ? 'нужны права' : 'нет данных', '#ffb547', s.fpsError || '', 'fps'));
  if (s.game) rows.push(row('Игра', s.game.name || s.game.exe));
  if (g) {
    rows.push(row('Видеокарта', `${g.util ?? '—'}%`, color(g.util, 90, 99)));
    rows.push(row('Температура', `${g.temp ?? '—'}°C`, color(g.temp, 75, 83)));
    if (g.memUsed != null && g.memTotal) rows.push(row('Видеопамять', `${(g.memUsed / 1024).toFixed(1)}/${(g.memTotal / 1024).toFixed(0)} ГБ`, color((g.memUsed / g.memTotal) * 100, 85, 95)));
  } else rows.push(row('Видеокарта', 'нет данных'));
  rows.push(row('Процессор', `${s.cpu ?? '—'}%${s.cpuTemp ? ` · ${s.cpuTemp}°C` : ''}`, color(s.cpu, 85, 97)));
  rows.push(row('ОЗУ', `${ram}%`, color(ram, 85, 93)));
  document.getElementById('c').replaceChildren(...rows);
});
