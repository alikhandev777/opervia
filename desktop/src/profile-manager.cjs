'use strict';
const { randomUUID } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, mkdtempSync, rmSync, copyFileSync, constants, statSync } = require('node:fs');
const { join } = require('node:path');
const { normalizeScope, profileId } = require('./queue-store.cjs');
const { normalizeOrigin } = require('./origin.cjs');
const { DraftProfile, profileRoot } = require('./draft-client.cjs');

// This index contains only origin and opaque IDs. It contains no keys, names, credentials or drafts.
class ProfileManager {
  #root; #active = null; #busy = false; #lockRequested = false;
  constructor(root) { this.#root = root; mkdirSync(root, { recursive: true, mode: 0o700 }); }
  #file() { return join(this.#root, 'profiles.json'); }
  list() {
    let entries;
    try { entries = JSON.parse(readFileSync(this.#file(), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!Array.isArray(entries) || entries.length > 1000) throw new Error('Invalid profile index');
    return entries.map((entry) => ({ origin: normalizeOrigin(entry.origin), scope: normalizeScope(entry.scope) }));
  }
  #remember(entry) {
    const entries = this.list();
    if (entries.some((e) => e.origin === entry.origin && profileId(e.scope) === profileId(entry.scope))) return;
    if (entries.length >= 1000) throw new Error('Profile limit reached');
    const temporary = `${this.#file()}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify([...entries, entry]), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, this.#file());
  }
  get active() { return this.#active; }
  get busy() { return this.#busy; }
  requestLock() { if (this.#busy) this.#lockRequested = true; else this.lock(); }
  async run(action) {
    if (this.#busy) throw new Error('Another profile operation is running');
    this.#busy = true;
    try { return await action(); } finally { this.#busy = false; if (this.#lockRequested) { this.#lockRequested = false; this.lock(); } }
  }
  async enroll(api, passphrase) {
    if (this.#active) throw new Error('Lock the active profile first');
    const origin = normalizeOrigin(api.origin), me = await api.getSession();
    const base = { organizationId: me?.activeOrganization?.id, branchId: me?.activeBranch?.id, userId: me?.user?.id };
    const scope = normalizeScope({ ...base, deviceId: randomUUID() });
    if (!Array.isArray(me.permissions) || !me.permissions.includes('pos.sell')) throw new Error('POS permission required');
    // Recover a previously created profile rather than silently creating a second device.
    const prior = this.list().find(e => e.origin === origin && ['organizationId','branchId','userId'].every(k => e.scope[k] === scope[k]));
    const entry = prior ?? { origin, scope };
    const profile = new DraftProfile(this.#root, origin, entry.scope, passphrase);
    try {
      this.#remember(entry); // keep recovery index even if enrollment acknowledgement is lost
      await profile.enroll(api);
      this.#active = { ...entry, profile };
      return this.status();
    } catch (error) { profile.close(); throw error; }
  }
  unlock(entry, passphrase) {
    if (this.#active) throw new Error('Lock the active profile first');
    const origin = normalizeOrigin(entry.origin), scope = normalizeScope(entry.scope);
    if (!this.list().some(e => e.origin === origin && profileId(e.scope) === profileId(scope))) throw new Error('Unknown profile');
    if (!existsSync(join(profileRoot(this.#root, origin), profileId(scope), 'queue.sqlite'))) throw new Error('Local database missing; restore a backup');
    const profile = new DraftProfile(this.#root, origin, scope, passphrase);
    try { if (!profile.isEnrolled()) throw new Error('Finish online enrollment first'); this.#active = { origin, scope, profile }; return this.status(); }
    catch (error) { profile.close(); throw error; }
  }
  async backup(directory) {
    if (!this.#active || this.#lockRequested) throw new Error('Unlock a profile first');
    const { origin, scope, profile } = this.#active;
    const target = mkdtempSync(join(directory, 'opervia-draft-backup-'));
    try {
      await profile.backupTo(join(target, 'queue.sqlite'));
      writeFileSync(join(target, 'profile.json'), JSON.stringify({ format: 1, origin, scope }), { flag: 'wx', mode: 0o600 });
      return target;
    } catch (error) { rmSync(target, { recursive: true, force: true, maxRetries:5, retryDelay:100 }); throw error; }
  }
  restore(directory, passphrase) {
    if (this.#active) throw new Error('Lock the profile first');
    const metadata = JSON.parse(readFileSync(join(directory, 'profile.json'), 'utf8'));
    if (metadata.format !== 1) throw new Error('Unsupported backup format');
    const origin = normalizeOrigin(metadata.origin), scope = normalizeScope(metadata.scope);
    const root = profileRoot(this.#root, origin), target = join(root, profileId(scope));
    if (existsSync(target) || this.list().some(e => e.origin === origin && profileId(e.scope) === profileId(scope))) throw new Error('Existing profile must never be overwritten');
    const input = join(directory, 'queue.sqlite');
    if (!statSync(input).isFile() || statSync(input).size > 1024 * 1024 * 1024) throw new Error('Invalid backup database');
    // Backup must be a self-contained SQLite snapshot, not a raw live file with an external WAL.
    if (existsSync(`${input}-wal`) || existsSync(`${input}-shm`)) throw new Error('Backup contains live SQLite sidecar files');
    mkdirSync(root, { recursive:true, mode:0o700 });
    mkdirSync(target, { mode:0o700 }); // exclusive creation, no overwrites
    let profile;
    try {
      copyFileSync(input, join(target, 'queue.sqlite'), constants.COPYFILE_EXCL);
      profile = new DraftProfile(this.#root, origin, scope, passphrase);
      if (!profile.isEnrolled()) throw new Error('Backup is not enrolled');
      profile.list(); profile.close(); profile = null;
      this.#remember({ origin, scope });
      return this.status();
    } catch (error) { profile?.close(); rmSync(target, { recursive:true, force:true, maxRetries:5, retryDelay:100 }); throw error; }
  }
  lock() { this.#active?.profile.close(); this.#active = null; }
  status() {
    if (!this.#active || this.#lockRequested) return { active: null, profiles: this.list() };
    const { origin, scope, profile } = this.#active;
    return { active: { origin, scope, authorization: profile.authorizationStatus(), catalog: profile.catalogInfo(), commands: profile.list() }, profiles: this.list() };
  }
}
module.exports = { ProfileManager };
