// Заряд устройств: чистая логика (без Electron). Bluetooth/HID — реальный процент от устройства;
// устройства без поддержки — оценка по времени с последней зарядки (ручной режим).
const LAST_KEEP_MS = 30 * 86400000; // последнее известное значение храним 30 дней

// Примерный остаток для ручного устройства: линейно от 100% в момент зарядки до 0% через lifeDays.
function estimate(dev, now = Date.now()) {
  if (!dev.chargedAt || !(dev.lifeDays > 0)) return null;
  const used = (now - dev.chargedAt) / (dev.lifeDays * 86400000);
  return Math.max(0, Math.min(100, Math.round(100 * (1 - used))));
}

// Нужно ли напомнить: ниже порога и ещё не напоминали в этом цикле разряда.
// Флаг сбрасывается, когда заряд поднялся выше порога + 5% или устройство поставили на зарядку.
function checkAlert(dev, level, threshold) {
  if (level == null || !dev.notify) return { alert: false, warned: !!dev.warned };
  if (dev.charging || dev.full) return { alert: false, warned: false }; // заряжается — напоминание не нужно
  if (dev.asleep || dev.connected === false) return { alert: false, warned: !!dev.warned }; // спит: не будим
  if (level > threshold + 5) return { alert: false, warned: false };
  if (level <= threshold && !dev.warned) return { alert: true, warned: true };
  return { alert: false, warned: !!dev.warned };
}

const KIND = { mouse: 'Мышь', keyboard: 'Клавиатура', headphones: 'Наушники', gamepad: 'Геймпад', other: 'Устройство' };

function alertText(dev, level, address = 'сэр') {
  const what = dev.name || KIND[dev.kind] || 'Устройство';
  return `${address}, ${what}: заряд ${level}%. Пора подзарядить.`;
}

function deviceKey(d) {
  return d.key || (d.id ? 'bt:' + d.id : '');
}

// Объединяет найденные Bluetooth/HID-устройства, последние известные значения и ручные.
// Возвращает [{ key, name, kind, level, charging, full, asleep, connected, source, lastSeen }].
function merge(bt, manual, now = Date.now(), lastKnown = {}) {
  const out = [];
  const seen = new Set();
  for (const d of bt || []) {
    const key = deviceKey(d);
    if (!key) continue;
    seen.add(key);
    out.push({
      key,
      name: d.name || 'Устройство',
      kind: d.kind || 'other',
      level: d.level ?? d.battery ?? null,
      charging: !!d.charging,
      full: !!d.full,
      asleep: !!d.asleep,
      connected: d.connected !== false,
      source: d.source || 'bluetooth',
      detail: d.detail || '',
    });
  }
  // Устройство не ответило (спит/выключено), но заряд недавно знали — показываем последнее значение.
  for (const [key, d] of Object.entries(lastKnown || {})) {
    if (seen.has(key) || !d || d.level == null) continue;
    if (now - Number(d.at || 0) > LAST_KEEP_MS) continue;
    out.push({
      key, name: d.name || 'Устройство', kind: d.kind || 'other', level: d.level,
      charging: false, full: !!d.full, asleep: true, connected: false,
      source: d.source || 'bluetooth', detail: d.detail || '', lastSeen: d.at,
    });
  }
  for (const m of manual || []) {
    out.push({
      key: 'm:' + m.id, name: m.name, kind: m.kind, level: estimate(m, now),
      charging: false, full: false, asleep: false, connected: true, source: 'manual',
      chargedAt: m.chargedAt, lifeDays: m.lifeDays,
    });
  }
  return out;
}

// Что запомнить для спящих устройств: только свежие реальные показания Bluetooth/HID.
function remember(devices, now = Date.now()) {
  const out = {};
  for (const d of devices || []) {
    if (d.source === 'manual' || d.level == null || d.asleep) continue;
    out[d.key] = { name: d.name, kind: d.kind, level: d.level, charging: !!d.charging, full: !!d.full, source: d.source, detail: d.detail || '', at: now };
  }
  return out;
}

module.exports = { estimate, checkAlert, alertText, merge, remember, KIND, LAST_KEEP_MS };
