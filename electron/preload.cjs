const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('howlDesktop', {
  isElectron: true,
  platform: process.platform,
  getHostInfo: () => ipcRenderer.invoke('howl:get-host-info'),
  openDataFolder: () => ipcRenderer.invoke('howl:open-data-folder'),
  notify: (payload) => ipcRenderer.invoke('howl:notify', payload),
  onNotificationClick: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, channelId) => {
      if (typeof channelId === 'string') {
        callback(channelId);
      }
    };
    ipcRenderer.on('howl:notification-click', listener);
    return () => {
      ipcRenderer.removeListener('howl:notification-click', listener);
    };
  },
});
