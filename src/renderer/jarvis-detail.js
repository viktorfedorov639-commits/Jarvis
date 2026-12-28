// Окно подробностей Jarvis: развёрнутый текст (абзацы, списки, заголовки), таблица сравнения, картинка.
// Весь текст вставляется как textContent — разметка из ответа нейросети не исполняется.
const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
};

// Простой разбор текста: «## заголовок», «- пункт», «**жирный**» (без жирного), пустая строка — абзац.
function renderText(text, into) {
  let list = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\*\*/g, '').trimEnd();
    if (/^\s*[-*•]\s+/.test(line)) {
      if (!list) { list = el('ul'); into.append(list); }
      list.append(el('li', line.replace(/^\s*[-*•]\s+/, '')));
      continue;
    }
    list = null;
    if (!line.trim()) continue;
    if (/^#{1,4}\s+/.test(line)) into.append(el('h3', line.replace(/^#{1,4}\s+/, '')));
    else into.append(el('p', line));
  }
}

function renderTable(c, into) {
  if (c.title) into.append(el('h3', c.title));
  const t = el('table');
  const hr = el('tr');
  c.columns.forEach((x) => hr.append(el('th', x)));
  t.append(hr);
  for (const r of c.rows) {
    const tr = el('tr');
    r.forEach((x) => tr.append(el('td', x)));
    t.append(tr);
  }
  into.append(t);
}

window.api.on('jarvis:detail', (d) => {
  $('title').textContent = d.title || 'Jarvis — подробно';
  const body = $('body');
  body.replaceChildren();
  if (d.loading) {
    const p = el('p', 'Готовлю развёрнутый ответ…');
    p.className = 'loading';
    body.append(p);
    return;
  }
  if (d.compare) renderTable(d.compare, body);
  if (d.image) {
    const img = el('img');
    img.src = 'app://local/jarvisimg/' + encodeURIComponent(d.image);
    body.append(img);
  }
  if (d.text) renderText(d.text, body);
  if (!d.compare && !d.text && !d.image) body.append(el('p', d.say || 'Подробностей нет.'));
  body.scrollTop = 0;
});

$('close').addEventListener('click', () => window.api.send('jarvis:detail-close'));
