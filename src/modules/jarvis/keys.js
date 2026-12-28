// Ключи API нейросетей: шифруются средствами Windows (DPAPI через safeStorage).
// В интерфейс уходят только маски, сами ключи остаются в главном процессе.
const { safeStorage } = require('electron');

let store = null;
let data = {};

const file = () => store.dataPath('jarvis', 'keys.json');

function init(s) {
  store = s;
  data = store.readJSON(file(), {});
}

function get(id) {
  const v = data[id];
  if (!v) return '';
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(v, 'base64')) : '';
  } catch {
    return '';
  }
}

function set(id, key) {
  const k = String(key || '').trim();
  if (!/^[\x21-\x7e]{0,400}$/.test(k)) throw new Error('Ключ содержит недопустимые символы');
  if (!k) delete data[id];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Шифрование Windows недоступно — ключ не сохранён');
    data[id] = safeStorage.encryptString(k).toString('base64');
  }
  store.writeJSON(file(), data);
  return masks();
}

function mask(k) {
  return k.length <= 8 ? '••••' : `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

function masks() {
  const out = {};
  for (const id of Object.keys(data)) {
    const k = get(id);
    if (k) out[id] = mask(k);
  }
  return out;
}

module.exports = { init, get, set, masks };
