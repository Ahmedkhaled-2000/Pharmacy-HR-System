const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('printBridgeApi', {
  getState: () => ipcRenderer.invoke('bridge:get-state'),
  getQrSvg: (text) => ipcRenderer.invoke('bridge:get-qr-svg', text),
  refreshPrinters: () => ipcRenderer.invoke('bridge:refresh-printers'),
  discoverNetworkPrinters: () => ipcRenderer.invoke('bridge:discover-printers'),
  connectSharedPrinter: (uncPath) => ipcRenderer.invoke('bridge:connect-shared-printer', uncPath),
  reconnectCloud: () => ipcRenderer.invoke('bridge:reconnect-cloud'),
  verifyPassword: (password) => ipcRenderer.invoke('bridge:verify-password', password),
  lockSettings: () => ipcRenderer.invoke('bridge:lock-settings'),
  saveSettings: (settings, password) => ipcRenderer.invoke('bridge:save-settings', { settings, password }),
  regenerateCredentials: () => ipcRenderer.invoke('bridge:regenerate-credentials'),
  printTest: () => ipcRenderer.invoke('bridge:print-test'),
  reprintJob: (jobId) => ipcRenderer.invoke('bridge:reprint-job', jobId),
  openFirewallPort: () => ipcRenderer.invoke('bridge:open-firewall'),
  fetchCloudBranches: (serverUrl) => ipcRenderer.invoke('bridge:fetch-branches', serverUrl),
  checkUpdate: () => ipcRenderer.invoke('bridge:check-update'),
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
  hideToTray: () => ipcRenderer.send('window:hide-to-tray'),
  onStateChange: (cb) => ipcRenderer.on('bridge:state-change', (_e, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('bridge:log', (_e, entry) => cb(entry))
});
