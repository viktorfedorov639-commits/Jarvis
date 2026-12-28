// Доступ телефона к обмену: 6-значный PIN → долговременный ключ устройства (cookie).
// Защита от подбора: после 10 неверных PIN подряд вход блокируется на 10 минут.
const crypto = require('crypto');

const MAX_FAILS = 10;
const MAX_DEVICES = 20; // каждый вход добавляет устройство — старые вытесняются
const addDevice = (list, d) => [...(list || []), d].slice(-MAX_DEVICES);
const LOCK_MS = 10 * 60000;

function newPin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function newKey() {
  return crypto.randomBytes(24).toString('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// state: { pin, devices: [{ key, name, added }], fails, lockedUntil }
function tryPin(state, pin, name, now = Date.now()) {
  // Пустой PIN в настройках (правка файла вручную) не должен пускать кого угодно: без PIN вход закрыт.
  if (!state.pin) return { ok: false, error: 'PIN не задан — создайте новый в разделе «Телефон»' };
  if (state.lockedUntil && now < state.lockedUntil) return { ok: false, error: 'Слишком много попыток — подождите 10 минут' };
  if (!safeEqual(String(pin || '').trim(), state.pin)) {
    state.fails = (state.fails || 0) + 1;
    if (state.fails >= MAX_FAILS) {
      state.lockedUntil = now + LOCK_MS;
      state.fails = 0;
    }
    return { ok: false, error: 'Неверный PIN' };
  }
  state.fails = 0;
  const key = newKey();
  state.devices = addDevice(state.devices, { key, name: String(name || 'Телефон').slice(0, 60), added: now });
  return { ok: true, key };
}

// Вход по QR-коду: в коде — секретный ключ сопряжения (виден только на экране ПК).
function pairByQr(state, qrKey, name, now = Date.now()) {
  if (!state.qrKey || !safeEqual(String(qrKey || ''), state.qrKey)) return { ok: false, error: 'QR-код устарел — отсканируйте новый с экрана DeskPilot' };
  const key = newKey();
  state.devices = addDevice(state.devices, { key, name: String(name || 'Телефон').slice(0, 60), added: now });
  return { ok: true, key };
}

function deviceFor(state, key) {
  return (state.devices || []).find((d) => safeEqual(d.key, key)) || null;
}

// Ключ из cookie «dp=…».
function keyFromCookie(header) {
  const m = String(header || '').match(/(?:^|;\s*)dp=([0-9a-f]{48})(?:\s*;|\s*$)/);
  return m ? m[1] : '';
}

module.exports = { newPin, newKey, tryPin, pairByQr, deviceFor, keyFromCookie, MAX_FAILS };
