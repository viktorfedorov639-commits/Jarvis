// Дымовой тест интерфейса (только для разработки): DP_SMOKE=<папка> npm start
// Работает в отдельной папке данных. Обходит разделы, сохраняет скриншоты и ошибки консоли.
const fs = require('fs');
const path = require('path');

const ROUTES = ['timeline', 'clipboard', 'voice', 'habits', 'disk', 'startup', 'vpn', 'localai', 'music', 'battery', 'phone', 'jarvis', 'launcher', 'screentext', 'network', 'gamemode', 'hwmon', 'battles', 'moments', 'backup', 'updates', 'settings'];

module.exports = async function smoke(ctx, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const win = ctx.mainWindow();
  const log = [];
  for (const w of require('electron').BrowserWindow.getAllWindows()) {
    w.webContents.on('console-message', (e) => {
      log.push(`[${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
    });
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
  };

  // Тестовые данные только в изолированной папке.
  const habits = require('../src/modules/habits/main').api;
  const today = new Date();
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  habits.add({ name: 'Зарядка', emoji: '🏃', reminder: '08:00' });
  habits.add({ name: 'Читать 20 минут', emoji: '📚', color: '#22c39a' });
  const ov = habits.overview();
  for (let i = 1; i < 12; i++) habits.toggle(ov.habits[0].id, key(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
  habits.toggle(ov.habits[1].id);

  // Демо-данные таймлайна и буфера (только в изолированной папке), затем перезапуск модулей.
  const apps = [['chrome.exe', 'Google Chrome'], ['code.exe', 'Visual Studio Code'], ['telegram.exe', 'Telegram'],
    ['winword.exe', 'Microsoft Word'], ['spotify.exe', 'Spotify'], ['explorer.exe', 'Проводник']];
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const segments = [];
  for (let t = base + 8 * 3600000; t < base + 23 * 3600000; ) {
    const [exe, name] = apps[Math.floor(Math.random() * apps.length)];
    const dur = (3 + Math.random() * 40) * 60000;
    segments.push({ s: t, e: t + dur, exe, name, title: name, path: 'C:\\Apps\\' + exe });
    t += dur + (Math.random() < 0.2 ? 30 * 60000 : 0);
  }
  for (let i = 1; i < 30; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const segs = i === 0 ? segments : segments.map((s) => ({ ...s, s: s.s - i * 86400000, e: s.e - i * 86400000 - Math.random() * 600000 }));
    ctx.store.writeJSON(ctx.store.dataPath('timeline', `${key(d)}.json`), { segments: segs });
  }
  ctx.store.writeJSON(ctx.store.dataPath('clipboard', 'items.json'), { items: [
    { id: 'c1', type: 'link', text: 'https://github.com/ccoreilly/vosk-browser', hash: 'h1', ts: Date.now() - 60000, app: 'chrome' },
    { id: 'c2', type: 'text', text: 'Встреча в 15:00 — обсудить релиз DeskPilot', hash: 'h2', ts: Date.now() - 3600000, pinned: true, app: 'telegram' },
    { id: 'c3', type: 'text', text: 'npm run build && npm test', hash: 'h3', ts: Date.now() - 7200000, app: 'code', count: 3 },
  ] });
  for (const id of ['timeline', 'clipboard']) {
    const m = require(`../src/modules/${id}/main`);
    await m.stop();
    await m.start(ctx);
  }

  // Jarvis: демо-разговор и напоминание — без микрофона и без обращений к нейросетям.
  ctx.settings.update({ jarvis: { wakeWord: false } });
  const t0 = Date.now();
  ctx.store.writeJSON(ctx.store.dataPath('jarvis', 'chat.json'), [
    { ts: t0 - 120000, role: 'user', text: 'какой боевой рейтинг у Су-27 в реалистичных боях' },
    { ts: t0 - 118000, role: 'jarvis', text: 'Су-27 в реалистичных боях стоит на 12.3, сэр. Сильная сторона — энергетика и Р-27ЭР.', detail: 'Ракеты: Р-27Р/ЭР, Р-73.\nСоперники: F-15A, Mirage 2000C.' },
    { ts: t0 - 60000, role: 'user', text: 'напомни через 20 минут проверить исследование' },
    { ts: t0 - 59000, role: 'jarvis', text: 'Напомню через двадцать минут, сэр.' },
    { ts: t0 - 30000, role: 'action', text: 'показать 5 самых тяжёлых процессов → ок', detail: 'chrome  1240 МБ\naces  3100 МБ' },
  ]);
  const jarvis = require('../src/modules/jarvis/main');
  await jarvis.stop();
  await jarvis.start(ctx);
  const later = new Date(t0 + 20 * 60000);
  const loc = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}T${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}`;
  jarvis.api.addReminder('Проверить исследование F-14B', loc, 'none');
  jarvis.api.addReminder('Пить воду', loc, 'daily');

  // Голос: только загрузка моделей, без микрофона.
  const voice = require('../src/modules/voice/main').api;
  voice.preload('ru');
  voice.preload('en');

  win.show();
  await wait(8000); // таймлайн успевает записать несколько тактов
  require('../src/modules/disk/main').api.scan(path.join(__dirname, '..', 'src'));

  for (const theme of ['dark', 'light']) {
    ctx.settings.update({ theme });
    for (const r of ROUTES) {
      ctx.emit('app', 'navigate', r);
      await wait(r === 'startup' ? 12000 : r === 'disk' ? 5000 : 1500);
      await shot(`${theme}-${r}`);
      if (r === 'jarvis') {
        await win.webContents.executeJavaScript("[...document.querySelectorAll('h2')].find((x) => x.textContent === 'War Thunder').scrollIntoView()");
        await wait(800);
        await shot(`${theme}-jarvis-wt`);
      }
      if (r === 'timeline') {
        // Вчерашний день с демо-данными.
        await win.webContents.executeJavaScript("[...document.querySelectorAll('button')].find((b) => b.textContent === '◀').click()");
        await wait(1500);
        await shot(`${theme}-timeline-yesterday`);
      }
    }
  }
  // Всплывающее окно буфера обмена.
  await require('../src/modules/clipboard/main').api.showPopup();
  await wait(1000);
  const popup = require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('clip-popup'));
  try {
    if (popup) fs.writeFileSync(path.join(outDir, 'popup.png'), (await popup.webContents.capturePage()).toPNG());
  } catch (e) {
    log.push('popup capture: ' + e.message);
  }

  // Оверлей Jarvis: рамка «слушаю» и карточка с ответом.
  const jw = require('../src/modules/jarvis/windows');
  const ovw = () => require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('jarvis-overlay'));
  jw.toOverlay({ phase: 'listening', heard: 'какой боевой рейтинг у Су-27 в реалистичных боях', reply: '', image: null }, true);
  await wait(1500);
  try { fs.writeFileSync(path.join(outDir, 'jarvis-overlay-listening.png'), (await ovw().webContents.capturePage()).toPNG()); } catch (e) { log.push('overlay: ' + e.message); }
  jw.toOverlay({ phase: 'speaking', heard: 'какой боевой рейтинг у Су-27', reply: 'Двенадцать и три в реалистичных боях, сэр.', image: null }, true);
  await wait(1000);
  try { fs.writeFileSync(path.join(outDir, 'jarvis-overlay-speaking.png'), (await ovw().webContents.capturePage()).toPNG()); } catch (e) { log.push('overlay: ' + e.message); }
  // Снимок экрана для агента — при видимом оверлее (он не должен попасть в кадр).
  jw.toOverlay({ phase: 'listening', heard: 'ОВЕРЛЕЙ НЕ ДОЛЖЕН БЫТЬ НА СНИМКЕ', reply: '' }, true);
  await wait(800);
  try {
    const shot = await require('../src/modules/jarvis/agent').capture();
    fs.writeFileSync(path.join(outDir, 'agent-screen.jpg'), Buffer.from(shot.b64, 'base64'));
    log.push(`agent screen: ${shot.width}x${shot.height}, ${Math.round(shot.b64.length * 0.75 / 1024)} КБ`);
  } catch (e) {
    log.push('agent screen: ' + e.message);
  }
  jw.toOverlay({ phase: 'idle', heard: '', reply: '' }, false);
  log.push('jarvis overview: ' + JSON.stringify({ ...jarvis.api.overview(), chat: undefined, catalog: undefined }).slice(0, 1500));

  log.push('voice status: ' + JSON.stringify(voice.status()));
  // Распознавание WAV-файлов (16 кГц, моно, 16 бит): DP_SMOKE_WAV_RU / DP_SMOKE_WAV_EN.
  const voiceWin = require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('voice.html'));
  for (const lang of ['ru', 'en']) {
    const wav = process.env['DP_SMOKE_WAV_' + lang.toUpperCase()];
    if (!wav || !voiceWin) continue;
    const pcm = fs.readFileSync(wav).subarray(44);
    const samples = Array.from({ length: pcm.length / 2 }, (_, i) => +(pcm.readInt16LE(i * 2) / 32768).toFixed(4));
    const text = await voiceWin.webContents.executeJavaScript(`(async () => {
      const model = await getModel('${lang}');
      const rec = new model.KaldiRecognizer(16000);
      const out = [];
      rec.on('result', (m) => m.result.text && out.push(m.result.text));
      const data = new Float32Array(${JSON.stringify(samples)});
      for (let i = 0; i < data.length; i += 4096) rec.acceptWaveformFloat(data.slice(i, i + 4096), 16000);
      rec.retrieveFinalResult();
      await new Promise((r) => setTimeout(r, 3000));
      rec.remove();
      return out.join(' | ');
    })()`);
    log.push(`voice ${lang}: «${text}»`);
  }
  ctx.settings.update({ theme: 'dark' });
  fs.writeFileSync(path.join(outDir, 'console.txt'), log.join('\n'), 'utf8');
  ctx.app.exit(0);
};
