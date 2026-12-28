// Мост между интерфейсом и главным процессом: только явно разрешённые каналы.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = new Set(['settings:get', 'settings:update', 'app:info', 'app:openData', 'app:modernMenu', 'mod']);
const SEND = new Set(['voice:result', 'voice:partial', 'voice:state', 'popup:choose', 'popup:close', 'jarvis:ear', 'jarvis:detail-close']);
const ON = new Set(['evt', 'voice:cmd', 'popup:data', 'jarvis:cmd', 'jarvis:overlay', 'jarvis:detail', 'battery:overlay', 'hwmon:overlay', 'hwmon:net']);

contextBridge.exposeInMainWorld('api', {
  invoke(channel, ...args) {
    if (!INVOKE.has(channel)) throw new Error('Канал запрещён: ' + channel);
    return ipcRenderer.invoke(channel, ...args);
  },
  mod(id, method, ...args) {
    return ipcRenderer.invoke('mod', id, method, ...args);
  },
  send(channel, data) {
    if (!SEND.has(channel)) throw new Error('Канал запрещён: ' + channel);
    ipcRenderer.send(channel, data);
  },
  // Путь к файлу, перетащенному в окно (в Electron 32+ у File больше нет поля path).
  filePath(file) {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
  on(channel, fn) {
    if (!ON.has(channel)) throw new Error('Канал запрещён: ' + channel);
    const handler = (_e, data) => fn(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
