'use strict';
const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } = require('node:crypto');
const { join } = require('node:path');
const { QueueStore, canonical, normalizeScope, newCommand } = require('./queue-store.cjs');
const { verifyLease } = require('./offline-lease.cjs');
const { normalizeOrigin } = require('./origin.cjs');
const { SyncWorker } = require('./sync-worker.cjs');

const pub = (key) => (key.type === 'private' ? createPublicKey(key) : key).export({ type: 'spki', format: 'der' }).toString('base64url');
const proof = (key, value) => sign(null, Buffer.from(canonical(value)), key).toString('base64url');
function readPublicKey(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{59}$/.test(text)) throw new Error('Invalid issuer key');
  const key = createPublicKey({ key: Buffer.from(text, 'base64url'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || pub(key) !== text) throw new Error('Invalid issuer key');
  return key;
}
function sameScope(a, b) { return canonical(normalizeScope(a)) === canonical(normalizeScope(b)); }
function profileRoot(root, origin) { return join(root, createHash('sha256').update(normalizeOrigin(origin)).digest('hex')); }
class HttpError extends Error {
  constructor(status, code) { super(`Desktop API ${status}: ${code || 'REQUEST_FAILED'}`); this.status = status; this.code = code; }
}
/** Uses the current browser session or an ephemeral trusted CLI cookie jar. Never follows redirects. */
class DesktopApi {
  constructor(origin, sessionFetch) { this.origin = normalizeOrigin(origin); this.sessionFetch = sessionFetch; }
  async #request(path, options = {}, signal) {
    const response = await this.sessionFetch(`${this.origin}/api/v1${path}`, { ...options, credentials: 'include', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
    if (response.redirected || (response.url && new URL(response.url).origin !== this.origin)) throw new Error('Untrusted API response origin');
    if (response.status === 204) return null;
    if (!response.headers.get('content-type')?.includes('json')) throw new HttpError(response.status, 'NON_JSON_RESPONSE');
    const body = await response.json();
    if (!response.ok) throw new HttpError(response.status, typeof body?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(body.code) ? body.code : undefined);
    return body;
  }
  getSession(signal) { return this.#request('/auth/me', { method: 'GET' }, signal); }
  async post(path, body, signal) {
    if (!['/auth/login', '/auth/session/context', '/auth/logout', '/desktop/enroll', '/desktop/lease', '/desktop/revoke', '/desktop/push-draft', '/desktop/catalog-snapshot'].includes(path)) throw new Error('Unsupported desktop API path');
    const csrf = await this.#request('/auth/csrf', { method: 'GET' }, signal);
    if (csrf?.headerName !== 'X-CSRF-Token' || typeof csrf.token !== 'string' || csrf.token.length > 512) throw new Error('Invalid CSRF response');
    return this.#request(path, { method: path === '/auth/session/context' ? 'PUT' : 'POST', headers: { 'X-CSRF-Token': csrf.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, signal);
  }
  async assertScope(scope, signal) {
    const me = await this.getSession(signal);
    if (me?.user?.id !== scope.userId || me?.activeOrganization?.id !== scope.organizationId || me?.activeBranch?.id !== scope.branchId || !Array.isArray(me.permissions) || !me.permissions.includes('pos.sell')) throw new HttpError(403, 'DESKTOP_SESSION_SCOPE_MISMATCH');
    return me;
  }
}

/** A draft-only local pilot. No tender, inventory posting, invoice or journal creation. */
class DraftProfile {
  #store; #origin; #syncing = false; #catalog;
  constructor(root, origin, scope, passphrase) {
    this.#origin = normalizeOrigin(origin);
    this.#store = new QueueStore(profileRoot(root, this.#origin), scope, passphrase);
  }
  get scope() { return this.#store.scope; }
  #identity(create = false) {
    let record = this.#store.getSecret('draft-identity');
    if (!record && create) {
      const { privateKey } = generateKeyPairSync('ed25519');
      record = this.#store.putSecret('draft-identity', { origin: this.#origin, privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url') }, { createOnly: true });
    }
    if (!record || record.origin !== this.#origin) throw new Error('Profile is not enrolled with this server');
    const key = createPrivateKey({ key: Buffer.from(record.privateKey, 'base64url'), type: 'pkcs8', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid device key');
    return key;
  }
  #assertApi(api) { if (api.origin !== this.#origin) throw new Error('Profile authority mismatch'); }
  async enroll(api) {
    this.#assertApi(api); await api.assertScope(this.scope);
    const key = this.#identity(true);
    const publicKey = pub(key), requestedAt = Date.now();
    const enrollment = await api.post('/desktop/enroll', { deviceId: this.scope.deviceId, publicKey, requestedAt, signature: proof(key, { purpose: 'ENROLL', scope: this.scope, publicKey, requestedAt }) });
    if (!sameScope(enrollment.scope, this.scope)) throw new Error('Enrollment scope mismatch');
    readPublicKey(enrollment.serverPublicKey);
    const old = this.#store.getSecret('draft-enrollment');
    if (old && old.serverPublicKey !== enrollment.serverPublicKey) throw new Error('Issuer key changed; administrator reconciliation required');
    const pinned = this.#store.putSecret('draft-enrollment', { serverPublicKey: enrollment.serverPublicKey, lease: null }, { createOnly: true });
    if (pinned.serverPublicKey !== enrollment.serverPublicKey) throw new Error('Issuer key changed');
    return this.refreshLease(api);
  }
  #clearLease() {
    this.#store.clearCatalog(); this.#catalog = undefined;
    const old = this.#store.getSecret('draft-enrollment');
    if (old) this.#store.putSecret('draft-enrollment', { serverPublicKey: old.serverPublicKey, lease: null });
  }
  async revoke(api) {
    this.#assertApi(api);
    // Current authenticated identity is checked even if pos.sell was removed.
    const me = await api.getSession();
    if (me?.user?.id !== this.scope.userId || me?.activeOrganization?.id !== this.scope.organizationId || me?.activeBranch?.id !== this.scope.branchId) throw new Error('Profile scope mismatch');
    await api.post('/desktop/revoke', { deviceId: this.scope.deviceId });
    this.#clearLease();
  }
  async refreshLease(api) {
    this.#assertApi(api); await api.assertScope(this.scope);
    const old = this.#store.getSecret('draft-enrollment');
    if (!old) throw new Error('Enroll first');
    const requestedAt = Date.now();
    let lease;
    try { lease = await api.post('/desktop/lease', { deviceId: this.scope.deviceId, requestedAt, signature: proof(this.#identity(), { purpose: 'LEASE', scope: this.scope, requestedAt }) }); }
    catch (error) { if (error instanceof HttpError && error.code === 'DESKTOP_PROFILE_UNAVAILABLE') this.#clearLease(); throw error; }
    verifyLease(lease, readPublicKey(old.serverPublicKey), this.scope, { operation: 'SAVE_DRAFT', authorityGeneration: 1, minimumPermissionVersion: 1 });
    this.#store.putSecret('draft-enrollment', { serverPublicKey: old.serverPublicKey, lease });
    return { expiresAt: lease.payload.expiresAt };
  }
  isEnrolled() { return Boolean(this.#store.getSecret('draft-enrollment') && this.#store.getSecret('draft-identity')); }
  authorizationStatus() {
    const enrollment = this.#store.getSecret('draft-enrollment');
    if (!enrollment?.lease) return { valid: false, expiresAt: null };
    const expiresAt = enrollment.lease.payload.expiresAt;
    try {
      verifyLease(enrollment.lease, readPublicKey(enrollment.serverPublicKey), this.scope, { operation: 'SAVE_DRAFT', authorityGeneration: 1, minimumPermissionVersion: 1 });
      return { valid: true, expiresAt };
    } catch { return { valid: false, expiresAt }; }
  }
  async refreshCatalog(api) {
    this.#assertApi(api);
    const authorization = this.authorizationStatus();
    if (!authorization.valid) throw new Error('Refresh draft authorization first');
    const me = await api.assertScope(this.scope);
    if (!me.permissions.includes('catalog.read')) { this.#store.clearCatalog(); this.#catalog = undefined; throw new Error('Catalog permission required'); }
    const requestedAt = Date.now();
    let snapshot;
    try { snapshot = await api.post('/desktop/catalog-snapshot', { deviceId: this.scope.deviceId, requestedAt, signature: proof(this.#identity(), { purpose: 'CATALOG', scope: this.scope, requestedAt }) }); }
    catch (error) {
      if (error instanceof HttpError && [401,403].includes(error.status)) { this.#store.clearCatalog(); this.#catalog = undefined; }
      throw error;
    }
    if (!sameScope(snapshot.scope, this.scope) || !this.authorizationStatus().valid || Date.now() >= authorization.expiresAt) throw new Error('Catalog scope or authorization mismatch');
    const record = validateCatalog(snapshot, authorization.expiresAt);
    this.#store.putCatalog(record); this.#catalog = record;
    return this.catalogInfo();
  }
  #availableCatalog() {
    if (!this.authorizationStatus().valid) return null;
    if (this.#catalog === undefined) this.#catalog = this.#store.getCatalog();
    if (!this.#catalog || Date.now() >= this.#catalog.expiresAt || !sameScope(this.#catalog.scope, this.scope)) return null;
    return this.#catalog;
  }
  catalogInfo() {
    const c = this.#availableCatalog();
    return c ? { count: c.items.length, businessDate: c.businessDate, downloadedAt: c.downloadedAt, expiresAt: c.expiresAt, truncated: c.truncated } : null;
  }
  searchCatalog(query) {
    if (typeof query !== 'string' || query.length > 150) throw new Error('Invalid search');
    const c = this.#availableCatalog(); if (!c) return [];
    const q = query.trim().toLowerCase(); if (!q) return [];
    const exact = [], other = [];
    for (const item of c.items) {
      const codes = [item.sku, ...item.barcodes].map(v => v.toLowerCase());
      if (codes.includes(q)) { if (exact.length < 50) exact.push(item); }
      else if (other.length < 50 && [...codes, item.productName.toLowerCase(), item.variantName.toLowerCase()].some(v => v.includes(q))) other.push(item);
    }
    return [...exact, ...other].slice(0,50);
  }
  queueDraft(cart) {
    // No arbitrary commands, tenders or financial posting even if a caller invokes this directly.
    validateDraft(cart);
    const enrollment = this.#store.getSecret('draft-enrollment');
    if (!enrollment?.lease) throw new Error('Offline draft authorization is missing');
    const command = newCommand(this.scope, 'SAVE_DRAFT', { lease: enrollment.lease, cart });
    verifyLease(enrollment.lease, readPublicKey(enrollment.serverPublicKey), this.scope, { now: Date.parse(command.occurredAt), operation: 'SAVE_DRAFT', authorityGeneration: 1, minimumPermissionVersion: 1 });
    return this.#store.enqueue(command).command.commandId;
  }
  list() { return this.#store.list().map(({ command, state, attempts, result }) => ({ commandId: command.commandId, operation: command.operation, occurredAt: command.occurredAt, state, attempts, result })); }
  inspectDraft(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid command ID');
    const row = this.#store.get(id);
    if (!row || row.command.operation !== 'SAVE_DRAFT') throw new Error('Draft not found in this profile');
    validateDraft(row.command.payload.cart);
    return { commandId: row.command.commandId, state: row.state, occurredAt: row.command.occurredAt, draft: row.command.payload.cart, conflictCode: row.state === 'CONFLICT' ? row.result?.code : null };
  }
  async sync(api, signal) {
    this.#assertApi(api); const key = this.#identity();
    if (this.#syncing) return { status: 'BUSY', sent: 0 };
    this.#syncing = true;
    const sender = async (command, options) => {
      const response = (status, extra = {}) => ({ commandId: command.commandId, scope: this.scope, status, ...extra });
      if (command.operation !== 'SAVE_DRAFT') return response('AUTH_REQUIRED');
      try {
        await api.assertScope(this.scope, options.signal);
        return await api.post('/desktop/push-draft', { command, signature: proof(key, { purpose: 'PUSH_DRAFT', command }) }, options.signal);
      } catch (error) {
        if (error instanceof HttpError) {
          if (error.code === 'DESKTOP_PROFILE_UNAVAILABLE') this.#clearLease();
          if ([401, 403].includes(error.status)) return response('AUTH_REQUIRED');
          if ([400, 404, 415, 422].includes(error.status) || (error.status === 409 && error.code === 'DESKTOP_COMMAND_ID_REUSED')) return response('CONFLICT', { code: error.code || 'DRAFT_REQUEST_REJECTED' });
        }
        throw error; // transient or unknown outcome: retry same UUID, never a new command
      }
    };
    try { return await new SyncWorker(this.#store, sender).runOnce(signal); } finally { this.#syncing = false; }
  }
  backupTo(filename) { return this.#store.backupTo(filename); }
  close() { this.#catalog = undefined; this.#store.close(); }
}
function validateCatalog(snapshot, expiresAt) {
  if (typeof snapshot.businessDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.businessDate) || typeof snapshot.truncated !== 'boolean' || !Array.isArray(snapshot.items) || snapshot.items.length > 50000) throw new Error('Invalid catalog snapshot');
  const ids = new Set();
  const text = (value) => typeof value === 'string' && value.length <= 4096;
  const items = snapshot.items.map(i => {
    if (!i || typeof i.variantId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(i.variantId) || ids.has(i.variantId) || ![i.productName,i.variantName,i.sku].every(text) || !Array.isArray(i.barcodes) || i.barcodes.length > 1000 || !i.barcodes.every(text)) throw new Error('Invalid catalog entry');
    ids.add(i.variantId);
    return { variantId:i.variantId, productName:i.productName, variantName:i.variantName, sku:i.sku, barcodes:i.barcodes };
  });
  return { scope:normalizeScope(snapshot.scope), businessDate:snapshot.businessDate, truncated:snapshot.truncated, items, downloadedAt:Date.now(), expiresAt };
}
function validateDraft(input) {
  const allowed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
  const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const decimal = (value) => typeof value === 'string' && /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/.test(value);
  const optionalDecimal = (value) => value == null || decimal(value);
  const optionalUuid = (value) => value == null || uuid(value);
  if (!allowed(input, ['registerId', 'warehouseId', 'label', 'replaceHeldCartId', 'expectedRevision', 'cart']) || Boolean(input.registerId) === Boolean(input.warehouseId) || ![input.registerId, input.warehouseId].every(optionalUuid) || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 100) throw new Error('Invalid draft location or label');
  if (Boolean(input.replaceHeldCartId) !== Boolean(input.expectedRevision) || (input.replaceHeldCartId && (!uuid(input.replaceHeldCartId) || !/^[a-f0-9]{64}$/.test(input.expectedRevision)))) throw new Error('Invalid draft revision');
  const draft = input.cart;
  if (!allowed(draft, ['lines', 'customerId', 'orderDiscount', 'returnMode', 'returnInvoiceId']) || !optionalUuid(draft.customerId) || (draft.orderDiscount !== undefined && !decimal(draft.orderDiscount)) || (draft.returnMode !== undefined && typeof draft.returnMode !== 'boolean') || (draft.returnInvoiceId !== undefined && (!draft.returnMode || !uuid(draft.returnInvoiceId))) || !Array.isArray(draft.lines) || draft.lines.length < 1 || draft.lines.length > 300) throw new Error('Invalid draft payload');
  for (const line of draft.lines) {
    if (!allowed(line, ['variantId', 'unitId', 'quantity', 'unitPrice', 'discount']) || !uuid(line.variantId) || !optionalUuid(line.unitId) || !decimal(line.quantity) || !/[1-9]/.test(line.quantity) || !optionalDecimal(line.unitPrice) || !optionalDecimal(line.discount)) throw new Error('Invalid draft line');
  }
  if (Buffer.byteLength(canonical(input)) > 128 * 1024) throw new Error('Draft too large');
}
module.exports = { DesktopApi, DraftProfile, HttpError, profileRoot, validateDraft, pub, proof };
