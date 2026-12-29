// Раздел «Jarvis»: состояние, разговор (голос и текст), напоминания, компоненты и настройки.
import { h, call, toast, icon, fmtTime, toggle } from '../../renderer/util.js';
import settingsCards, { usageShort } from './view-settings.js';
import wtCard, { onWtEvent } from './view-wt.js';

const PHASE = {
  idle: ['var(--muted)', 'Ожидание'],
  listening: ['#fff', 'Слушаю'],
  confirm: ['var(--warn)', 'Жду подтверждения'],
  thinking: ['var(--accent)', 'Думаю…'],
  speaking: ['var(--ok)', 'Говорю'],
};

let root = null;
let ov = null;
let ctx = null;
let speakTyped = false;
const el = {};

function statusChip() {
  const s = ov.state;
  const [color, text] = PHASE[s.phase] || PHASE.idle;
  const stt = { ready: 'Whisper готов', loading: 'Whisper загружается…', missing: 'Whisper не скачан — распознаёт Vosk', error: 'Whisper: ошибка', off: 'Whisper выключен' }[s.stt];
  const bal = ov.balance?.infos?.length
    ? 'Баланс: ' + ov.balance.infos.map((x) => `${(Number(x.total) || 0).toFixed(2)} ${x.currency}`).join(' / ')
    : '';
  return h('div.row', { style: { gap: '14px', flexWrap: 'wrap' } },
    h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: color, display: 'inline-block', boxShadow: '0 0 0 1px var(--border)' } }), text),
    h('span.chip', stt),
    h('span.chip', ctx.settings.jarvis.wakeWord ? (s.wakeReady ? 'Слово «Джарвис»: слушаю' : 'Слово «Джарвис»: запуск…') : 'Слово «Джарвис» выключено'),
    ov.usage ? h('span.chip', { title: 'Расход токенов Jarvis за сегодня; оценка по 1 ₽ за 1 млн токенов' }, usageShort(ov.usage)) : null,
    bal ? h('span.chip', { title: 'Остаток баланса DeepSeek' }, bal) : null);
}

function updateStatus() {
  if (!el.status) return;
  el.status.replaceChildren(statusChip());
  const busy = ['listening', 'confirm'].includes(ov.state.phase);
  el.talk.replaceChildren(icon(busy ? 'stop' : 'voice'), busy ? ' Закончить' : ' Говорить');
}

function msgEl(m) {
  const cls = { user: 'user', jarvis: 'jarvis', action: 'action', error: 'error' }[m.role] || 'jarvis';
  const kids = [h('div', m.text || '')];
  if (m.detail) kids.push(h('div.jv-detail', m.detail));
  if (m.image) {
    kids.push(h('img', { src: 'app://local/jarvisimg/' + encodeURIComponent(m.image), title: 'Открыть', onclick: () => call('jarvis', 'openImage', m.image) }));
  }
  kids.push(h('div.jv-time', fmtTime(m.ts) + (m.reminder ? ' · напоминание' : '')));
  return h('div.jv-msg.' + cls, kids);
}

function appendMsg(m) {
  if (!el.chat) return;
  el.chat.querySelector('.empty')?.remove();
  el.chat.append(msgEl(m));
  el.chat.scrollTop = el.chat.scrollHeight;
}

function confirmBar(show) {
  if (!el.confirm) return;
  el.confirm.replaceChildren();
  if (!show) return;
  el.confirm.append(h('div.row.jv-confirm',
    h('div.grow', 'Jarvis ждёт подтверждения опасного действия'),
    h('button.btn.primary', { onclick: () => { call('jarvis', 'confirm', true); confirmBar(false); } }, 'Выполнить'),
    h('button.btn', { onclick: () => { call('jarvis', 'confirm', false); confirmBar(false); } }, 'Отмена')));
}

function chatCard() {
  el.chat = h('div.jv-chat', ov.chat.length ? ov.chat.map(msgEl) : h('div.empty', 'Скажите «Джарвис, …» или нажмите ' + ctx.settings.jarvis.hotkey));
  el.confirm = h('div');
  const input = h('textarea.input.grow', { rows: 2, placeholder: 'Напишите вопрос или команду… (Enter — отправить)', style: { resize: 'vertical' } });
  const sendIt = async () => {
    const t = input.value.trim();
    if (!t) return;
    input.value = '';
    await call('jarvis', 'ask', t, speakTyped);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { confirmBar(false); if (ov.state.phase === 'confirm') call('jarvis', 'confirm', false); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (ov.state.phase === 'confirm') { call('jarvis', 'confirm', true); confirmBar(false); return; }
      sendIt();
    }
  });
  const card = h('div.card', { style: { gridColumn: '1 / -1' } },
    h('div.row.between', h('h2', 'Разговор'),
      h('div.row', h('span.sub', 'Озвучивать ответы на текст'), toggle(speakTyped, (v) => { speakTyped = v; }),
        h('button.btn.small', { onclick: async () => { await call('jarvis', 'clearChat'); ov.chat = []; render(); } }, 'Очистить'))),
    el.chat, el.confirm,
    h('div.row', { style: { marginTop: '12px', alignItems: 'stretch' } }, input,
      h('button.btn.primary', { onclick: sendIt, title: 'Отправить' }, icon('send'))));
  confirmBar(ov.pending);
  setTimeout(() => { el.chat.scrollTop = el.chat.scrollHeight; });
  return card;
}

function remindersCard() {
  const list = ov.reminders;
  const at = h('input.input', { type: 'datetime-local' });
  const text = h('input.input', { placeholder: 'Текст напоминания', style: { flexBasis: '100%' } });
  const rep = h('select.input', ['none', 'daily', 'weekdays', 'weekly'].map((r) =>
    h('option', { value: r }, { none: 'Один раз', daily: 'Каждый день', weekdays: 'По будням', weekly: 'Каждую неделю' }[r])));
  el.rem = h('div.card',
    h('h2', 'Напоминания'),
    h('div.sub', { style: { marginBottom: '10px' } }, 'Голосом: «Джарвис, напомни через 20 минут проверить духовку» или «…каждый день в 9 утра пить воду».'),
    list.length ? h('div.list', list.map((r) => h('div.list-item',
      h('div.grow', h('div', r.text), h('div.sub', r.when)),
      h('button.icon-btn', { title: 'Удалить', onclick: async () => { ov.reminders = await call('jarvis', 'deleteReminder', r.id); rerenderReminders(); } }, icon('trash')))))
      : h('div.sub', 'Активных напоминаний нет'),
    h('div.row', { style: { marginTop: '12px', flexWrap: 'wrap' } }, text, at, rep,
      h('button.btn', {
        onclick: async () => {
          if (!text.value.trim() || !at.value) return toast('Укажите текст и время', 'error');
          await call('jarvis', 'addReminder', text.value, at.value, rep.value);
          ov.reminders = await call('jarvis', 'reminders');
          rerenderReminders();
        },
      }, 'Добавить')));
  return el.rem;
}

function rerenderReminders() {
  if (el.rem) el.rem.replaceWith(remindersCard());
}

function fmtMb(b) {
  return (b / 1048576).toFixed(0) + ' МБ';
}

function componentsCard() {
  const st = ov.setup;
  const s = ctx.settings.jarvis;
  const line = (ok, label) => h('div.list-item', h('span', { style: { color: ok ? 'var(--ok)' : 'var(--muted)' } }, ok ? '✓' : '○'), h('div.grow', label));
  const build = ov.whisperBuilds[ov.build];
  const model = ov.whisperModels[s.whisper.model];
  el.progress = h('div.sub', { style: { marginTop: '10px', minHeight: '20px' } }, st.busy ? 'Загрузка…' : '');
  const all = st.whisperBin && st.whisperModel && st.piperBin && st.voices[s.tts.voiceRu] && st.voices[s.tts.voiceEn];
  return h('div.card',
    h('h2', 'Локальные компоненты'),
    h('div.list',
      line(st.whisperBin, `Whisper — распознавание (${build?.title}, ~${build?.mb} МБ)`),
      line(st.whisperModel, `Модель ${model?.title || s.whisper.model} (~${model?.mb} МБ)`),
      line(st.piperBin, 'Piper — локальные голоса (~20 МБ)'),
      line(st.voices[s.tts.voiceRu] && st.voices[s.tts.voiceEn], 'Выбранные голоса RU и EN (~60 МБ каждый)')),
    h('div.row', { style: { marginTop: '12px' } },
      h('button.btn' + (all ? '' : '.primary'), {
        disabled: !!st.busy,
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          el.progress.textContent = 'Начинаю загрузку…';
          try {
            ov.setup = await call('jarvis', 'install');
            toast('Компоненты Jarvis установлены');
          } finally {
            ov = await call('jarvis', 'overview');
            render();
          }
        },
      }, all ? 'Проверить / докачать' : 'Скачать компоненты'),
      h('button.btn', { onclick: async () => { await call('jarvis', 'restartStt'); } }, 'Перезапустить Whisper')),
    el.progress,
    h('div.sub', 'Всё скачивается один раз в папку данных DeskPilot с GitHub и Hugging Face. Распознавание речи работает без интернета.'));
}

function render() {
  if (!root) return;
  el.status = h('div');
  el.talk = h('button.btn.primary', { style: { fontSize: '15px', padding: '9px 18px' }, onclick: () => call('jarvis', 'activate') });
  root.replaceChildren(
    h('div.page-head', h('h1', 'Jarvis'),
      h('button.btn', { onclick: () => call('jarvis', 'stopSpeaking') }, 'Замолчать'), el.talk),
    h('div', { style: { marginBottom: '16px' } }, el.status),
    h('div.grid.cols-2',
      chatCard(),
      wtCard(),
      remindersCard(),
      componentsCard(),
      ...settingsCards(ov, ctx, async (patch) => {
        ctx.settings = await ctx.updateSettings({ jarvis: patch });
        return ctx.settings.jarvis;
      }, async () => { ov = await call('jarvis', 'overview'); render(); })));
  updateStatus();
}

export default {
  async mount(container, c) {
    root = container;
    ctx = { ...c };
    ov = await call('jarvis', 'overview');
    render();
  },
  unmount() {
    root = null;
  },
  onEvent(type, data) {
    if (!ov) return;
    if (type === 'state') {
      ov.state = data;
      updateStatus();
    }
    if (type === 'chat') {
      ov.chat.push(data);
      appendMsg(data);
    }
    if (type === 'confirm') confirmBar(true);
    if (type === 'usage') { ov.usage = data; updateStatus(); }
    if (type === 'balance') { ov.balance = data; updateStatus(); }
    if (type === 'wt') onWtEvent(data);
    if (type === 'reminders') {
      ov.reminders = data;
      rerenderReminders();
    }
    if (type === 'progress' && el.progress) {
      if (data.finished) el.progress.textContent = 'Готово';
      else if (data.label) el.progress.textContent = `${data.label}: ${fmtMb(data.got)}${data.total ? ' из ' + fmtMb(data.total) : ''}${data.done ? ' ✓' : ''}`;
    }
  },
};
