'use strict';
const { app, BrowserWindow, Menu, ipcMain, session, dialog, powerMonitor } = require('electron');
const { readFileSync, writeFileSync, renameSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { normalizeOrigin, sameOrigin } = require('./origin.cjs');
const { ProfileManager } = require('./profile-manager.cjs');
const { DesktopApi } = require('./draft-client.cjs');
const { AutoSync } = require('./auto-sync.cjs');
const { checkReady, connectionMessage } = require('./connection-check.cjs');
const { icon, applyAppBranding, applyWindowBranding } = require('./branding.cjs');
let manager, autoSync, syncTimer, offline = null;
const offlinePath = join(__dirname, 'offline.html');
const offlineUrl = pathToFileURL(offlinePath).href;
let setup = null;
let connected = null;
let connecting = false;
let status = '';
const setupPath = join(__dirname, 'setup.html');
const setupUrl = pathToFileURL(setupPath).href;
const configFile = () => join(app.getPath('userData'), 'endpoint.json');
function savedOrigin() {
  try { return normalizeOrigin(JSON.parse(readFileSync(configFile(), 'utf8')).origin); }
  catch { return ''; }
}
function saveOrigin(origin) {
  mkdirSync(app.getPath('userData'), { recursive: true });
  const temp = `${configFile()}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify({ origin }), { mode: 0o600, flag: 'wx' });
  renameSync(temp, configFile());
}
function harden(window, allowed) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault(); });
  window.webContents.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault(); });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
}
function showSetup(message = '') {
  status = message;
  if (setup && !setup.isDestroyed()) { setup.show(); setup.focus(); return; }
  setup = new BrowserWindow({ width: 620, height: 480, minWidth: 460, minHeight: 420,
    title: 'Opervia connection', icon, show: false, webPreferences: { preload: join(__dirname, 'setup-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      partition: `setup-${randomUUID()}` } });
  applyWindowBranding(setup, app);
  harden(setup, (url) => url === setupUrl);
  setup.on('closed', () => { setup = null; });
  void setup.loadFile(setupPath);
  setup.show();
}
function checkSetup(event) {
  if (!setup || event.sender !== setup.webContents || event.senderFrame !== setup.webContents.mainFrame || event.senderFrame.url !== setupUrl) {
    throw new Error('Unauthorized setup request');
  }
}
function connectedApi() {
  if (!connected || connected.isDestroyed()) throw new Error('Connect and sign in to the ERP first');
  const origin = normalizeOrigin(new URL(connected.webContents.getURL()).origin);
  const browserSession = connected.webContents.session;
  return new DesktopApi(origin, (url, options) => browserSession.fetch(url, options));
}
function requireProfile() {
  if (!manager.active) throw new Error('Unlock a local profile first');
  return manager.active.profile;
}
function showOffline() {
  if (offline && !offline.isDestroyed()) { offline.show(); offline.focus(); return; }
  offline = new BrowserWindow({ ...(connected && !connected.isDestroyed() ? { parent: connected, modal: true } : {}), width: 980, height: 850, minWidth: 560, minHeight: 520,
    title: 'Opervia offline drafts', icon, show: false, webPreferences: { preload: join(__dirname, 'offline-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      devTools: !app.isPackaged, partition: `offline-${randomUUID()}` } });
  applyWindowBranding(offline, app);
  harden(offline, url => url === offlineUrl);
  offline.on('close', () => { autoSync?.cancel(); manager.requestLock(); });
  offline.on('closed', () => { offline = null; });
  void offline.loadFile(offlinePath);
  offline.show();
}
function installOfflineHandlers() {
  const handle = (name, fn) => ipcMain.handle(`offline:${name}`, async (event, ...args) => {
    if (!offline || event.sender !== offline.webContents || event.senderFrame !== offline.webContents.mainFrame || event.senderFrame.url !== offlineUrl) throw new Error('Unauthorized offline request');
    try { return { ok: true, ...(await manager.run(() => fn(...args))) }; }
    catch { return { ok: false, message: 'Operation unavailable. Check profile passphrase, authorization, current ERP user, server connection and draft values.' }; }
  });
  // Reads are synchronous; polling must not contend with network operations.
  ipcMain.handle('offline:read', event => {
    if (!offline || event.sender !== offline.webContents || event.senderFrame !== offline.webContents.mainFrame || event.senderFrame.url !== offlineUrl) throw new Error('Unauthorized offline request');
    try { return { ok: true, state: { ...manager.status(), sync: autoSync.status } }; } catch { return { ok: false, message: 'Profile unavailable' }; }
  });
  handle('enroll', async passphrase => ({ state: await manager.enroll(connectedApi(), passphrase) }));
  handle('unlock', (entry, passphrase) => ({ state: manager.unlock(entry, passphrase) }));
  handle('lock', () => { autoSync.cancel(); manager.lock(); return {}; });
  handle('save', draft => ({ commandId: requireProfile().queueDraft(draft) }));
  handle('inspect', id => ({ detail: requireProfile().inspectDraft(id) }));
  handle('refresh', async () => ({ authorization: await requireProfile().refreshLease(connectedApi()) }));
  handle('backup', async () => {
    const choice = await dialog.showOpenDialog(offline, { title: 'Choose backup destination', properties: ['openDirectory'] });
    if (choice.canceled) throw new Error('Backup cancelled');
    return { directory: await manager.backup(choice.filePaths[0]) };
  });
  handle('restore', async passphrase => {
    const choice = await dialog.showOpenDialog(offline, { title: 'Select a retired device draft backup folder', properties: ['openDirectory'] });
    if (choice.canceled) throw new Error('Restore cancelled');
    return { state: manager.restore(choice.filePaths[0], passphrase) };
  });
  handle('catalog-refresh', async () => ({ catalog: await requireProfile().refreshCatalog(connectedApi()) }));
  handle('catalog-search', query => ({ items: requireProfile().searchCatalog(query) }));
  handle('sync', async () => ({ outcome: await requireProfile().sync(connectedApi()) }));
}
async function connect(value) {
  const origin = normalizeOrigin(value);
  if (manager?.active || manager?.busy) throw new Error('Lock the offline profile before changing endpoints');
  if (connecting) throw new Error('Connection already in progress');
  connecting = true;
  let candidate;
  try {
    // A fresh in-memory browser partition prevents a previous endpoint's cookies or storage being reused.
    const partition = `erp-${randomUUID()}`;
    const isolated = session.fromPartition(partition);
    isolated.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !(sameOrigin(details.url, origin) || details.url.startsWith('data:') || details.url.startsWith(`blob:${origin}/`)) });
    });
    await checkReady(origin, (url, options) => isolated.fetch(url, options));
    candidate = new BrowserWindow({ width: 1360, height: 900, minWidth: 900, minHeight: 600,
      show: false, title: 'Opervia', icon, webPreferences: { partition, sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, devTools: !app.isPackaged } });
    applyWindowBranding(candidate, app);
    harden(candidate, (url) => sameOrigin(url, origin));
    await candidate.loadURL(origin);
    saveOrigin(origin);
    const previous = connected;
    connected = candidate;
    const current = candidate;
    connected.on('closed', () => { if (connected === current) { connected = null; autoSync?.cancel(); manager?.requestLock(); if (offline && !offline.isDestroyed()) offline.close(); } });
    if (offline && !offline.isDestroyed()) offline.close();
    connected.show();
    if (previous && !previous.isDestroyed()) previous.destroy();
    if (setup && !setup.isDestroyed()) setup.close();
    status = '';
  } catch (error) {
    if (candidate && !candidate.isDestroyed()) candidate.destroy();
    throw error;
  } finally { connecting = false; }
}
applyAppBranding(app);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (connected && !connected.isDestroyed()) { connected.show(); connected.focus(); } else showSetup(); });
  app.whenReady().then(() => {
    manager = new ProfileManager(join(app.getPath('userData'), 'draft-profiles'));
    autoSync = new AutoSync(manager, connectedApi);
    installOfflineHandlers();
    syncTimer = setInterval(() => { void autoSync.tick(); }, 15000);
    powerMonitor.on('lock-screen', () => { autoSync.cancel(); manager.requestLock(); if (offline && !offline.isDestroyed()) offline.close(); });
    powerMonitor.on('suspend', () => { autoSync.cancel(); manager.requestLock(); if (offline && !offline.isDestroyed()) offline.close(); });
    ipcMain.handle('setup:offline', event => { checkSetup(event); showOffline(); });
    ipcMain.handle('setup:read', (event) => { checkSetup(event); return { origin: savedOrigin(), status }; });
    ipcMain.handle('setup:connect', async (event, origin) => { checkSetup(event); try { await connect(origin); return { ok: true }; } catch (error) { return { ok: false, message: connectionMessage(error) }; } });
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Opervia', submenu: [
      { label: 'Connection settings…', click: () => showSetup() },
      { label: 'Offline draft center…', click: () => showOffline() },
      { label: 'Disconnect and clear session', click: () => { autoSync.cancel(); manager.requestLock(); void manager.run(() => manager.lock()).then(async () => { if (offline && !offline.isDestroyed()) offline.destroy(); if (connected && !connected.isDestroyed()) { const previous = connected; connected = null; showSetup('Disconnected. Sign in again to reconnect.'); const priorSession = previous.webContents.session; previous.destroy(); await priorSession.clearStorageData(); await priorSession.clearCache(); } else showSetup(); }).catch(() => dialog.showErrorBox('Opervia', 'Profile is locking. After the current operation stops, choose Disconnect again to clear the ERP session.')); } },
      { type: 'separator' }, { role: 'quit' }
    ] }, { role: 'viewMenu' }]));
    showSetup();
  }).catch(() => { dialog.showErrorBox('Opervia', 'Desktop startup failed.'); app.quit(); });
  app.on('before-quit', () => { clearInterval(syncTimer); autoSync?.cancel(); manager?.requestLock(); });
  app.on('window-all-closed', () => app.quit());
}
