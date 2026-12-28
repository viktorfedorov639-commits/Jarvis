// Раздел «Телефон»: обмен с Realme по Wi-Fi (страница в браузере телефона) и по Bluetooth.
import { h, call, toast, fmtBytes } from '../../renderer/util.js';

let root = null;
let ov = null;

async function act(m, ...a) {
  ov = await call('phone', m, ...a);
  render();
}

// LocalSend: телефон с приложением LocalSend видит ПК в меню «Поделиться» и наоборот.
function lsCard() {
  const ls = ov.localsend || {};
  const progress = (x, total) => `${fmtBytes(x)} из ${fmtBytes(total)} (${total ? Math.round((x / total) * 100) : 0}%)`;
  if (!ls.enabled) {
    return h('div.card',
      h('h2', 'LocalSend'),
      h('div.sub', 'Поставьте на телефон бесплатное приложение LocalSend (Google Play) — и DeskPilot появится в нём как компьютер. Файлы и текст с телефона отправляются через обычное меню «Поделиться», страницу открывать не нужно. С ПК на телефон — кнопкой здесь.'),
      h('button.btn.primary', { style: { marginTop: '12px' }, onclick: () => act('setLocalSend', true) }, 'Включить LocalSend'));
  }
  const peers = ls.peers || [];
  return h('div.card',
    h('div.row.between', h('h2', { style: { margin: 0 } }, 'LocalSend'),
      h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: ls.running ? 'var(--ok)' : 'var(--danger)', display: 'inline-block' } }), ls.running ? 'Работает' : 'Не запущен')),
    h('div.sub', { style: { margin: '8px 0' } }, `На телефоне в LocalSend этот ПК называется «${ls.alias || '…'}».`),
    ls.error ? h('div', { style: { color: 'var(--warn)', marginBottom: '8px' } }, ls.error) : '',
    ls.receiving ? h('div', { style: { marginBottom: '8px' } }, `📥 Принимаю от ${ls.receiving.peer}: ${progress(ls.receiving.received, ls.receiving.total)}`) : '',
    ls.sending ? h('div', { style: { marginBottom: '8px' } }, `📤 ${ls.sending.peer}: ${ls.sending.file || 'жду согласия на телефоне…'} — ${progress(ls.sending.done, ls.sending.total)}`) : '',
    h('div.label', 'Устройства рядом'),
    peers.length
      ? h('div.list', peers.map((p) => h('div.list-item',
        h('div.grow', h('div', p.alias), h('div.sub', { style: { fontSize: '12px' } }, `${p.deviceModel || p.deviceType || ''} · ${p.ip}`)),
        h('button.btn.small.primary', { disabled: !!ls.sending, onclick: () => call('phone', 'lsSend', p.fingerprint).then((r) => r && toast('Отправлено')).catch((e) => toast(e.message, 'error')) }, 'Отправить файлы…'))))
      : h('div.sub', 'Пока никого. Откройте LocalSend на телефоне (в той же сети) и нажмите «Обновить».'),
    h('div.row', { style: { marginTop: '10px', flexWrap: 'wrap' } },
      h('button.btn.small', { onclick: () => act('lsRefresh') }, 'Обновить'),
      ls.trusted ? h('button.btn.small', { onclick: () => confirm('Снова спрашивать разрешение у всех устройств?') && act('lsForgetTrusted') }, `Забыть доверенные (${ls.trusted})`) : '',
      h('button.btn.small', { onclick: () => act('setLocalSend', false) }, 'Выключить')),
    h('div.sub', { style: { marginTop: '10px', fontSize: '12px' } },
      'Первый раз Windows спросит про брандмауэр — разрешите доступ в частных сетях. На Android 17 дайте LocalSend разрешение «Устройства в локальной сети».'));
}

// Отправка с ПК на телефон: файлы drag&drop, буфер обмена, текст. Первая карточка раздела.
function pcCard() {
  const txt = h('textarea.input', { rows: 3, placeholder: 'Текст для телефона — появится на странице, там его можно скопировать', style: { width: '100%' } });
  return h('div.card',
    h('h2', 'С компьютера на телефон'),
    h('div', {
      style: { border: '2px dashed var(--border)', borderRadius: '12px', padding: '14px', textAlign: 'center', marginBottom: '8px' },
      ondragover: (e) => { e.preventDefault(); e.currentTarget.style.borderColor = 'var(--accent)'; },
      ondragleave: (e) => { e.currentTarget.style.borderColor = 'var(--border)'; },
      ondrop: (e) => {
        e.preventDefault();
        e.currentTarget.style.borderColor = 'var(--border)';
        const paths = [...e.dataTransfer.files].map((f) => window.api.filePath(f)).filter(Boolean);
        if (paths.length) act('shareFiles', paths).then(() => toast(`На телефон: ${paths.length} шт.`));
      },
    },
      h('div', { style: { fontWeight: 600 } }, 'Перетащите сюда фото и файлы'),
      h('div.row', { style: { justifyContent: 'center', marginTop: '8px', flexWrap: 'wrap' } },
        h('button.btn', { onclick: () => act('shareFiles') }, 'Выбрать файлы…'),
        h('button.btn', { onclick: () => act('sendClipboard').then(() => toast('Буфер ПК отправлен на телефон')).catch((e) => toast(e.message)) }, 'Отправить буфер ПК'))),
    h('div.sub', { style: { marginBottom: '8px' } }, 'Буфер обмена ПК и так виден на странице телефона и обновляется сам; «Отправить буфер» сохраняет его там, даже если потом скопируете другое.'),
    ov.shared.length ? h('div.list', ov.shared.map((f) => h('div.list-item', h('div.grow.ellipsis', f.name), h('span.sub', fmtBytes(f.size)), h('button.icon-btn', { title: 'Убрать', onclick: () => act('unshare', f.id) }, '✕'))))
      : h('div.sub', 'Файлы появятся на странице телефона для скачивания.'),
    ov.shared.length > 1 ? h('button.btn.small', { style: { marginTop: '6px' }, onclick: () => act('clearShared') }, 'Убрать все файлы') : '',
    h('div', { style: { marginTop: '12px' } }, txt),
    h('div.row', { style: { marginTop: '6px' } },
      h('button.btn.primary', { onclick: () => txt.value.trim() && act('sendText', txt.value).then(() => toast('Отправлено на страницу телефона')) }, 'Отправить текст'),
      ov.messages.length ? h('button.btn.small', { onclick: () => act('clearMessages') }, 'Очистить') : ''));
}

// Wi-Fi: страница обмена на телефоне (QR-код, PIN, HTTPS).
function wifiCard() {
  return h('div.card',
    h('h2', 'Wi-Fi: подключить телефон'),
    ov.enabled ? h('div',
      ov.qrImg ? h('div.row', { style: { gap: '16px', alignItems: 'flex-start', marginBottom: '12px' } },
        h('img', { src: ov.qrImg, alt: 'QR-код', style: { width: '200px', height: '200px', borderRadius: '10px', background: '#fff', flex: 'none' } }),
        h('div',
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, 'Отсканируйте камерой телефона'),
          h('div.sub', 'Откроется страница обмена: буфер обмена в обе стороны (удерживайте поле → «Вставить»; буфер ПК виден сразу), фото и любые файлы — туда и обратно. Телефон подключится без PIN и запомнится.'),
          h('button.btn.small', { style: { marginTop: '10px' }, onclick: () => act('newQr') }, 'Новый QR-код'))) : '',
      h('div.sub', 'Или откройте на телефоне (в той же сети Wi-Fi) в браузере:'),
      ...ov.urls.slice(0, 3).map((u, i) => h('div', { style: { fontSize: i ? '14px' : '22px', fontWeight: 700, margin: '6px 0', userSelect: 'all' } }, u.url, i ? h('span.sub', ' · ' + u.name) : '')),
      h('div.sub', { style: { marginTop: '10px' } }, 'и введите PIN (один раз — телефон запомнится):'),
      h('div', { style: { fontSize: '34px', fontWeight: 800, letterSpacing: '8px', margin: '4px 0 10px' } }, ov.pin),
      h('div.row', { style: { flexWrap: 'wrap' } },
        h('button.btn.small', { onclick: () => act('newPin') }, 'Новый PIN'),
        h('button.btn.small', { onclick: () => act('setEnabled', false) }, 'Выключить обмен')),
      ov.tls
        ? h('div.sub', { style: { marginTop: '10px' } },
          '🔒 Соединение по HTTPS. Сертификат самоподписанный: при первом открытии браузер предупредит — «Дополнительно» → «Перейти на сайт».')
        : h('div.sub', { style: { marginTop: '10px', color: 'var(--warn)' } },
          '⚠ Обмен идёт по HTTP без шифрования: PIN и ключ телефона передаются по Wi-Fi открыто. Включайте только в своей домашней сети и не открывайте страницу в общественных Wi-Fi.'),
      tlsRow(),
      h('div.sub', { style: { marginTop: '10px' } }, 'Если Windows спросит про брандмауэр — разрешите доступ в частных сетях.'))
      : h('div',
        h('div.sub', 'Телефон открывает страницу DeskPilot в браузере: отправляет фото и файлы на ПК, передаёт текст в буфер обмена, забирает файлы и текст с ПК. Работает только в вашей сети, вход по PIN.'),
        h('button.btn.primary', { style: { marginTop: '12px' }, onclick: () => act('setEnabled', true) }, 'Включить обмен по Wi-Fi'),
        tlsRow()),
    ov.error ? h('div', { style: { color: 'var(--danger)', marginTop: '10px' } }, ov.error) : '',
    ov.devices.length ? h('div', { style: { marginTop: '12px' } },
      h('div.label', 'Подключённые телефоны'),
      h('div.list', ov.devices.map((d) => h('div.list-item', h('div.grow', d.name), h('span.sub', new Date(d.added).toLocaleDateString('ru-RU'))))),
      h('button.btn.small', { style: { marginTop: '6px' }, onclick: () => confirm('Отключить все телефоны? Им понадобится снова ввести PIN.') && act('forgetDevices') }, 'Забыть все телефоны')) : '');
}

// Шифрование страницы телефона. Сертификат самоподписанный, поэтому браузер один раз предупреждает.
function tlsRow() {
  return h('div.setting', { style: { marginTop: '10px' } },
    h('div', h('div.label', 'Шифровать соединение (HTTPS)'),
      h('div.sub', 'PIN, текст и файлы идут по Wi-Fi в зашифрованном виде. Сертификат самоподписанный: при первом открытии браузер предупредит — «Дополнительно» → «Перейти на сайт». Если выключить, всё пойдёт открытым текстом.')),
    h('input', { type: 'checkbox', checked: !!ov.tls, onchange: (e) => act('setTls', e.target.checked) }));
}

// Приложение для Android: установка прямо с этой страницы, сопряжение тем же QR, Tailscale для разных сетей.
function appCard() {
  const apkUrl = ov.enabled && ov.urls.length ? `${ov.urls[0].url}/app.apk` : '';
  return h('div.card',
    h('h2', 'Приложение для Android'),
    h('div.sub', { style: { marginBottom: '10px' } },
      'Чёрное минималистичное приложение DeskPilot: автопоиск ПК в сети, пульт, тачпад, набор текста и трансляция экрана. Сопрягается этим же QR-кодом — без ссылок и ручного ввода PIN.'),
    h('div.row', { style: { flexWrap: 'wrap', gap: '8px' } },
      h('button.btn.primary', {
        disabled: !apkUrl,
        onclick: () => apkUrl && shell.openExternal(apkUrl),
      }, 'Скачать DeskPilot.apk на телефон'),
      h('button.btn', {
        onclick: () => call('phone', 'openTailscale'),
      }, 'Скачать Tailscale')),
    h('div.sub', { style: { marginTop: '10px', fontSize: '12px' } },
      'На телефоне откройте ссылку «Скачать APK», разрешите установку из браузера и запустите приложение — оно само найдёт ПК по Wi-Fi. Чтобы управлять ПК из другой сети или когда на устройствах разные VPN, поставьте Tailscale на ПК и телефон, войдите в один аккаунт и в приложении введите адрес ПК вида 100.x.x.x — он запомнится.'));
}

function render() {
  if (!root || !ov) return;
  root.replaceChildren(
    h('div.page-head', h('h1', 'Телефон'),
      h('span.chip', h('i', { style: { width: '9px', height: '9px', borderRadius: '50%', background: ov.enabled ? 'var(--ok)' : 'var(--muted)', display: 'inline-block' } }), ov.enabled ? 'Обмен по Wi-Fi включён' : 'Обмен по Wi-Fi выключен')),
    h('div.grid.cols-2',
      pcCard(),
      wifiCard(),
      h('div.card',
        h('h2', 'Bluetooth'),
        h('div.sub', 'Передача файлов средствами Windows. Телефон должен быть сопряжён с ПК (Параметры → Bluetooth) — дальше он подключается сам.'),
        h('div.row', { style: { marginTop: '12px', flexWrap: 'wrap' } },
          h('button.btn.primary', { onclick: () => call('phone', 'bluetooth') }, 'Отправить или принять файл'),
          h('button.btn', { onclick: () => call('phone', 'openBluetoothSettings') }, 'Параметры Bluetooth')),
        h('div.sub', { style: { marginTop: '10px' } }, 'Чтобы принять файл с телефона: нажмите кнопку → «Получать файлы», затем на телефоне «Поделиться» → Bluetooth → ваш ПК.')),
      lsCard(),
      h('div.card',
        h('h2', 'С телефона на компьютер'),
        h('div.row.between', h('div.sub.ellipsis', ov.inboxDir), h('button.btn.small', { onclick: () => call('phone', 'openInbox') }, 'Открыть папку')),
        ov.inbox.length ? h('div.list', { style: { marginTop: '8px' } }, ov.inbox.map((f) => h('div.list-item', { style: { cursor: 'pointer' }, title: 'Открыть', onclick: () => call('phone', 'openReceived', f.name) }, h('div.grow.ellipsis', f.name), h('span.sub', fmtBytes(f.size) + ' · ' + new Date(f.ts).toLocaleTimeString('ru-RU')))))
          : h('div.sub', { style: { marginTop: '8px' } }, 'Файлы с телефона сохраняются сюда. Текст с телефона сразу попадает в буфер обмена (и в историю буфера).'))));
}

export default {
  async mount(el) {
    root = el;
    ov = await call('phone', 'overview');
    render();
  },
  unmount() {
    root = null;
  },
  onEvent(type, data) {
    if (type === 'state') {
      ov = data;
      render();
    }
    if (type === 'lsProgress' && ov && ov.localsend) {
      ov.localsend.sending = data;
      render();
    }
  },
};
