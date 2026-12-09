'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('operviaSetup', Object.freeze({
  read: () => ipcRenderer.invoke('setup:read'),
  openOffline: () => ipcRenderer.invoke('setup:offline'),
  connect: (origin) => ipcRenderer.invoke('setup:connect', origin),
}));
