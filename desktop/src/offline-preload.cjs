'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('operviaOffline', Object.freeze({
  read: () => ipcRenderer.invoke('offline:read'),
  enroll: (passphrase) => ipcRenderer.invoke('offline:enroll', passphrase),
  unlock: (entry, passphrase) => ipcRenderer.invoke('offline:unlock', entry, passphrase),
  lock: () => ipcRenderer.invoke('offline:lock'),
  save: (draft) => ipcRenderer.invoke('offline:save', draft),
  inspect: id => ipcRenderer.invoke('offline:inspect', id),
  refresh: () => ipcRenderer.invoke('offline:refresh'),
  backup: () => ipcRenderer.invoke('offline:backup'),
  restore: passphrase => ipcRenderer.invoke('offline:restore', passphrase),
  refreshCatalog: () => ipcRenderer.invoke('offline:catalog-refresh'),
  searchCatalog: query => ipcRenderer.invoke('offline:catalog-search', query),
  sync: () => ipcRenderer.invoke('offline:sync'),
}));
