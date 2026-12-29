// Методы Jarvis для интерфейса (вызываются через window.api.mod('jarvis', ...)).
const { shell } = require('electron');
const path = require('path');

module.exports = function makeApi(j) {
  const api = {
    overview() {
      const c = j.cfg();
      return {
        state: j.state,
        build: j.build,
        catalog: j.providers.catalog(),
        imageProviders: j.providers.IMAGE_PROVIDERS,
        keys: j.keys.masks(),
        setup: j.setup.status(c, j.build),
        freefall: j.freefall.status(),
        winmcp: j.winmcp.status(),
        whisperModels: j.setup.WHISPER_MODELS,
        whisperBuilds: j.setup.WHISPER_BUILDS,
        piperVoices: j.setup.PIPER_VOICES,
        clone: j.clone ? j.clone.status() : null,
        openaiVoices: j.tts.OPENAI_VOICES,
        reminders: j.listReminders(),
        chat: j.chat().slice(-80),
        pending: j.hasPending(),
        phrases: j.phraseNames(),
        geminiVoices: j.tts.GEMINI_VOICES,
        usage: j.usage(),
        balance: j.balance(),
      };
    },
    // Кнопка/клавиша: начать слушать без слова-активатора; во время записи — закончить фразу.
    activate() {
      const ph = j.state.phase;
      if (ph === 'listening' || ph === 'confirm') j.win.toEar({ cmd: 'finish' });
      else {
        if (ph === 'speaking' || ph === 'thinking') {
          j.stopSpeaking();
          j.cancelTurn();
        }
        // При выключенном слове-активаторе «ухо» ещё не создано: поднимаем его и сразу
        // отправляем настройки (микрофон, пауза), затем команду записи.
        if (!j.cfg().wakeWord) {
          j.win.createEar();
          j.configEar();
        }
        j.win.toEar({ cmd: 'capture', reason: 'hotkey' });
      }
      return true;
    },
    ask(text, speakIt = false) {
      const t = String(text || '').trim().slice(0, 4000);
      if (!t) throw new Error('Пустой вопрос');
      j.converse(t, { speakIt: !!speakIt });
      return true;
    },
    confirm(yes) {
      j.confirmPending(!!yes);
      return true;
    },
    stopSpeaking() {
      j.stopSpeaking();
      return true;
    },
    setKey(id, key) {
      if (id !== 'elevenlabs') j.providers.info(id);
      const masks = j.keys.set(id, key);
      if (id === 'deepseek') j.refreshBalance?.().catch(() => {});
      return masks;
    },
    async models(id) {
      const c = j.cfg();
      return j.providers.listModels(id, j.keys.get(id), id === 'custom' ? c.customBase : undefined);
    },
    async test(id) {
      const c = j.cfg();
      const t0 = Date.now();
      const out = await j.providers.chat(id, {
        key: j.keys.get(id),
        model: c.models[id] || j.providers.info(id).model,
        base: id === 'custom' ? c.customBase : undefined,
        system: 'Reply with one short word.',
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 20,
        webSearch: false,
      });
      return { ok: true, ms: Date.now() - t0, text: String(out).slice(0, 80) };
    },
    async install() {
      try {
        await j.setup.installAll(j.cfg(), j.build);
      } finally {
        j.ctx.emit('jarvis', 'progress', { done: true, finished: true });
      }
      await j.startStt();
      return j.setup.status(j.cfg(), j.build);
    },
    // Windows-MCP: дерево UI Automation без снимков экрана.
    winmcpStatus: () => j.winmcp.status(),
    async winmcpInstall() { return j.winmcp.install(); },
    // Freefall: агент для задач внутри запущенных программ (UI Automation).
    freefallStatus: () => j.freefall.status(),
    async freefallInstall() {
      try {
        return await j.freefall.install({ download: j.setup.download });
      } finally {
        j.ctx.emit('jarvis', 'progress', { done: true, finished: true });
      }
    },
    async installVoice(name) {
      await j.setup.installVoice(name);
      return j.setup.status(j.cfg(), j.build);
    },
    // Прослушать голос, не меняя выбранный. engine: gemini (по умолчанию) | piper | windows.
    async previewVoice(voice, engine = 'gemini', lang = '') {
      const tts = j.cfg().tts;
      const v = String(voice);
      const RU = 'Добрый день, сэр. Все системы в норме, напоминания под контролем.';
      const EN = 'Good evening, sir. All systems are online.';
      let text = RU;
      let override = { ...tts, engine: 'gemini', geminiVoice: v };
      if (engine === 'piper') {
        text = (lang || j.setup.PIPER_VOICES[v]?.lang) === 'en' ? EN : RU;
        override = { ...tts, engine: 'piper', voiceRu: v, voiceEn: v, forcePiper: true };
      } else if (engine === 'windows') {
        let culture = String(lang || '');
        if (!culture) {
          try { culture = (await j.tts.windowsVoices()).find((x) => x.name === v)?.culture || ''; } catch { /* считаем русским */ }
        }
        text = /^en/i.test(culture) ? EN : RU;
        override = { ...tts, engine: 'windows', windowsVoiceRu: v, windowsVoiceEn: v };
      } else if (engine !== 'gemini') {
        throw new Error('Неизвестный движок голоса: ' + engine);
      } else {
        const female = j.tts.GEMINI_VOICES.female.some((x) => x.id === v);
        text = female ? 'Добрый день! Все системы в норме, напоминания под контролем.' : RU;
      }
      try {
        await j.speak(text, undefined, override, true);
      } finally {
        j.previewDone?.();
      }
      return true;
    },
    async preview(text) {
      try {
        await j.speak(String(text || 'Добрый день, сэр. Все системы в норме.').slice(0, 300), undefined, null, true);
      } finally {
        j.previewDone?.();
      }
      return true;
    },
    windowsVoices: () => j.tts.windowsVoices(),
    elevenVoices: () => j.tts.elevenVoices(j.keys.get('elevenlabs')),
    reminders: () => j.listReminders(),
    addReminder(text, at, repeat) {
      return j.addReminder({ text, at, repeat });
    },
    deleteReminder(id) {
      j.removeReminder(id);
      return j.listReminders();
    },
    clearChat() {
      j.clearChat();
      return true;
    },
    openImage(name) {
      if (!/^[\w-]+\.png$/.test(String(name))) throw new Error('Неверное имя файла');
      return shell.openPath(path.join(j.ctx.store.dataPath('jarvis', 'images'), name));
    },
    openKeyPage(id) {
      const p = j.providers.catalog().find((x) => x.id === id);
      const url = id === 'elevenlabs' ? 'https://elevenlabs.io/app/settings/api-keys' : p?.keyUrl;
      if (url) shell.openExternal(url);
      return true;
    },
    // ---- War Thunder ----
    wtStats: () => j.wt.wiki.stats(),
    wtDatamine: () => j.wt.datamine.status(),
    // Перевод для «Текста с экрана»: та же нейросеть, что у Jarvis, без истории разговора.
    async translate(text, to = 'ru') {
      const c = j.cfg();
      const lang = { ru: 'русский', en: 'английский', de: 'немецкий', uk: 'украинский' }[to] || to;
      const out = await j.providers.chat(c.provider, {
        key: j.keys.get(c.provider),
        model: c.models[c.provider] || j.providers.info(c.provider).model,
        base: c.provider === 'custom' ? c.customBase : undefined,
        system: `Ты переводчик. Переведи текст пользователя на ${lang} язык. Сохрани разбиение на строки, числа, названия техники и обозначения. Если текст уже на этом языке — верни его без изменений. Ответь только переводом, без пояснений и кавычек.`,
        messages: [{ role: 'user', content: String(text).slice(0, 8000) }],
        maxTokens: 3000,
        webSearch: false,
        onUsage: j.recordUsage,
      });
      return String(out || '').trim();
    },
    // «Рентген / ТТХ» в карточке: техника — разбор по модулям; иначе — ракета/бомба по названию.
    async wtXray(query) {
      const q = String(query || '').trim();
      const unit = j.wt.wiki.search(q, {}, 1)[0];
      const n = (s) => String(s || '').toLowerCase().replace(/[^a-zа-я0-9]/gi, '');
      if (unit && (n(unit.name) === n(q) || unit.id === q)) return j.wt.datamine.xray(unit.id, 'all');
      const asWeapon = await j.wt.datamine.weapon(q).catch((e) => 'Ошибка: ' + e.message);
      if (!/^Не нашёл/.test(asWeapon)) return asWeapon;
      if (!unit) return asWeapon;
      return j.wt.datamine.xray(unit.id, 'all');
    },
    // Изучение вики идёт в фоне; ход — событиями 'wt'.
    wtSync(force = false) {
      j.wtSync({ force: !!force }).catch((e) => j.ctx.emit('jarvis', 'wt', { finished: true, error: e.message, stats: j.wt.wiki.stats() }));
      return true;
    },
    wtCancel() {
      j.wt.wiki.cancel();
      return true;
    },
    wtPatches: () => j.wt.patches.status(j.wt.wiki),
    async wtPatchCheck() {
      if (!j.wt.wiki.hasBase()) throw new Error('Сначала изучите технику — обновлять пока нечего');
      await j.wtPatchCheck();
      return j.wt.patches.status(j.wt.wiki);
    },
    wtSearch: (query) => j.wt.wiki.search(String(query || ''), {}, 12),
    wtCard: (id) => j.wt.wiki.card(String(id)),
    wtNews: (query) => j.wt.news.find(String(query || ''), { lang: 'ru' }),
    wtLive: () => j.wt.live.snapshot(),
    async restartStt() {
      j.stt.stop();
      await j.startStt();
      return j.state.stt;
    },
  };
  return api;
};
