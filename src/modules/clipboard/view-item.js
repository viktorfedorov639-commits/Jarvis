// Отрисовка одной записи буфера — общая для основного окна и всплывающего списка.
import { h, icon, fmtTime, fmtDate } from '../../renderer/util.js';

export function when(ts) {
  const d = new Date(ts);
  const today = new Date().toDateString() === d.toDateString();
  return today ? fmtTime(ts) : `${fmtDate(ts)}, ${fmtTime(ts)}`;
}

export function preview(it, lines = 3) {
  if (it.type === 'image') {
    return h('img', { src: `app://local/clipimg/${it.img}`, alt: it.text, loading: 'lazy',
      style: { maxWidth: '100%', maxHeight: '120px', borderRadius: '8px', display: 'block' } });
  }
  return h('div', {
    style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflow: 'hidden', display: '-webkit-box',
      WebkitLineClamp: String(lines), WebkitBoxOrient: 'vertical', color: it.type === 'link' ? 'var(--accent)' : '' },
  }, it.text);
}

export function meta(it) {
  return h('div.sub.row', { style: { fontSize: '12px', gap: '6px' } },
    h('span', { style: { width: '14px', height: '14px', display: 'inline-flex' } }, icon(it.type)),
    h('span', when(it.ts)),
    it.app && h('span', '· ' + it.app),
    it.count > 1 && h('span', `· ×${it.count}`),
    it.pinned && h('span', { style: { color: 'var(--warn)' } }, it.title ? '· ★ ' + it.title : '· избранное'));
}
