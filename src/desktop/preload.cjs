const { contextBridge, ipcRenderer } = require('electron');

// Minimal, strictly sandboxed desktop bridge for frameless native window controls
contextBridge.exposeInMainWorld('itermDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
});
