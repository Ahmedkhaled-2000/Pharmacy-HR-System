const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sentinelApi', {
  getInitialState: () => ipcRenderer.invoke('sentinel:get-state'),
  verifyPassword: (password) => ipcRenderer.invoke('sentinel:verify-password', password),
  lockSettings: () => ipcRenderer.invoke('sentinel:lock-settings'),
  triggerHeal: () => ipcRenderer.invoke('sentinel:trigger-heal'),
  runDiagnose: () => ipcRenderer.invoke('sentinel:run-diagnose'),
  scanLan: () => ipcRenderer.invoke('sentinel:scan-lan'),
  saveSettings: (settings, password) => ipcRenderer.invoke('sentinel:save-settings', { settings, password }),
  setCloudPort80: (serverIp, serverPort, password) => ipcRenderer.invoke('sentinel:set-cloud-port', { serverIp, serverPort, password }),
  syncTime: () => ipcRenderer.invoke('sentinel:sync-time'),
  syncUsers: () => ipcRenderer.invoke('sentinel:sync-users'),
  runCommands: () => ipcRenderer.invoke('sentinel:run-commands'),
  clearLogs: (password) => ipcRenderer.invoke('sentinel:clear-logs', { password }),
  rebootDevice: (target, password) => ipcRenderer.invoke('sentinel:reboot-device', { target, password }),
  checkUpdate: () => ipcRenderer.invoke('sentinel:check-update'),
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
