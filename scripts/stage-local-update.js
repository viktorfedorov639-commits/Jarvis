// Стадирование свежей сборки для локального автообновления установленной копии.
// Вызывается хуком postbuild в package.json после `npm run build`.
// Копирует dist\win-unpacked\resources\app.asar в %LOCALAPPDATA%\DeskPilot\updates\app.asar (+ stamp.json).
// Любая установленная копия (Programs\DeskPilot или portable) подхватит его на следующем запуске через src/main/updater-local.js.
const fs = require('fs');
const path = require('path');

const src = 'dist/win-unpacked/resources/app.asar';
const base = path.join(process.env.LOCALAPPDATA || '.', 'DeskPilot', 'updates');

if (!fs.existsSync(src)) {
  console.log('[stage-local-update] ' + src + ' not found — nothing to stage (dev build/skip)');
  process.exit(0);
}

try {
  fs.mkdirSync(base, { recursive: true });
  fs.copyFileSync(src, path.join(base, 'app.asar'));
  const info = fs.statSync(src);
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  fs.writeFileSync(
    path.join(base, 'stamp.json'),
    JSON.stringify({ version: pkg.version || '1.0.0', builtAt: info.mtimeMs, platform: 'win-unpacked', stagedAt: Date.now() }, null, 1),
    'utf8'
  );
  console.log('[stage-local-update] staged -> ' + path.join(base, 'app.asar'));
} catch (e) {
  console.error('[stage-local-update] failed: ' + e.message);
  process.exit(0); // хук не должен ломать сборку
}