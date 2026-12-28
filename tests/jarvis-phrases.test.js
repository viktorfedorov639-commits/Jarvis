// Готовые реплики Jarvis: ответ, совпадающий с названием аудиофайла, звучит записью; остальное — синтезатором.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const phrases = require('../src/modules/jarvis/phrases');
const brain = require('../src/modules/jarvis/brain');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phrases-'));
  for (const n of ['Ваши указания.mp3', 'Четверых сэр.mp3', 'Это сигнал тревоги, заряд батареи упал ниже 5%.mp3', 'Сэр... сээр.mp3', 'заметки.txt']) {
    fs.writeFileSync(path.join(dir, n), 'ID3');
  }
  phrases.reset();
  return dir;
}

test('фразы из папки: только аудио, имя файла = текст', () => {
  const dir = setup();
  try {
    assert.deepStrictEqual(phrases.list(dir).map((p) => p.name).sort(), ['Ваши указания', 'Сэр... сээр', 'Четверых сэр', 'Это сигнал тревоги, заряд батареи упал ниже 5%']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('совпадение ответа с фразой: пунктуация и регистр не мешают, чужой текст — синтезатор', () => {
  const dir = setup();
  try {
    assert.strictEqual(phrases.match('Ваши указания?', dir).name, 'Ваши указания');
    assert.strictEqual(phrases.match('Четверых, сэр.', dir).name, 'Четверых сэр');
    assert.strictEqual(phrases.match('Это сигнал тревоги: заряд батареи упал ниже 5 %', dir).name, 'Это сигнал тревоги, заряд батареи упал ниже 5%');
    assert.strictEqual(phrases.match('Су-27 стоит на БР 13.0 в реалистичных боях, сэр.', dir), null);
    assert.strictEqual(phrases.match('Ваши указания по поводу танков и самолётов на завтра', dir), null);
    assert.strictEqual(phrases.find('ваши указания', dir).name, 'Ваши указания');
    assert.strictEqual(phrases.match('что угодно', ''), null); // папка не задана
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('запись копируется под безопасным именем для проигрывания', () => {
  const dir = setup();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-'));
  try {
    const f = phrases.stage(phrases.find('Ваши указания', dir), out);
    assert.match(path.basename(f), /^p[0-9a-f]{12}\.mp3$/);
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'ID3');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('нейросеть знает список фраз (и не знает, если их нет)', () => {
  assert.match(brain.systemPrompt({ phrases: ['Ваши указания', 'Четверых сэр'] }), /ГОТОВЫЕ РЕПЛИКИ[\s\S]*- Ваши указания\n- Четверых сэр/);
  assert.doesNotMatch(brain.systemPrompt({}), /ГОТОВЫЕ РЕПЛИКИ/);
});
