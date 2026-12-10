'use strict';
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');
const name = 'Opervia';
// Keep the original application ID so existing Windows shortcuts remain associated.
const appId = 'com.opervia.desktop.pilot';
const icon = join(__dirname, 'assets', 'opervia.png');
const windowsIcon = join(__dirname, 'assets', 'opervia.ico');
function applyAppBranding(app, platform = process.platform) {
  // Display-name changes must never redirect existing endpoint or encrypted profile data.
  const paths = ['userData', 'sessionData'].map(key => [key, app.getPath(key)]);
  for (const [key, path] of paths) {
    mkdirSync(path, { recursive: true });
    app.setPath(key, path);
  }
  app.setName(name);
  if (platform === 'win32') app.setAppUserModelId(appId);
}
function applyWindowBranding(window, app, platform = process.platform, executable = process.execPath) {
  if (platform !== 'win32') return;
  // The dev executable is Electron, so explicitly tell Explorer how to relaunch Opervia.
  // Packaged installs already have a branded executable and matching NSIS shortcut.
  window.setAppDetails({
    appId,
    relaunchDisplayName: name,
    relaunchCommand: app.isPackaged ? `"${executable}"` : `"${executable}" "${app.getAppPath()}"`,
    appIconPath: app.isPackaged ? executable : windowsIcon,
    appIconIndex: 0,
  });
}
module.exports = { name, appId, icon, applyAppBranding, applyWindowBranding };
