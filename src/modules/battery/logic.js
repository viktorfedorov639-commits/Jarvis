// Заряд устройств: чистая логика (без Electron). Bluetooth/HID — реальный процент от устройства;
// устройства без поддержки — оценка по времени с последней зарядки (ручной режим).
const LAST_KEEP_MS = 30 * 86400000; // последнее известное значение храним 30 дней
// HID-устройство без свежего чтения (спит или приёмник выдернут) не должно неделями
// рисовать старое число как текущий заряд: отсутствующий приёмник показываем 15 минут
// как «не в сети», а у спящего оставляем только текст «последнее значение N% (время)».
const ABSENT_KEEP_MS = 15 * 60 * 1000;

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

// Источник — HID/вендорский протокол (не Windows Bluetooth): для него старое значение
// нельзя показывать как живой процент. BLE GATT по ключу 'btle:' ведёт себя как Bluetooth.
function isHidSource(source, key) {
  return /^hid:/i.test(key || '') || /HID/i.test(source || '');
}

// Старые ключи Attack Shark без стабильного id приёмника (hid:1D57:FA60, hid:1D57:FA60:50C5352F):
// текущий формат — hid:1D57:<PID>:d:<8 hex>. Такие записи — призраки в lastKnown.
function isLegacyKey(key) {
  const k = String(key || '');
  if (!/^hid:1D57:/i.test(k)) return false;
  return !/^hid:1D57:[0-9A-F]{4}:d:[0-9A-F]{8}$/i.test(k);
}

// Объединяет найденные Bluetooth/HID-устройства, последние известные значения и ручные.
// Возвращает [{ key, name, kind, level, charging, full, asleep, connected, source, lastSeen, lastLevel, stale }].
// level — только живое чтение этого опроса; для спящего/пропавшего HID level=null,
// а прежнее значение лежит в lastLevel/lastSeen для подписи «последнее значение N%».
function merge(bt, manual, now = Date.now(), lastKnown = {}) {
  const out = [];
  const seen = new Set();
  const known = lastKnown || {};
  for (const d of bt || []) {
    const key = deviceKey(d);
    if (!key) continue;
    seen.add(key);
    const k = known[key];
    const cur = d.level ?? d.battery ?? null;
    const fresh = cur != null;
    const hid = isHidSource(d.source, key);
    const hist = !fresh && k && k.level != null && now - Number(k.at || 0) <= LAST_KEEP_MS;
    out.push({
      key,
      name: d.name || k?.name || 'Устройство',
      kind: d.kind || k?.kind || 'other',
      level: fresh ? Number(cur) : null,
      charging: fresh && !!d.charging,
      full: fresh && !!d.full,
      asleep: fresh ? !!d.asleep : (hid ? true : !!d.asleep),
      connected: d.connected !== false,
      source: d.source || k?.source || 'bluetooth',
      detail: d.detail || k?.detail || '',
      lastLevel: hist ? k.level : undefined,
      lastSeen: hist ? k.at : undefined,
      stale: hist ? true : undefined,
    });
  }
  // Устройство не ответило (спит/выключено): для Bluetooth показываем последнее значение,
  // для HID — только если устройство ещё недавно было на связи, и без живого процента.
  for (const [key, d] of Object.entries(known)) {
    if (seen.has(key) || !d || d.level == null) continue;
    if (isLegacyKey(key)) continue;
    const age = now - Number(d.at || 0);
    if (age > LAST_KEEP_MS) continue;
    const hid = isHidSource(d.source, key);
    if (hid) {
      if (age > ABSENT_KEEP_MS) continue;
      out.push({
        key, name: d.name || 'Устройство', kind: d.kind || 'other', level: null,
        charging: false, full: false, asleep: false, connected: false,
        source: d.source || 'bluetooth', detail: d.detail || '',
        lastLevel: d.level, lastSeen: d.at, stale: true,
      });
      continue;
    }
    out.push({
      key, name: d.name || 'Устройство', kind: d.kind || 'other', level: d.level,
      charging: false, full: false, asleep: true, connected: false,
      source: d.source || 'bluetooth', detail: d.detail || '',
      lastLevel: d.level, lastSeen: d.at, stale: true,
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
    out[d.key] = { name: d.name, kind: d.kind, level: d.level, charging: false, full: false, source: d.source, detail: d.detail || '', at: now };
  }
  return out;
}

module.exports = { estimate, checkAlert, alertText, merge, remember, deviceKey, isHidSource, isLegacyKey, KIND, LAST_KEEP_MS, ABSENT_KEEP_MS };
