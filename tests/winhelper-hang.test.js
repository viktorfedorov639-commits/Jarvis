// Помощник WinHelper завис при запуске (так было после входа в Windows): вызовы не должны ждать
// вечно — иначе буфер обмена молча перестаёт сохранять записи.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('WinHelper без сигнала готовности: вызов падает по таймауту, помощник перезапускается', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-wh-'));
  const script = path.join(dir, 'hang.ps1');
  fs.writeFileSync(script, 'Start-Sleep -Seconds 60\n');
  process.env.DP_WH_SCRIPT = script;
  process.env.DP_WH_READY_MS = '1500';
  const wh = require('../src/main/winhelper');
  try {
    const t0 = Date.now();
    await assert.rejects(wh.clipSeq(), /не запустился/);
    assert.ok(Date.now() - t0 < 6000, 'вызов не должен висеть');
    // Следующий вызов запускает помощник заново, а не ждёт старый зависший.
    await assert.rejects(wh.clipSeq(), /не запустился/);
  } finally {
    wh.stop();
  }
});
