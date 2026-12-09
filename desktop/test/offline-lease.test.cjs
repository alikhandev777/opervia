'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { canonical } = require('../src/queue-store.cjs');
const { verifyLease, MAX_DURATION } = require('../src/offline-lease.cjs');
const scope = { organizationId: randomUUID(), userId: randomUUID(), branchId: randomUUID(), deviceId: randomUUID() };
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const now = 1700000000000;
const payload = { version: 1, audience: 'opervia-offline-v1', scope, issuedAt: now - 100, expiresAt: now + 1000, permissionVersion: 2, authorityGeneration: 4, operations: ['SAVE_DRAFT'] };
const envelope = (p) => ({ payload: p, signature: sign(null, Buffer.from(canonical(p)), privateKey).toString('base64url') });
const options = { now, operation: 'SAVE_DRAFT', authorityGeneration: 4, minimumPermissionVersion: 2 };
test('signed lease authorizes only the specified profile, generation and operation', () => {
  assert.deepEqual(verifyLease(envelope(payload), publicKey, scope, options), payload);
  assert.throws(() => verifyLease(envelope(payload), publicKey, { ...scope, userId: randomUUID() }, options), /scope/);
  assert.throws(() => verifyLease(envelope(payload), publicKey, scope, { ...options, operation: 'CREATE_SALE' }), /not authorized/);
  assert.throws(() => verifyLease(envelope(payload), publicKey, scope, { ...options, authorityGeneration: 5 }), /generation/);
  assert.throws(() => verifyLease(envelope(payload), publicKey, scope, { ...options, minimumPermissionVersion: 3 }), /permissions/);
});
test('rejects expired, modified, untrusted and excessively long leases', () => {
  const signed = envelope(payload);
  assert.throws(() => verifyLease({ ...signed, payload: { ...payload, operations: ['CREATE_SALE'] } }, publicKey, scope, options), /signature/);
  assert.throws(() => verifyLease(signed, generateKeyPairSync('ed25519').publicKey, scope, options), /signature/);
  assert.throws(() => verifyLease(signed, publicKey, scope, { ...options, now: payload.expiresAt }), /expired/);
  assert.throws(() => verifyLease(envelope({ ...payload, expiresAt: now + MAX_DURATION }), publicKey, scope, options), /duration/);
});
