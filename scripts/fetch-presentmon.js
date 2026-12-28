// Скачивает PresentMon (Intel, MIT) — отдельный инструмент для измерения FPS.
// Файл кладётся в resources/presentmon/PresentMon.exe и попадает в сборку как extraResources.
// Запуск: npm run presentmon (нужен интернет; повторный запуск использует готовый файл).
const fs = require('fs');
const https = require('https');
const path = require('path');

const VERSION = '2.6.0';
const exe = 'PresentMon-2.6.0-x64.exe';
const url = `https://github.com/GameTechDev/PresentMon/releases/download/v${VERSION}/${exe}`;
const dir = path.join(__dirname, '..', 'resources', 'presentmon');
const target = path.join(dir, 'PresentMon.exe');
const expected = 980320; // размер официального x64-файла v2.6.0

function get(u, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('слишком много перенаправлений'));
    https.get(u, { headers: { 'User-Agent': 'DeskPilot-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).toString(), redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} для ${u}`));
      }
      resolve(res);
    }).on('error', reject);
  });
}

(async () => {
  try {
    if (fs.existsSync(target) && fs.statSync(target).size === expected) {
      console.log(`PresentMon уже на месте: ${target}`);
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
    console.log(`Скачиваю PresentMon ${VERSION} (MIT, Intel)…`);
    const res = await get(url);
    const tmp = target + '.part';
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
      res.on('error', reject);
    });
    const size = fs.statSync(tmp).size;
    if (size !== expected) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`неверный размер: ${size} вместо ${expected}. Скачайте вручную: ${url}`);
    }
    fs.renameSync(tmp, target);
    console.log(`Готово: ${target}`);
    console.log('PresentMon — MIT, Intel GameTechDev: https://github.com/GameTechDev/PresentMon');
  } catch (e) {
    console.error('Не удалось получить PresentMon:', e.message);
    console.error('FPS будет недоступен, остальной монитор продолжит работать.');
    console.error(`Скачайте ${url} и положите как ${target}`);
    process.exitCode = 1;
  }
})();
