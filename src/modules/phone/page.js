// Страница для телефона (открывается в браузере): вход по PIN, отправка файлов/текста на ПК, получение с ПК.

const STYLE = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#14161b;color:#e9edf3}
.w{max-width:560px;margin:0 auto;padding:16px}h1{font-size:20px;margin:6px 0 14px}h2{font-size:15px;margin:0 0 10px}
.c{background:#1f232b;border:1px solid #2e3440;border-radius:16px;padding:14px;margin-bottom:14px}
.b{display:block;width:100%;border:0;border-radius:12px;padding:13px;font-size:15px;font-weight:600;background:#5b8cff;color:#fff;margin-top:8px}
.b2{background:#262b35;color:#e9edf3;border:1px solid #2e3440}input,textarea{width:100%;font-size:16px;padding:11px;border-radius:12px;border:1px solid #2e3440;background:#262b35;color:#e9edf3;font-family:inherit}
textarea{min-height:90px;resize:vertical}.s{color:#8f98a8;font-size:13px}.it{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid #2e3440}
.it:last-child{border-bottom:0}.g{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}a{color:#8fb2ff}
.bar{height:6px;background:#262b35;border-radius:6px;overflow:hidden;margin-top:8px}.bar i{display:block;height:100%;width:0;background:#22c39a}
.ok{color:#22c39a}.er{color:#ef5b52}pre{white-space:pre-wrap;word-break:break-word;margin:0;font-family:inherit}`;

function login(error = '') {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeskPilot</title><style>${STYLE}</style></head><body><div class="w"><h1>DeskPilot · вход</h1>
<div class="c"><h2>Введите PIN с экрана компьютера</h2><div class="s">DeskPilot → раздел «Телефон». Вводится один раз — телефон запомнится.</div>
<form id="f"><input id="pin" inputmode="numeric" maxlength="6" placeholder="6 цифр" autocomplete="one-time-code" style="margin-top:10px;font-size:24px;letter-spacing:6px;text-align:center">
<button class="b">Войти</button></form><div id="e" class="er" style="margin-top:8px">${error}</div></div></div>
<script>
document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();
const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:document.getElementById('pin').value,name:navigator.userAgent.match(/\\(([^)]+)\\)/)?.[1]||'Телефон'})});
const d=await r.json();if(d.ok)location.reload();else document.getElementById('e').textContent=d.error;};
</script></body></html>`;
}

// Единая страница обмена (и по адресу, и по QR-коду): буфер и файлы в обе стороны.
// Браузер на http-странице не даёт читать буфер телефона сам, поэтому: долгое нажатие на поле → «Вставить».
function hub() {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeskPilot ↔ телефон</title><style>${STYLE}
#p{min-height:110px;font-size:17px;border:2px dashed #5b8cff;text-align:center}
#clip{max-height:38vh;overflow:auto;background:#262b35;border-radius:12px;padding:10px;font-size:15px}
#ci{max-width:100%;border-radius:12px;margin-top:8px;display:none;background:#fff}
.fl{display:flex;flex-wrap:wrap;gap:8px}.th{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;background:#262b35}
.new{animation:fl 1.2s}@keyframes fl{0%{border-color:#22c39a}100%{border-color:#2e3440}}
label.b{text-align:center}.row{display:flex;gap:8px}.row .b{flex:1}
.tabs{display:flex;gap:6px;background:#1f232b;border:1px solid #2e3440;border-radius:14px;padding:4px;margin-bottom:14px}
.tabs button{flex:1;border:0;border-radius:10px;padding:10px;font-size:15px;font-weight:600;background:none;color:#8f98a8}
.tabs button.on{background:#5b8cff;color:#fff}.hide{display:none}
.m{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;font-size:14px}.m b{font-size:20px;display:block}
.mb{height:6px;background:#262b35;border-radius:6px;overflow:hidden;margin-top:4px}.mb i{display:block;height:100%;width:0;background:#5b8cff;transition:width .4s}
.big{font-size:24px;padding:14px 0}.vol{display:flex;align-items:center;gap:10px;margin-top:10px}
input[type=range]{flex:1;padding:0;height:34px;accent-color:#5b8cff;background:none;border:0}
.vb{width:48px;flex:none;margin-top:0;padding:10px 0}.danger{background:#ef5b52}.warn{background:#c98a1a}
.pend{background:#3a2a12;border-color:#c98a1a}select{font-size:15px;padding:10px;border-radius:12px;border:1px solid #2e3440;background:#262b35;color:#e9edf3;width:100%;margin-top:8px}</style></head><body><div class="w">
<h1>DeskPilot ↔ телефон</h1>
<div class="tabs"><button id="t1" class="on">🔁 Обмен</button><button id="t2">🎛 Пульт</button></div>
<div id="rm" class="hide">
<div class="c pend" id="pd" style="display:none"><h2 id="pdt">⏻ Выключение</h2><button class="b" id="pdc">Отменить</button></div>
<div class="c"><h2 id="host">💻 Компьютер</h2>
<div class="m"><div>Процессор<b id="cpu">—</b><div class="mb"><i id="cpub"></i></div></div>
<div>Память<b id="ram">—</b><div class="mb"><i id="ramb"></i></div></div></div>
<div class="s" id="win" style="margin-top:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">…</div>
<div class="s" id="up"></div></div>
<div class="c"><h2>🎵 Музыка и звук</h2>
<div class="row"><button class="b b2 big" data-k="prev">⏮</button><button class="b big" data-k="play_pause">⏯</button><button class="b b2 big" data-k="next">⏭</button></div>
<div class="vol"><button class="b b2 vb" id="mute">🔊</button><input type="range" id="vol" min="0" max="100" step="1"><b id="volv" style="width:44px;text-align:right">—</b></div>
<div class="row"><button class="b b2" data-d="-10">−10</button><button class="b b2" data-d="-2">−2</button><button class="b b2" data-d="2">+2</button><button class="b b2" data-d="10">+10</button></div></div>
<div class="c"><h2>⌨️ Напечатать на ПК</h2>
<textarea id="kt" placeholder="Текст появится там, где на ПК сейчас курсор"></textarea>
<label class="s" style="display:flex;align-items:center;gap:8px;margin-top:8px"><input type="checkbox" id="ke" style="width:auto"> Нажать Enter в конце</label>
<button class="b" id="kb">Напечатать</button><div class="s" id="ks"></div></div>
<div class="c"><h2>⏻ Питание</h2>
<div class="row"><button class="b b2" id="lock">🔒 Заблокировать</button><button class="b b2" id="moff">🖥 Погасить экран</button></div>
<button class="b b2" id="slp">😴 Сон</button>
<select id="dl"><option value="0">Сразу</option><option value="30" selected>Через 30 секунд</option><option value="60">Через 1 минуту</option><option value="300">Через 5 минут</option><option value="1800">Через 30 минут</option><option value="3600">Через 1 час</option></select>
<div class="row"><button class="b warn" id="rst">🔄 Перезагрузить</button><button class="b danger" id="off">⏻ Выключить</button></div>
<div class="s" id="pws" style="margin-top:6px"></div></div>
</div>
<div id="tx">
<div class="c"><h2>📋 Буфер телефона → ПК</h2>
<textarea id="p" placeholder="Нажмите и удерживайте здесь → «Вставить»"></textarea>
<div id="st" class="s">Текст или картинка сразу окажется в буфере компьютера</div></div>
<div class="c" id="pc"><h2>💻 Буфер ПК → телефон</h2>
<pre id="clip" class="s">…</pre><img id="ci" alt="Картинка из буфера ПК">
<div class="row"><button class="b" id="cc">Скопировать</button><a class="b b2" id="cs" download style="display:none;text-align:center;text-decoration:none">Сохранить картинку</a></div>
<div id="cst" class="s" style="margin-top:6px">Обновляется само: скопируйте что-нибудь на ПК (Ctrl+C) — появится здесь.</div>
<div id="msgs"></div></div>
<div class="c"><h2>📤 Фото и файлы → ПК</h2>
<label class="b" for="files">📷 Выбрать фото, видео или файлы</label><input type="file" id="files" multiple hidden>
<div class="bar"><i id="pb"></i></div><div class="s" id="ps">Сохраняются в «Загрузки → DeskPilot» на компьютере</div><div id="sent"></div></div>
<div class="c" id="fc"><h2>📥 Файлы с ПК</h2><div id="th" class="fl"></div><div id="fl" class="s">Пока нет — перетащите файлы в DeskPilot → «Телефон» на компьютере.</div></div>
</div></div><script>
const $=(i)=>document.getElementById(i),p=$('p');let clip='',clipId=-1,img=0,nFiles=-1;
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
function show(id,t,ok){$(id).textContent=t;$(id).className=ok?'ok':'er';}
function flash(id){const e=$(id);e.classList.remove('new');void e.offsetWidth;e.classList.add('new');}
async function sendText(t){if(!t||!t.trim())return;const r=await fetch('/api/text',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:t})});
r.ok?show('st','✓ В буфере ПК ('+t.length+' симв.)',true):show('st','Не получилось — обновите страницу',false);if(r.ok){p.value='';p.blur();}}
async function sendImage(f){show('st','Отправляю картинку…',true);const r=await fetch('/api/upload?clip=1&name='+encodeURIComponent(f.name||'image.png'),{method:'POST',body:f});
r.ok?show('st','✓ Картинка в буфере ПК',true):show('st','Не получилось',false);}
p.addEventListener('paste',(e)=>{const d=e.clipboardData;if(!d)return;const im=[...d.files||[]].find(f=>f.type.startsWith('image/'));
if(im){e.preventDefault();sendImage(im);return;}const t=d.getData('text');if(t){e.preventDefault();sendText(t);}});
let timer;p.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>sendText(p.value),700);});
function copy(t,id){if(!t)return;try{navigator.clipboard.writeText(t).then(()=>show(id,'✓ Скопировано в буфер телефона',true),()=>fallback(t,id));}catch(e){fallback(t,id);}}
function fallback(t,id){const a=el('textarea');a.value=t;a.style.position='fixed';a.style.opacity='0';document.body.append(a);a.focus();a.select();
let ok=false;try{ok=document.execCommand('copy');}catch(e){}a.remove();show(id,ok?'✓ Скопировано в буфер телефона':'Выделите текст и скопируйте вручную',ok);}
$('cc').onclick=()=>copy(clip,'cst');
async function state(){if(document.hidden)return;try{const r=await fetch('/api/state');if(r.status===401)return location.reload();const d=await r.json();
if(d.clipId!==clipId){if(clipId>=0)flash('pc');clipId=d.clipId;clip=d.clip||'';img=d.img;
$('clip').textContent=img?'(в буфере ПК картинка)':(clip?clip.slice(0,5000):'(пусто)');$('cc').style.display=img?'none':'';
$('ci').style.display=img?'block':'none';$('cs').style.display=img?'block':'none';
if(img){$('ci').src='/api/clipimage?i='+img;$('cs').href='/api/clipimage?i='+img;$('cs').download='pc-clipboard-'+img+'.png';}}
$('msgs').replaceChildren(...d.messages.map(m=>{const e=el('div','it'),t=el('pre','g',m.text),b=el('button','b b2','Копировать');t.style.whiteSpace='pre-wrap';
b.style.width='auto';b.style.marginTop='0';b.onclick=()=>copy(m.text,'cst');e.append(t,b);return e;}));
if(d.files.length!==nFiles){if(nFiles>=0&&d.files.length>nFiles)flash('fc');nFiles=d.files.length;
$('th').replaceChildren(...d.files.filter(f=>f.image).slice(0,12).map(f=>{const a=el('a');a.href='/api/file?id='+f.id;a.download=f.name;a.style.width='31%';
const i=el('img','th');i.loading='lazy';i.src='/api/file?inline=1&id='+f.id;a.append(i);return a;}));
if(d.files.length){$('fl').className='';$('fl').replaceChildren(...d.files.map(f=>{const e=el('div','it'),a=el('a','g',f.name),s=el('span','s',(f.size/1048576).toFixed(1)+' МБ');
a.href='/api/file?id='+f.id;a.download=f.name;e.append(a,s);return e;}));}
else{$('fl').className='s';$('fl').textContent='Пока нет — перетащите файлы в DeskPilot → «Телефон» на компьютере.';}}}catch(e){}}
$('files').onchange=()=>{const fs=[...$('files').files];if(!fs.length)return;let i=0;const total=fs.reduce((a,f)=>a+f.size,0)||1;let done=0;
const next=()=>{if(i>=fs.length){show('ps','✓ На компьютере: '+fs.length+' шт.',true);$('files').value='';return;}
const f=fs[i++];const x=new XMLHttpRequest();x.open('POST','/api/upload?name='+encodeURIComponent(f.name||'file'));
x.upload.onprogress=(e)=>{$('pb').style.width=Math.round(100*(done+e.loaded)/total)+'%';$('ps').textContent='Отправляю '+i+' из '+fs.length+': '+f.name;$('ps').className='s';};
x.onload=()=>{done+=f.size;if(x.status!==200){show('ps','Ошибка: '+x.responseText,false);return;}$('pb').style.width=Math.round(100*done/total)+'%';
$('sent').prepend(el('div','it s','✓ '+f.name));next();};x.onerror=()=>show('ps','Связь прервалась — проверьте Wi-Fi',false);x.send(f);};next();};
document.addEventListener('visibilitychange',state);state();setInterval(state,2000);
// ---- Пульт ----
let tab=location.hash==='#remote'?2:1,dragging=false,vol=null;
function setTab(n){tab=n;$('t1').className=n===1?'on':'';$('t2').className=n===2?'on':'';$('tx').className=n===1?'':'hide';$('rm').className=n===2?'':'hide';
history.replaceState(null,'',n===2?'#remote':location.pathname+location.search);if(n===2)rs();}
$('t1').onclick=()=>setTab(1);$('t2').onclick=()=>setTab(2);
async function cmd(body,sid){try{const r=await fetch('/api/remote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
if(r.status===401)return location.reload();const d=await r.json();if(!r.ok){if(sid)show(sid,d.error||'Ошибка',false);return null;}
if(sid&&typeof d.result==='string')show(sid,'✓ '+d.result,true);setTimeout(rs,300);return d.result;}catch(e){if(sid)show(sid,'Нет связи с ПК',false);return null;}}
const dur=(s)=>{const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h?h+' ч '+m+' мин':m+' мин';};
function drawVol(v){if(!v||typeof v!=='object')return;vol=v;$('mute').textContent=v.muted?'🔇':'🔊';$('volv').textContent=v.muted?'выкл':v.level+'%';if(!dragging)$('vol').value=v.level;}
async function rs(){if(document.hidden||tab!==2)return;try{const r=await fetch('/api/remote');if(r.status===401)return location.reload();const d=await r.json();
$('host').textContent='💻 '+d.host;$('cpu').textContent=d.cpu+'%';$('cpub').style.width=d.cpu+'%';$('ram').textContent=d.ram+'%';$('ramb').style.width=d.ram+'%';
$('win').textContent=d.window?'Активно: '+d.window:'';$('up').textContent='Работает '+dur(d.uptime);drawVol(d.volume);
if(d.pending){$('pd').style.display='';$('pdt').textContent=(d.pending.action==='shutdown'?'⏻ Выключение':'🔄 Перезагрузка')+' через '+d.pending.left+' с';}
else $('pd').style.display='none';}catch(e){$('win').textContent='Нет связи с ПК';}}
document.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>cmd({action:'media',key:b.dataset.k}));
document.querySelectorAll('[data-d]').forEach(b=>b.onclick=async()=>{const l=Math.max(0,Math.min(100,(vol?vol.level:50)+Number(b.dataset.d)));drawVol(await cmd({action:'volume',level:l}));});
$('mute').onclick=async()=>drawVol(await cmd({action:'volume',muted:!(vol&&vol.muted)}));
let vt;$('vol').oninput=()=>{dragging=true;$('volv').textContent=$('vol').value+'%';clearTimeout(vt);vt=setTimeout(()=>cmd({action:'volume',level:Number($('vol').value)}),120);};
$('vol').onchange=async()=>{clearTimeout(vt);dragging=false;drawVol(await cmd({action:'volume',level:Number($('vol').value)}));};
$('kb').onclick=async()=>{const t=$('kt').value;if(!t)return;if(await cmd({action:'type',text:t,enter:$('ke').checked},'ks'))$('kt').value='';};
$('lock').onclick=()=>cmd({action:'lock'},'pws');$('moff').onclick=()=>cmd({action:'monitor_off'},'pws');
$('slp').onclick=()=>{if(confirm('Отправить компьютер в сон?'))cmd({action:'sleep'},'pws');};
function power(a){const d=Number($('dl').value),w=a==='shutdown'?'Выключить':'Перезагрузить';
if(confirm(w+' компьютер '+(d?$('dl').selectedOptions[0].text.toLowerCase():'сразу')+'?'))cmd({action:a,delay:d},'pws');}
$('off').onclick=()=>power('shutdown');$('rst').onclick=()=>power('restart');$('pdc').onclick=()=>cmd({action:'cancel'},'pws');
document.addEventListener('visibilitychange',rs);setTab(tab);setInterval(rs,2000);
</script></body></html>`;
}

const app = hub;
const paste = hub;

module.exports = { login, app, paste };
