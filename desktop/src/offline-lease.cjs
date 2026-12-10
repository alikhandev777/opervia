'use strict';
const { createPublicKey, verify } = require('node:crypto');
const { normalizeScope, canonical } = require('./queue-store.cjs');
const MAX_DURATION = 24 * 60 * 60 * 1000;
/** Verify an authorization envelope issued by a trusted server. The public key must be pinned by enrollment, not supplied by the envelope. */
function verifyLease(envelope, pinnedPublicKey, expectedScope, options = {}) {
  if (!envelope || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)) throw new Error('Invalid lease signature encoding');
  const lease = envelope.payload;
  if (!lease || lease.version !== 1 || lease.audience !== 'opervia-offline-v1') throw new Error('Invalid lease type');
  const serialized = canonical(lease);
  if (Buffer.byteLength(serialized) > 32768) throw new Error('Lease too large');
  const key = pinnedPublicKey?.type === 'public' ? pinnedPublicKey : createPublicKey(pinnedPublicKey);
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(serialized), key, Buffer.from(envelope.signature, 'base64url'))) throw new Error('Invalid lease signature');
  if (canonical(normalizeScope(lease.scope)) !== canonical(normalizeScope(expectedScope))) throw new Error('Lease scope mismatch');
  if (!Number.isSafeInteger(lease.issuedAt) || !Number.isSafeInteger(lease.expiresAt) || lease.expiresAt <= lease.issuedAt || lease.expiresAt - lease.issuedAt > MAX_DURATION) throw new Error('Invalid lease duration');
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < lease.issuedAt || now >= lease.expiresAt) throw new Error('Offline authorization expired or not yet valid');
  if (options.minimumPermissionVersion !== undefined && lease.permissionVersion < options.minimumPermissionVersion) throw new Error('Stale permissions');
  if (!Number.isSafeInteger(lease.permissionVersion) || lease.permissionVersion < 1 || !Number.isSafeInteger(lease.authorityGeneration) || lease.authorityGeneration < 1) throw new Error('Invalid authorization version');
  if (options.authorityGeneration !== undefined && lease.authorityGeneration !== options.authorityGeneration) throw new Error('Stale authority generation');
  if (!Array.isArray(lease.operations) || lease.operations.length > 128 || lease.operations.some((op) => typeof op !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(op)) || new Set(lease.operations).size !== lease.operations.length) throw new Error('Invalid offline operation list');
  if (typeof options.operation !== 'string' || !lease.operations.includes(options.operation)) throw new Error('Offline operation not authorized');
  return structuredClone(lease);
}
module.exports = { verifyLease, MAX_DURATION };
