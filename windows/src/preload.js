const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('elypxse', {
  onUsbStatus: (cb) => ipcRenderer.on('usb-status', (_, data) => cb(data)),
  onVideoPacket: (cb) => ipcRenderer.on('video-packet', (_, data) => cb(data)),
  onAudioPacket: (cb) => ipcRenderer.on('audio-packet', (_, data) => cb(data)),
  onMetadata: (cb) => ipcRenderer.on('stream-metadata', (_, data) => cb(data)),
  setMode: (mode) => ipcRenderer.send('set-mode', mode),
  installWinUsbDriver: () => ipcRenderer.invoke('install-winusb-driver'),
  restoreAppleDriver: () => ipcRenderer.invoke('restore-apple-driver'),
  setAlwaysOnTop: (enabled) => ipcRenderer.send('toggle-always-on-top', enabled),
  toggleFullscreen: () => ipcRenderer.send('toggle-fullscreen'),
});
