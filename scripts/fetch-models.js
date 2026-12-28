// Скачивает офлайн-модели Vosk (RU + EN) и упаковывает их в .tar.gz для vosk-browser.
// Запускается один раз перед сборкой: npm run models
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const { execFileSync } = require('child_process');

const MODELS = [
  { lang: 'ru', name: 'vosk-model-small-ru-0.22' },
  { lang: 'en', name: 'vosk-model-small-en-us-0.15' },
];
const OUT = path.join(__dirname, '..', 'models');
// Короткий временный путь: у моделей глубокая вложенность, а Windows не любит длинные пути.
const TMP = path.join(os.tmpdir(), 'deskpilot-models');
// Встроенный в Windows bsdtar (умеет и zip, и tar.gz).
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

function download(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest));
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} для ${url}`));
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      let last = 0;
      const file = fs.createWriteStream(dest);
      res.on('data', (chunk) => {
        got += chunk.length;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct >= last + 10) {
          last = pct;
          process.stdout.write(` ${pct}%`);
        }
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => { process.stdout.write('\n'); resolve(); }));
      file.on('error', reject);
    }).on('error', reject);
  });
}

async function main() {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const m of MODELS) {
    const target = path.join(OUT, `vosk-${m.lang}.tar.gz`);
    if (fs.existsSync(target)) {
      console.log(`[${m.lang}] уже есть: ${target}`);
      continue;
    }
    const zip = path.join(TMP, `${m.name}.zip`);
    if (!fs.existsSync(zip)) {
      console.log(`[${m.lang}] скачиваю ${m.name}...`);
      await download(`https://alphacephei.com/vosk/models/${m.name}.zip`, zip + '.part');
      fs.renameSync(zip + '.part', zip);
    }
    console.log(`[${m.lang}] распаковываю...`);
    execFileSync(TAR, ['-xf', zip, '-C', TMP], { stdio: 'inherit' });
    console.log(`[${m.lang}] упаковываю в tar.gz...`);
    execFileSync(TAR, ['-czf', target, '-C', TMP, m.name], { stdio: 'inherit' });
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('Готово. Модели лежат в', OUT);
}

main().catch((e) => {
  console.error('Ошибка загрузки моделей:', e.message);
  process.exit(1);
});
