// Значок в трее и его меню.
const { Tray, Menu, nativeImage } = require('electron');
const path = require('path');

let tray = null;
let state = null;

function create(ctx, modules, started, quit) {
  state = { ctx, modules, started, quit };
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('DeskPilot');
  tray.on('click', () => ctx.showMain());
  refresh();
}

function refresh() {
  if (!tray || !state) return;
  const { ctx, modules, started, quit } = state;
  const items = [{ label: 'Открыть DeskPilot', click: () => ctx.showMain() }, { type: 'separator' }];
  if (started.has('timeline')) {
    const paused = ctx.settings.get().timeline.paused;
    items.push({
      label: paused ? 'Таймлайн: продолжить запись' : 'Таймлайн: пауза',
      click: () => modules.timeline.api.setPaused(!paused),
    });
  }
  if (started.has('clipboard')) {
    items.push({ label: 'Буфер обмена: история', click: () => modules.clipboard.api.showPopup() });
  }
  if (started.has('voice')) {
    items.push({ label: 'Голосовой ввод: старт/стоп', click: () => modules.voice.api.toggle() });
  }
  if (started.has('vpn')) {
    const on = ctx.settings.get().vpn.mainOn;
    items.push({ label: on ? 'VPN: выключить' : 'VPN: включить', click: () => modules.vpn.api.toggleMain() });
  }
  if (started.has('battery')) {
    items.push({ label: 'Заряд устройств', click: () => modules.battery.api.showOverlay() });
  }
  if (started.has('jarvis')) {
    items.push({ label: 'Jarvis: слушать', click: () => modules.jarvis.api.activate() });
  }
  items.push({ type: 'separator' }, { label: 'Выход', click: quit });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

module.exports = { create, refresh };
