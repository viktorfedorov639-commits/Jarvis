// Схема app:// — отдаёт интерфейс, представления модулей и офлайн-модели Vosk.
// Нужна, чтобы Web Worker распознавания мог загрузить модель через fetch.
const { app, protocol } = require('electron');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.gz': 'application/gzip',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

// Дополнительные папки с файлами (картинки и озвучка Jarvis): app://local/<name>/<file>.
const dirs = {};
function setDir(name, dir) {
  dirs[name] = dir;
}

function registerScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  }]);
}

function modelsDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(SRC, '..', 'models');
}

// Возвращает путь к файлу, только если он внутри разрешённого корня.
function safeJoin(root, rel) {
  const full = path.normalize(path.join(root, rel));
  return full.startsWith(root + path.sep) ? full : null;
}

function resolve(urlPath) {
  const parts = urlPath.split('/').filter(Boolean);
  const [top, ...rest] = parts;
  const rel = rest.join('/');
  if (top === 'renderer') return safeJoin(path.join(SRC, 'renderer'), rel);
  if (top === 'modules' && /^[a-z]+\/view[\w-]*\.(js|css)$/.test(rel)) return safeJoin(path.join(SRC, 'modules'), rel);
  if (top === 'vendor' && rel === 'vosk.js') {
    return path.join(SRC, '..', 'node_modules', 'vosk-browser', 'dist', 'vosk.js');
  }
  if (top === 'models' && /^vosk-(ru|en)\.tar\.gz$/.test(rel)) return path.join(modelsDir(), rel);
  if (top === 'clipimg' && /^[\w-]+\.png$/.test(rel)) return safeJoin(clipImageDir, rel);
  if (dirs[top] && /^[\w-]+\.(png|wav|mp3)$/.test(rel)) return safeJoin(dirs[top], rel);
  return null;
}

let clipImageDir = '';
function setClipImageDir(dir) {
  clipImageDir = dir;
}

function handle() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const file = resolve(decodeURIComponent(url.pathname));
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const data = await fs.promises.readFile(file);
      const type = MIME[path.extname(file)] || 'application/octet-stream';
      return new Response(data, { headers: { 'content-type': type, 'content-length': String(data.length) } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

module.exports = { registerScheme, handle, setClipImageDir, setDir };
