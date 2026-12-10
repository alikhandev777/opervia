'use strict';
const { DatabaseSync, backup } = require('node:sqlite');
const { createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv, randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scopeFields = ['organizationId', 'userId', 'branchId', 'deviceId'];
const states = new Set(['PENDING', 'ACCEPTED', 'CONFLICT']);
function normalizeScope(scope) {
  if (!scope || typeof scope !== 'object') throw new Error('Profile scope required');
  const result = {};
  for (const field of scopeFields) {
    if (typeof scope[field] !== 'string' || !UUID.test(scope[field])) throw new Error(`Invalid ${field}`);
    result[field] = scope[field].toLowerCase();
  }
  return Object.freeze(result);
}
function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(',')}]`;
  if (value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw new Error('Only JSON values are supported');
}
function profileId(scope) { return createHash('sha256').update(canonical(normalizeScope(scope))).digest('hex'); }
function seal(key, aad, value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(canonical(value), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]);
}
function unseal(key, aad, value) {
  const blob = Buffer.from(value);
  if (blob.length < 28) throw new Error('Invalid encrypted record');
  const cipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  cipher.setAAD(Buffer.from(aad)); cipher.setAuthTag(blob.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(blob.subarray(28)), cipher.final()]).toString('utf8'));
}
function validateCommand(scope, command) {
  if (!command || typeof command !== 'object' || typeof command.commandId !== 'string' || !UUID.test(command.commandId) || command.commandId !== command.commandId.toLowerCase()) throw new Error('Invalid command ID');
  if (canonical(normalizeScope(command.scope)) !== canonical(scope)) throw new Error('Command scope mismatch');
  if (typeof command.operation !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(command.operation)) throw new Error('Invalid operation');
  if (!Array.isArray(command.dependsOn) || command.dependsOn.some((id) => typeof id !== 'string' || !UUID.test(id) || id !== id.toLowerCase() || id === command.commandId) || new Set(command.dependsOn).size !== command.dependsOn.length) throw new Error('Invalid dependencies');
  if (command.schemaVersion !== 1 || typeof command.occurredAt !== 'string' || !Number.isFinite(Date.parse(command.occurredAt))) throw new Error('Invalid command version or timestamp');
  if (Buffer.byteLength(canonical(command)) > 1024 * 1024) throw new Error('Command too large');
}
function newCommand(scope, operation, payload, dependsOn = []) {
  const command = { commandId: randomUUID(), scope: normalizeScope(scope), operation, payload, dependsOn, schemaVersion: 1, occurredAt: new Date().toISOString() };
  validateCommand(command.scope, command);
  return command;
}
/** Low-level encrypted queue, NOT an offline authorization or business posting service. */
class QueueStore {
  #db; #key; #scope; #id;
  constructor(root, scope, passphrase) {
    this.#scope = normalizeScope(scope); this.#id = profileId(scope);
    if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 1024) throw new Error('Use a strong passphrase of at least 12 characters');
    const dir = join(root, this.#id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(dir, 'queue.sqlite'));
    try {
      this.#db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      this.#transaction(() => {
        const version = this.#db.prepare('PRAGMA user_version').get().user_version;
        if (![0, 1, 2, 3, 4].includes(version)) throw new Error('Unsupported local schema version');
        if (version === 0) {
          this.#db.exec(`CREATE TABLE profile (id INTEGER PRIMARY KEY CHECK(id=1), salt BLOB NOT NULL, proof BLOB NOT NULL);
            CREATE TABLE commands (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('PENDING','ACCEPTED','CONFLICT')), record BLOB NOT NULL);
            PRAGMA user_version=1;`);
          const salt = randomBytes(32);
          this.#key = scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
          this.#db.prepare('INSERT INTO profile VALUES (1, ?, ?)').run(salt, seal(this.#key, `${this.#id}:profile`, this.#scope));
        } else {
          const row = this.#db.prepare('SELECT salt, proof FROM profile WHERE id=1').get();
          if (!row) throw new Error('Profile metadata missing');
          this.#key = scryptSync(passphrase, row.salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
          if (canonical(unseal(this.#key, `${this.#id}:profile`, row.proof)) !== canonical(this.#scope)) throw new Error('Profile mismatch');
        }
        if (version < 2) this.#db.exec('CREATE TABLE allocation_spends (id TEXT PRIMARY KEY, record BLOB NOT NULL); PRAGMA user_version=2;');
        if (version < 3) this.#db.exec('CREATE TABLE profile_secrets (name TEXT PRIMARY KEY, record BLOB NOT NULL); PRAGMA user_version=3;');
        if (version < 4) this.#db.exec('CREATE TABLE catalog_snapshot (id INTEGER PRIMARY KEY CHECK(id=1), record BLOB NOT NULL); PRAGMA user_version=4;');
      });
    } catch (error) { this.close(); throw error; }
  }
  get scope() { return this.#scope; }
  // Trusted main-process access only; never expose these methods to a web renderer.
  getSecret(name) {
    if (!['draft-identity', 'draft-enrollment'].includes(name)) throw new Error('Unknown profile secret');
    const row = this.#db.prepare('SELECT record FROM profile_secrets WHERE name=?').get(name);
    return row ? unseal(this.#key, `${this.#id}:secret:${name}`, row.record) : null;
  }
  putSecret(name, value, { createOnly = false } = {}) {
    if (!['draft-identity', 'draft-enrollment'].includes(name)) throw new Error('Unknown profile secret');
    if (Buffer.byteLength(canonical(value)) > 65536) throw new Error('Profile secret too large');
    return this.#transaction(() => {
      const previous = this.getSecret(name);
      if (createOnly && previous) return previous;
      this.#db.prepare('INSERT INTO profile_secrets(name,record) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET record=excluded.record').run(name, seal(this.#key, `${this.#id}:secret:${name}`, value));
      return value;
    });
  }
  getCatalog() {
    const row = this.#db.prepare('SELECT record FROM catalog_snapshot WHERE id=1').get();
    return row ? unseal(this.#key, `${this.#id}:catalog`, row.record) : null;
  }
  putCatalog(snapshot) {
    if (Buffer.byteLength(canonical(snapshot)) > 32 * 1024 * 1024) throw new Error('Catalog exceeds local size limit');
    return this.#transaction(() => this.#db.prepare('INSERT INTO catalog_snapshot(id,record) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(seal(this.#key, `${this.#id}:catalog`, snapshot)));
  }
  clearCatalog() { this.#transaction(() => this.#db.exec('DELETE FROM catalog_snapshot')); }
  #transaction(work) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.#db.exec('COMMIT'); return result; }
    catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }
  #aad(id, state) { return `${this.#id}:command:${id}:${state}`; }
  #decode(row) {
    if (!row) return null;
    const record = unseal(this.#key, this.#aad(row.id, row.state), row.record);
    validateCommand(this.#scope, record.command);
    if (record.command.commandId !== row.id || record.state !== row.state) throw new Error('Queue integrity error');
    return { ...record, sequence: row.seq };
  }
  #row(id) { return this.#db.prepare('SELECT * FROM commands WHERE id=?').get(id); }
  get(id) { return this.#decode(this.#row(id)); }
  list() { return this.#db.prepare('SELECT * FROM commands ORDER BY seq').all().map((row) => this.#decode(row)); }
  #insertCommand(command) {
    for (const dependency of command.dependsOn) {
      if (!this.#row(dependency)) throw new Error('Dependency must already exist in this profile');
    }
    const record = { command, state: 'PENDING', attempts: 0, nextAttemptAt: 0, result: null };
    this.#db.prepare('INSERT INTO commands(id,state,record) VALUES (?,?,?)').run(command.commandId, record.state, seal(this.#key, this.#aad(command.commandId, record.state), record));
    return this.get(command.commandId);
  }
  #existingCommand(command) {
    const existing = this.get(command.commandId);
    if (existing && canonical(existing.command) !== canonical(command)) throw new Error('Command ID already used for another payload');
    return existing;
  }
  enqueue(command) {
    validateCommand(this.#scope, command);
    if (command.operation === 'RESERVED_STOCK_COMMAND') throw new Error('Use enqueueReserved for stock commands');
    return this.#transaction(() => this.#existingCommand(command) ?? this.#insertCommand(command));
  }
  /** Atomic local quota accounting. Does NOT validate POS cart/price/tax or issue a sale.
   * The future server adapter must validate the same grant and consumption against global reservations. */
  enqueueReserved(command, pinnedPublicKey, authorization) {
    validateCommand(this.#scope, command);
    if (command.operation !== 'RESERVED_STOCK_COMMAND') throw new Error('Invalid reserved operation');
    const { verifyGrant, quantityUnits } = require('./reservation.cjs');
    const { verifyLease } = require('./offline-lease.cjs');
    const now = Date.now();
    verifyLease(command.payload?.lease, pinnedPublicKey, this.#scope, { now, operation: command.operation, authorityGeneration: authorization.authorityGeneration, minimumPermissionVersion: authorization.minimumPermissionVersion });
    const spends = command.payload?.spends;
    if (!Array.isArray(spends) || spends.length < 1 || spends.length > 300) throw new Error('Invalid stock spends');
    return this.#transaction(() => {
      const existing = this.#existingCommand(command);
      if (existing) return existing;
      for (const spend of spends) {
        const grant = verifyGrant(spend.grant, pinnedPublicKey, this.#scope, authorization.authorityGeneration, now);
        const amount = quantityUnits(spend.quantity);
        if (amount <= 0n) throw new Error('Stock spend must be positive');
        const id = grant.allocationId;
        const aad = `${this.#id}:allocation:${id}`;
        const previous = this.#db.prepare('SELECT record FROM allocation_spends WHERE id=?').get(id);
        const state = previous ? unseal(this.#key, aad, previous.record) : { grant, spent: '0' };
        if (canonical(state.grant) !== canonical(grant)) throw new Error('Allocation ID reused with changed grant');
        const total = BigInt(state.spent) + amount;
        if (total > quantityUnits(grant.quantity)) throw new Error('Offline stock allocation exhausted');
        this.#db.prepare('INSERT INTO allocation_spends(id,record) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(id, seal(this.#key, aad, { grant, spent: total.toString() }));
      }
      return this.#insertCommand(command);
    });
  }
  #update(id, change) {
    return this.#transaction(() => {
      const current = this.get(id);
      if (!current) throw new Error('Command not found');
      if (current.state !== 'PENDING') return current;
      const { sequence: _sequence, ...record } = change(current);
      if (!states.has(record.state)) throw new Error('Invalid command state');
      this.#db.prepare('UPDATE commands SET state=?,record=? WHERE id=?').run(record.state, seal(this.#key, this.#aad(id, record.state), record), id);
      return this.get(id);
    });
  }
  retry(id, nextAttemptAt) {
    if (!Number.isSafeInteger(nextAttemptAt) || nextAttemptAt < 0) throw new Error('Invalid retry time');
    return this.#update(id, (row) => ({ ...row, attempts: row.attempts + 1, nextAttemptAt }));
  }
  settle(id, state, receipt) {
    if (state !== 'ACCEPTED' && state !== 'CONFLICT') throw new Error('Invalid settlement state');
    if (receipt?.commandId !== id || receipt?.status !== state || canonical(normalizeScope(receipt.scope)) !== canonical(this.#scope)) throw new Error('Receipt identity mismatch');
    if (Buffer.byteLength(canonical(receipt)) > 1024 * 1024) throw new Error('Receipt too large');
    return this.#update(id, (row) => ({ ...row, state, result: receipt }));
  }
  async backupTo(filename) {
    // Only called with an exclusively created staging directory by the trusted main process.
    await backup(this.#db, filename);
    const check = new DatabaseSync(filename);
    try {
      check.exec('PRAGMA journal_mode=DELETE;');
      if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup integrity check failed');
    }
    finally { check.close(); }
  }
  close() { if (this.#key) { this.#key.fill(0); this.#key = undefined; } if (this.#db) { this.#db.close(); this.#db = undefined; } }
}
module.exports = { QueueStore, newCommand, normalizeScope, canonical, profileId };
