// Оверлей «Текст с экрана»: замороженный снимок экрана, выделение прямоугольника мышью.
const shot = document.getElementById('shot');
const dim = document.getElementById('dim');
const sel = document.getElementById('sel');
const hint = document.getElementById('hint');
let start = null;

const cancel = () => window.api.mod('screentext', 'cancel');

window.api.mod('screentext', 'frame').then((url) => {
  if (!url) return cancel();
  shot.src = url;
});

function rect(e) {
  return { x: start.x, y: start.y, w: e.clientX - start.x, h: e.clientY - start.y };
}

function draw(r) {
  sel.style.display = 'block';
  sel.style.left = Math.min(r.x, r.x + r.w) + 'px';
  sel.style.top = Math.min(r.y, r.y + r.h) + 'px';
  sel.style.width = Math.abs(r.w) + 'px';
  sel.style.height = Math.abs(r.h) + 'px';
}

document.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return cancel();
  start = { x: e.clientX, y: e.clientY };
  dim.style.display = 'none'; // затемнение теперь даёт тень рамки
  hint.style.display = 'none';
  draw({ ...start, w: 0, h: 0 });
});
document.addEventListener('mousemove', (e) => { if (start) draw(rect(e)); });
document.addEventListener('mouseup', (e) => {
  if (!start) return;
  const r = rect(e);
  start = null;
  if (Math.abs(r.w) < 4 || Math.abs(r.h) < 4) return cancel();
  hint.textContent = 'Распознаю…';
  hint.style.display = 'block';
  window.api.mod('screentext', 'select', { ...r, vw: window.innerWidth, vh: window.innerHeight }).catch(() => cancel());
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); });
document.addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); });
