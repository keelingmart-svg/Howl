const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('howlDesktop', {
  isElectron: true,
  platform: process.platform,
  getHostInfo: () => ipcRenderer.invoke('howl:get-host-info'),
  openDataFolder: () => ipcRenderer.invoke('howl:open-data-folder'),
});
