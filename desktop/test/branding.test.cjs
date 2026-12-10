'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { name, appId, icon, applyAppBranding, applyWindowBranding } = require('../src/branding.cjs');
const pkg = require('../package.json');
test('branding preserves existing user and session data locations and application ID', () => {
  const root = mkdtempSync(join(tmpdir(), 'opervia-brand-'));
  try {
    const paths = { userData: join(root, 'existing-profile'), sessionData: join(root, 'existing-session') };
    const original = { ...paths };
    let display, id;
    applyAppBranding({ getPath: key => paths[key], setPath: (key, value) => { paths[key] = value; },
      setName: value => { display = value; }, setAppUserModelId: value => { id = value; } }, 'win32');
    assert.deepEqual(paths, original);
    assert.equal(display, 'Opervia');
    assert.equal(id, 'com.opervia.desktop.pilot');
    assert.equal(pkg.build.appId, appId);
    assert.equal(pkg.build.productName, name);
    assert.equal(pkg.build.nsis.shortcutName, name);
    assert.equal(pkg.name, 'opervia-desktop-pilot');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('taskbar relaunch identity works for development paths with spaces and packaged executable', () => {
  const calls = [];
  const window = { setAppDetails: value => calls.push(value) };
  const exe = 'C:\\Users\\Ali khan\\electron.exe';
  const appPath = 'C:\\Users\\Ali khan\\ERP\\desktop';
  applyWindowBranding(window, { isPackaged: false, getAppPath: () => appPath }, 'win32', exe);
  assert.equal(calls[0].relaunchCommand, `"${exe}" "${appPath}"`);
  assert.equal(calls[0].relaunchDisplayName, 'Opervia');
  assert.equal(calls[0].appId, appId);
  assert.equal(calls[0].appIconIndex, 0);
  assert.equal(readFileSync(calls[0].appIconPath).readUInt16LE(2), 1);
  assert.equal(readFileSync(icon).subarray(1, 4).toString(), 'PNG');
  const packaged = 'C:\\Program Files\\Opervia\\Opervia.exe';
  applyWindowBranding(window, { isPackaged: true }, 'win32', packaged);
  assert.equal(calls[1].relaunchCommand, `"${packaged}"`);
  assert.equal(calls[1].appIconPath, packaged);
  applyWindowBranding(window, {}, 'linux', exe);
  assert.equal(calls.length, 2);
});
