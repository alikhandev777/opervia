'use strict';
// Staging-only terminal harness. Passwords and profile passphrases are prompted, not passed as arguments.
const { randomUUID } = require('node:crypto');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { DesktopApi, DraftProfile } = require('../src/draft-client.cjs');
const { normalizeScope } = require('../src/queue-store.cjs');
const { normalizeOrigin } = require('../src/origin.cjs');
let muted = false;
const output = new Writable({ write(chunk, _encoding, callback) { if (!muted) process.stdout.write(chunk); callback(); } });
async function secret(rl, label) {
  process.stdout.write(label); muted = true;
  try { return await rl.question(''); } finally { muted = false; process.stdout.write('\n'); }
}
function sessionFetch(origin) {
  const cookies = new Map();
  return async (url, init) => {
    if (new URL(url).origin !== origin) throw new Error('Refusing another origin');
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const res = await fetch(url, { ...init, headers, redirect: 'error' });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0]; const at = pair.indexOf('=');
      const name = pair.slice(0, at), value = pair.slice(at + 1);
      if (!['erp_session', '__Host-erp_session', 'erp_csrf', '__Host-erp_csrf'].includes(name)) continue;
      if (!value || /(?:^|;)\s*Max-Age=0(?:;|$)/i.test(line)) cookies.delete(name);
      else if (/^[A-Za-z0-9._~-]+$/.test(value)) cookies.set(name, value);
      else throw new Error('Invalid session cookie encoding');
    }
    return res;
  };
}
async function main() {
  const [action, originText, organizationId, branchId, userId, providedDeviceId, draftFile] = process.argv.slice(2);
  if (!['enroll', 'refresh', 'save', 'sync', 'list', 'revoke'].includes(action) || !originText || !organizationId || !branchId || !userId || (!providedDeviceId && action !== 'enroll') || (action === 'save' && !draftFile)) {
    throw new Error('Usage: node desktop/scripts/draft-pilot.cjs <enroll|refresh|save|sync|list|revoke> <https-origin> <org-id> <branch-id> <user-id> <device-id> [draft-json-file]');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run from an interactive terminal; secrets must not be piped or supplied in arguments.');
  const origin = normalizeOrigin(originText);
  const scope = normalizeScope({ organizationId, branchId, userId, deviceId: providedDeviceId || randomUUID() });
  console.log(`Profile device ID: ${scope.deviceId}`);
  const root = join(process.env.LOCALAPPDATA || homedir(), 'OperviaDraftPilot');
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  let profile;
  try {
    const passphrase = await secret(rl, 'Local profile passphrase (12+ characters): ');
    profile = new DraftProfile(root, origin, scope, passphrase);
    if (action === 'save') { console.log('Pending draft command:', profile.queueDraft(JSON.parse(readFileSync(draftFile, 'utf8')))); return; }
    if (action === 'list') { console.log(JSON.stringify(profile.list(), null, 2)); return; }
    const api = new DesktopApi(origin, sessionFetch(origin));
    const email = await rl.question('ERP email: ');
    const password = await secret(rl, 'ERP password: ');
    const me = await api.post('/auth/login', { email, password });
    try {
      if (me?.user?.id !== scope.userId) throw new Error('ERP user does not match this local profile');
      await api.post('/auth/session/context', { organizationId: scope.organizationId, branchId: scope.branchId });
      if (action === 'enroll') console.log('Enrolled:', await profile.enroll(api));
      if (action === 'refresh') console.log('Refreshed:', await profile.refreshLease(api));
      if (action === 'sync') { console.log(await profile.sync(api)); console.log(JSON.stringify(profile.list(), null, 2)); }
      if (action === 'revoke') { await profile.revoke(api); console.log('Server profile revoked. Local pending data was preserved.'); }
    } finally {
      try { await api.post('/auth/logout'); } catch { console.error('Could not confirm server logout; session cookies are not retained locally.'); }
    }
  } finally { profile?.close(); rl.close(); }
}
main().catch((error) => { console.error(error instanceof SyntaxError ? 'Invalid draft JSON.' : error.message); process.exitCode = 1; });
