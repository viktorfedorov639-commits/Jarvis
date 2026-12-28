// Окно «Сеть» поверх игры: скорость приёма/отдачи и пинг до интернета.
const color = (v, warn, bad) => (v == null ? '#8a93a6' : v >= bad ? '#ef5b52' : v >= warn ? '#ffb547' : '#22c39a');

function fmtSpeed(bytesPerSec) {
  const v = Number(bytesPerSec);
  if (!Number.isFinite(v) || v <= 0) return '0 КБ/с';
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(v >= 10 * 1024 ** 2 ? 0 : 1)} МБ/с`;
  return `${Math.max(1, Math.round(v / 1024))} КБ/с`;
}

function row(k, v, c) {
  const r = document.createElement('div');
  r.className = 'row';
  const a = document.createElement('span');
  a.className = 'k';
  a.textContent = k;
  const b = document.createElement('span');
  b.className = 'v';
  b.textContent = v;
  if (c) b.style.color = c;
  r.append(a, b);
  return r;
}

window.api.on('hwmon:net', (n) => {
  const ping = n?.ping;
  document.getElementById('c').replaceChildren(
    row('Сеть', '↓ ' + fmtSpeed(n?.down), '#22c39a'),
    row('Отдача', '↑ ' + fmtSpeed(n?.up), '#4aa8ff'),
    row('Пинг', ping == null ? '—' : `${ping} мс`, color(ping, 60, 100)));
});
