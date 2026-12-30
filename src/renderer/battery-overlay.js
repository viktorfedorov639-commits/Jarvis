// Окно «Заряд устройств» в правом нижнем углу.
const ICON = { mouse: '🖱', keyboard: '⌨', headphones: '🎧', gamepad: '🎮', other: '🔋' };
const color = (p, charging, full) => (full ? '#22c39a' : charging ? '#4c8dff' : p == null ? '#8a93a6' : p <= 15 ? '#ef5b52' : p <= 30 ? '#ffb547' : '#22c39a');

window.api.on('battery:overlay', (list) => {
  const root = document.getElementById('list');
  root.replaceChildren();
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = 'Нет устройств с известным зарядом';
    root.append(e);
    return;
  }
  for (const d of list) {
    const row = document.createElement('div');
    row.className = 'row';
    const ic = document.createElement('div');
    ic.className = 'ic';
    ic.textContent = ICON[d.kind] || ICON.other;
    const mid = document.createElement('div');
    mid.className = 'mid';
    const n = document.createElement('div');
    n.className = 'n';
    const note = d.charging ? ' · заряжается' : d.full ? ' · заряжено'
      : d.asleep ? ' · спит' + (d.lastLevel != null ? `, было ${d.lastLevel}%` : ', заряд неизвестен')
        : d.connected === false ? ' · не в сети' + (d.lastLevel != null ? `, было ${d.lastLevel}%` : '')
          : d.source === 'manual' ? ' · примерно' : '';
    n.textContent = d.name + note;
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    fill.style.width = (d.level ?? 0) + '%';
    fill.style.background = color(d.level, d.charging, d.full);
    bar.append(fill);
    mid.append(n, bar);
    const p = document.createElement('div');
    p.className = 'p';
    p.style.color = color(d.level, d.charging, d.full);
    p.textContent = d.level == null ? '—' : (d.charging ? '⚡' : '') + d.level + '%';
    row.append(ic, mid, p);
    root.append(row);
  }
});
