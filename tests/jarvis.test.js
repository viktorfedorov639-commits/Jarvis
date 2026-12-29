// Тесты логики Jarvis: разбор ответа нейросети, слово-активатор, подтверждения, напоминания, опасные команды.
const test = require('node:test');
const assert = require('node:assert');
const brain = require('../src/modules/jarvis/brain');
const rem = require('../src/modules/jarvis/reminders');
const { isDangerous } = require('../src/modules/jarvis/actions');
const { clean } = require('../src/modules/jarvis/stt');
const { speakable, isRussian } = require('../src/modules/jarvis/tts');

test('parseReply: чистый JSON, JSON в ```, текст вокруг, обычный текст', () => {
  const a = brain.parseReply('{"say":"Готово","actions":[{"type":"media","key":"mute"}]}');
  assert.strictEqual(a.say, 'Готово');
  assert.strictEqual(a.actions[0].type, 'media');
  const b = brain.parseReply('Вот ответ:\n```json\n{"say":"Да, сэр","expect_reply":true}\n```');
  assert.strictEqual(b.say, 'Да, сэр');
  assert.strictEqual(b.expectReply, true);
  const c = brain.parseReply('Конечно! {"say":"Су-27 — это истребитель","text":"подробно"} надеюсь помог');
  assert.strictEqual(c.text, 'подробно');
  const d = brain.parseReply('Просто текст без JSON');
  assert.deepStrictEqual(d, { say: 'Просто текст без JSON', text: '', actions: [], expectReply: false, compare: null });
  const e = brain.parseReply('{"say":"x","actions":[null,{"no":1},{"type":"open","target":"steam://rungameid/236390"}]}');
  assert.strictEqual(e.actions.length, 1);
});

test('stripWake убирает «Джарвис» и варианты распознавания', () => {
  assert.strictEqual(brain.stripWake('Джарвис, поставь напоминание'), 'поставь напоминание');
  assert.strictEqual(brain.stripWake('эй джарвис какой БР у Су-27'), 'какой БР у Су-27');
  assert.strictEqual(brain.stripWake('Jarvis, open steam'), 'open steam');
  assert.strictEqual(brain.stripWake('жарвис'), '');
  assert.strictEqual(brain.stripWake('напомни через час'), 'напомни через час');
});

test('confirmAnswer: да / нет / непонятно', () => {
  assert.strictEqual(brain.confirmAnswer('Да, выполняй'), true);
  assert.strictEqual(brain.confirmAnswer('yes'), true);
  assert.strictEqual(brain.confirmAnswer('Нет, не надо'), false);
  assert.strictEqual(brain.confirmAnswer('Отмена'), false);
  assert.strictEqual(brain.confirmAnswer('а сколько места на диске'), null);
});

test('History: лимит, первое сообщение от пользователя, склейка ролей', () => {
  const hst = new brain.History(4);
  hst.push('assistant', 'лишнее');
  assert.strictEqual(hst.items.length, 0);
  hst.push('user', 'a');
  hst.push('user', 'b');
  hst.push('assistant', 'c');
  assert.deepStrictEqual(hst.messages(), [{ role: 'user', content: 'a\n\nb' }, { role: 'assistant', content: 'c' }]);
  for (let i = 0; i < 10; i++) hst.push(i % 2 ? 'assistant' : 'user', String(i));
  assert.ok(hst.items.length <= 4);
  assert.strictEqual(hst.items[0].role, 'user');
});

test('systemPrompt содержит время, обращение и протокол', () => {
  const p = brain.systemPrompt({ address: 'босс', now: new Date(2026, 10, 7, 18, 5) });
  assert.match(p, /2026-11-07T18:05/);
  assert.match(p, /«босс»/);
  assert.match(p, /War Thunder/);
  assert.match(p, /reminder_add/);
  assert.match(p, /"type":"wmc"/);
  assert.match(p, /Windows-MCP/);
  assert.match(p, /"type":"freefall"/);
  assert.match(p, /"app":"notepad"/);
  assert.match(p, /"mode":"background"/);
});

test('напоминания: разбор времени и повторы', () => {
  const now = new Date(2026, 10, 7, 12, 0).getTime();
  assert.strictEqual(rem.parseWhen({ in_minutes: 15 }, now), now + 15 * 60000);
  assert.strictEqual(rem.parseWhen({ at: '2026-11-07T18:30' }, now), new Date(2026, 10, 7, 18, 30).getTime());
  assert.throws(() => rem.parseWhen({ at: 'завтра' }, now));
  assert.throws(() => rem.validate({ text: 'x', when: now - 3600000 }, now));
  assert.throws(() => rem.validate({ text: ' ', when: now + 1000 }, now));

  const daily = { at: new Date(2026, 10, 7, 9, 0).getTime(), repeat: 'daily' };
  assert.strictEqual(rem.nextAt(daily, now), new Date(2026, 10, 8, 9, 0).getTime());
  // 7 ноября 2026 — суббота: следующий будний день — понедельник 9-го.
  const wd = { at: new Date(2026, 10, 6, 9, 0).getTime(), repeat: 'weekdays' };
  assert.strictEqual(rem.nextAt(wd, now), new Date(2026, 10, 9, 9, 0).getTime());

  const once = { at: now - 1000, repeat: 'none' };
  assert.deepStrictEqual(rem.due([once, { at: now + 5000, repeat: 'none' }], now), [once]);
  rem.fire(once, now);
  assert.strictEqual(once.done, true);
  assert.strictEqual(rem.due([once], now).length, 0);
});

test('опасные команды требуют подтверждения', () => {
  const ps = (script, extra = {}) => isDangerous({ type: 'powershell', script, ...extra });
  assert.strictEqual(ps('Get-Process | Sort-Object CPU -Descending | Select -First 5'), false);
  assert.strictEqual(ps('Get-PSDrive C 2>$null'), false);
  assert.strictEqual(ps('Remove-Item C:\\temp\\x -Recurse'), true);
  assert.strictEqual(ps('Stop-Computer -Force'), true);
  assert.strictEqual(ps('shutdown /s /t 0'), true);
  assert.strictEqual(ps('Stop-Process -Name chrome'), true);
  assert.strictEqual(ps('Set-ItemProperty HKCU:\\x -Name a -Value 1'), true);
  assert.strictEqual(ps('"text" > C:\\a.txt'), true);
  assert.strictEqual(ps('Get-ChildItem', { admin: true }), true);
  assert.strictEqual(ps('Get-Date', { dangerous: true }), true);
  assert.strictEqual(isDangerous({ type: 'open', target: 'notepad' }), false);
});

test('очистка текста для Whisper и озвучки', () => {
  assert.strictEqual(clean(' [музыка] Какой БР у МиГ-29? '), 'Какой БР у МиГ-29?');
  assert.strictEqual(clean('Продолжение следует...'), '');
  assert.strictEqual(speakable('**Су-27** — см. https://example.com 🚀'), 'Су-27 — см. ссылка');
  assert.strictEqual(isRussian('Привет, sir'), true);
  assert.strictEqual(isRussian('Hello there, сэр'), false);
});
