#!/usr/bin/env node
// UI Automation из командной строки: читает приложение как текстовое дерево и нажимает элементы
// без снимков экрана. Работает через тот же WinHelper.ps1, что и DeskPilot.
//
// Примеры:
//   node scripts/uia.js windows
//   node scripts/uia.js tree                         — дерево активного окна
//   node scripts/uia.js tree --title "Блокнот"       — дерево окна по части заголовка
//   node scripts/uia.js tree --title "Chrome" --depth 8 --max 300
//   node scripts/uia.js click --title "Блокнот" --name "Сохранить" --role Button
//   node scripts/uia.js click --title "Блокнот" --name "Файл" --nth 0
//   node scripts/uia.js click --title "Блокнот" --aid "File" --role MenuItem   (--aid = AutomationId из дерева)
//   node scripts/uia.js settext --title "Блокнот" --name "Текст" --text "привет"
//   node scripts/uia.js focus --title "Блокнот" --name "Текст"
//   node scripts/uia.js keys "ctrl+s"                — клавиши в активное окно
//   node scripts/uia.js fg                          — активное окно (заголовок, процесс, hwnd)
//
// Флаг --index N работает только вместе с tree в одном процессе (для Jarvis); из CLI используй селекторы.
const path = require('path');

process.env.DP_WH_SCRIPT = process.env.DP_WH_SCRIPT || path.join(__dirname, '..', 'src', 'main', 'native', 'WinHelper.ps1');
const winhelper = require('../src/main/winhelper');

const BOOL = new Set(['double']);
function parse(argv) {
  const [cmd, ...rest] = argv;
  const o = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (BOOL.has(key)) { o[key] = true; continue; }
      const val = rest[i + 1];
      if (val === undefined || val.startsWith('--')) throw new Error(`Нужно значение для --${key}`);
      o[key] = val; i++;
    } else o._.push(a);
  }
  return { cmd, o };
}

function target(o) {
  const t = {};
  for (const k of ['title', 'name', 'role', 'aid', 'nth', 'button', 'hwnd', 'index']) {
    if (o[k] !== undefined) t[k] = (k === 'nth' || k === 'hwnd' || k === 'index') ? Number(o[k]) : o[k];
  }
  if (o.double) t.double = true;
  return t;
}

async function main() {
  const { cmd, o } = parse(process.argv.slice(2));
  switch (cmd) {
    case 'windows': {
      const list = await winhelper.windows();
      return Array.isArray(list) ? list.join('\n') : String(list);
    }
    case 'fg': {
      const fg = await winhelper.foreground();
      return JSON.stringify(fg, null, 1);
    }
    case 'tree': {
      const args = {};
      if (o.title) args.title = o.title;
      if (o.hwnd !== undefined) args.hwnd = Number(o.hwnd);
      if (o.depth !== undefined) args.depth = Number(o.depth);
      if (o.max !== undefined) args.max = Number(o.max);
      return String(await winhelper.uiTree(args));
    }
    case 'click':
      return String(await winhelper.uiClick(target(o)));
    case 'settext': {
      const t = target(o);
      t.text = String(o.text ?? o._.join(' '));
      return String(await winhelper.uiSetText(t));
    }
    case 'focus':
      return String(await winhelper.uiFocus(target(o)));
    case 'keys': {
      const keys = String(o._[0] ?? o.keys ?? '');
      if (!keys) throw new Error('Укажи клавиши: node scripts/uia.js keys "ctrl+s"');
      return String(await winhelper.keys(keys));
    }
    default:
      throw new Error('Команды: windows | fg | tree | click | settext | focus | keys. Подробности — в шапке scripts/uia.js');
  }
}

main()
  .then((out) => { winhelper.stop(); if (out !== undefined) console.log(out); })
  .catch((e) => { winhelper.stop(); console.error(e.message || e); process.exitCode = 1; });
