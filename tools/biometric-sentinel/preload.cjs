const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sentinelApi', {
  getInitialState: () => ipcRenderer.invoke('sentinel:get-state'),
  triggerHeal: () => ipcRenderer.invoke('sentinel:trigger-heal'),
  runDiagnose: () => ipcRenderer.invoke('sentinel:run-diagnose'),
  saveSettings: (settings) => ipcRenderer.invoke('sentinel:save-settings', settings),
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
  hideToTray: () => ipcRenderer.send('window:hide-to-tray'),
  onStateChange: (callback) => {
    ipcRenderer.on('sentinel:state-change', (_event, state) => callback(state));
  },
  onLog: (callback) => {
    ipcRenderer.on('sentinel:log', (_event, entry) => callback(entry));
  }
});
