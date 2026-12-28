// Оболочка интерфейса: боковая панель, переключение модулей, тема, события из главного процесса.
import { h, icon, toast } from './util.js';

// Файл, брошенный мимо зоны приёма, не должен открываться вместо интерфейса.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

export const MODULES = [
  { id: 'timeline', title: 'Таймлайн дня' },
  { id: 'clipboard', title: 'Буфер обмена' },
  { id: 'voice', title: 'Голосовой ввод' },
  { id: 'habits', title: 'Привычки' },
  { id: 'disk', title: 'Диск' },
  { id: 'startup', title: 'Автозагрузка' },
  { id: 'vpn', title: 'VPN' },
  { id: 'localai', title: 'Локальный ИИ' },
  { id: 'music', title: 'Музыка' },
  { id: 'battery', title: 'Заряд устройств' },
  { id: 'phone', title: 'Телефон' },
  { id: 'jarvis', title: 'Jarvis' },
  { id: 'launcher', title: 'Лаунчер' },
  { id: 'screentext', title: 'Текст с экрана' },
  { id: 'network', title: 'Сеть' },
  { id: 'gamemode', title: 'Игровой режим' },
  { id: 'hwmon', title: 'Игровой ПК' },
  { id: 'battles', title: 'Журнал боёв' },
  { id: 'moments', title: 'Моменты' },
  { id: 'backup', title: 'Резервные копии' },
  { id: 'updates', title: 'Обновления' },
];

const state = { settings: null, route: null, view: null };
const viewEl = document.getElementById('view');
const media = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const t = state.settings.theme;
  document.documentElement.dataset.theme = t === 'system' ? (media.matches ? 'dark' : 'light') : t;
}

function enabledModules() {
  return MODULES.filter((m) => state.settings.modules[m.id]);
}

function renderNav() {
  const nav = document.getElementById('nav');
  nav.replaceChildren(...enabledModules().map((m) =>
    h('button.nav-item', { 'data-route': m.id, onclick: () => go(m.id) }, icon(m.id), m.title)));
  const s = document.getElementById('nav-settings');
  s.replaceChildren(icon('settings'), 'Настройки');
  s.onclick = () => go('settings');
  for (const b of document.querySelectorAll('.nav-item')) b.classList.toggle('active', b.dataset.route === state.route);
}

async function loadView(id) {
  if (id === 'settings') {
    const mod = await import('app://local/renderer/settings.js');
    return mod.default;
  }
  const mod = await import(`app://local/modules/${id}/view.js`);
  return mod.default;
}

export async function go(route) {
  if (route !== 'settings' && !state.settings.modules[route]) route = enabledModules()[0]?.id || 'settings';
  if (state.view && state.view.unmount) state.view.unmount();
  state.route = route;
  renderNav();
  // Каждому разделу — свой контейнер: запоздалая отрисовка старого раздела попадёт в отсоединённый элемент.
  const container = h('div');
  viewEl.replaceChildren(container);
  try {
    const view = await loadView(route);
    if (state.route !== route) return;
    state.view = view;
    await view.mount(container, { settings: state.settings, updateSettings });
  } catch (e) {
    container.replaceChildren(h('div.empty', 'Не удалось открыть раздел: ' + (e.message || e)));
  }
  try { localStorage.setItem('route', route); } catch { /* не критично */ }
}

export async function updateSettings(patch) {
  state.settings = await window.api.invoke('settings:update', patch);
  return state.settings;
}

window.api.on('evt', ({ module, type, data }) => {
  if (module === 'app') {
    if (type === 'settings') {
      if (!state.settings) return; // интерфейс ещё не загрузил настройки
      const modulesChanged = JSON.stringify(data.modules) !== JSON.stringify(state.settings.modules);
      state.settings = data;
      applyTheme();
      if (modulesChanged) renderNav();
    }
    if (type === 'navigate') go(data);
    if (type === 'error') toast(data, 'error');
    return;
  }
  if (state.route === module && state.view && state.view.onEvent) state.view.onEvent(type, data);
});

media.addEventListener('change', () => state.settings && applyTheme());

(async function init() {
  // Версия не критична для первого экрана — запрашиваем параллельно и не ждём её.
  window.api.invoke('app:info').then((info) => {
    document.getElementById('app-version').textContent = `v${info.version}`;
  }).catch(() => {});
  state.settings = await window.api.invoke('settings:get');
  applyTheme();
  let start = 'timeline';
  try { start = localStorage.getItem('route') || start; } catch { /* по умолчанию */ }
  go(start);
})();
