// Монитор железа — чистые функции: разбор nvidia-smi, загрузка процессора по счётчикам, предупреждения.

const GPU_QUERY = 'name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,clocks.gr,fan.speed';

// Строка CSV nvidia-smi (noheader,nounits) → объект; «[N/A]» → null.
// Дополнительные поля (память/загрузка памяти/температура памяти) — если драйвер их отдаёт.
function parseGpu(line) {
  const c = String(line || '').split(',').map((x) => x.trim());
  if (c.length < 5) return null;
  const n = (x) => (x === undefined || /n\/a|not supported/i.test(x) || x === '' ? null : Number(x));
  const g = {
    name: c[0], util: n(c[1]), temp: n(c[2]), memUsed: n(c[3]), memTotal: n(c[4]),
    power: n(c[5]), clock: n(c[6]), fan: n(c[7]),
  };
  // Дополнительные поля добавляем только если драйвер их прислал: старые тесты ждут ровно 8 полей.
  if (c.length > 8) { g.memClock = n(c[8]); g.memUtil = n(c[9]); g.memTemp = n(c[10]); }
  return g;
}

// Загрузка процессора между двумя снимками os.cpus(), %.
function cpuLoad(prev, now) {
  if (!prev || !now || prev.length !== now.length) return null;
  let idle = 0;
  let total = 0;
  now.forEach((c, i) => {
    const p = prev[i].times;
    const t = c.times;
    const dt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.idle - p.idle) + (t.irq - p.irq);
    total += dt;
    idle += t.idle - p.idle;
  });
  return total > 0 ? Math.round((1 - idle / total) * 100) : null;
}

// Предупреждение один раз за «эпизод»: снова — когда значение опустится ниже порога на 5.
function alertStep(state, key, value, limit) {
  if (value == null || !limit) return { alert: false, state };
  const on = state[key];
  if (!on && value >= limit) return { alert: true, state: { ...state, [key]: true } };
  if (on && value < limit - 5) return { alert: false, state: { ...state, [key]: false } };
  return { alert: false, state };
}

module.exports = { GPU_QUERY, parseGpu, cpuLoad, alertStep };
