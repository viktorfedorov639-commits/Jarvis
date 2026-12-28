# Сторонние компоненты и лицензии

DeskPilot распространяется по лицензии MIT (см. `LICENSE`).

## PresentMon

- Проект: [GameTechDev/PresentMon](https://github.com/GameTechDev/PresentMon)
- Версия: 2.6.0, файл `PresentMon-2.6.0-x64.exe`
- Лицензия: MIT, Copyright (C) 2017–2024 Intel Corporation

PresentMon не встроен в код DeskPilot: он запускается отдельным процессом и только
пока идёт игра, чтобы измерить время кадров. Файл скачивается скриптом
`npm run presentmon` в `resources/presentmon/` и кладётся в сборку как отдельный
ресурс. Полный текст лицензии:

```
Copyright (C) 2017-2024 Intel Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom
the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE
OR OTHER DEALINGS IN THE SOFTWARE.
```

## Проекты-вдохновители

Функциональность раздела «Игровой ПК» и «Заряд устройств» спроектирована
самостоятельно, но идеи и пользовательские сценарии сверялись с открытыми
проектами:

- [Arman715/pulse-pc](https://github.com/Arman715/pulse-pc) — мониторинг FPS,
  игровые сессии, разбор просадок. Лицензия GPL-3.0.
- [krisgfx9/Wireless-Device-Battery-Monitor](https://github.com/krisgfx9/Wireless-Device-Battery-Monitor)
  — заряд беспроводных мышей, клавиатур, наушников и геймпадов. Лицензия GPL-3.0.

Код этих проектов **не копировался и не включался** в DeskPilot. DeskPilot
остаётся под MIT: GPL-3.0 и MIT несовместимы в сторону MIT при копировании
GPL-кода, поэтому реализации FPS-монитора, сессий и опроса батареи написаны
заново (PresentMon используется как отдельная MIT-программа). Ссылки выше
указаны как признание идей и для сверки поведения.

## Прочие компоненты

- Electron, electron-builder, vosk-browser и другие npm-зависимости — под своими
  лицензиями, указанными в `node_modules/<пакет>/LICENSE`.
- Сборка Vosk-моделей скачивается скриптом `npm run models`.
- Локальный клон голоса Jarvis (необязательный готовый голос для русского языка) использует
  [coqui-tts](https://github.com/idiap/coqui-ai-TTS) (MPL-2.0) и модель
  XTTS-v2 (Coqui Public Model License, некоммерческая) в отдельном окружении
  Python; в сборку DeskPilot они не входят и ставятся локально. Эталонный
  образец голоса `%APPDATA%\DeskPilot\data\jarvis\clone\reference.wav` — это
  предоставленный пользователем файл, скопированный без изменений, и он
  предназначен только для личного использования.
