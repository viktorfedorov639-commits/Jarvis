// Оверлей Jarvis: рамка, пока он слушает, и карточка справа сверху с распознанным текстом и ответом.
const $ = (id) => document.getElementById(id);
const STATUS = {
  listening: 'Слушаю',
  confirm: 'Жду подтверждения: да или нет',
  thinking: 'Думаю…',
  speaking: 'Jarvis',
  idle: 'Jarvis',
};
let lastImage = null;

window.api.on('jarvis:overlay', (s) => {
  const listening = s.phase === 'listening' || s.phase === 'confirm';
  $('glow').className = 'glow' + (listening ? ' on' : '') + (s.phase === 'confirm' ? ' confirm' : '');
  const card = $('card');
  card.className = `card on ${s.phase}`;
  $('status').textContent = STATUS[s.phase] || 'Jarvis';
  $('heard').textContent = s.heard || '';
  const reply = $('reply');
  reply.textContent = listening && s.phase !== 'confirm' ? '' : (s.reply || '');
  reply.classList.toggle('err', !!s.error && s.reply === s.error);
  if (s.image !== lastImage) {
    lastImage = s.image;
    const box = $('img');
    box.replaceChildren();
    if (s.image) {
      const img = document.createElement('img');
      img.src = 'app://local/jarvisimg/' + encodeURIComponent(s.image);
      box.append(img);
    }
  }
  if (s.phase === 'idle' && !s.reply && !s.heard) card.className = 'card';
});
