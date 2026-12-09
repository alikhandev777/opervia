'use strict';
const { createPublicKey, verify } = require('node:crypto');
const { canonical, normalizeScope } = require('./queue-store.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function quantityUnits(quantity) {
  if (typeof quantity !== 'string' || !/^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/.test(quantity)) throw new Error('Invalid base-unit quantity');
  const [whole, fraction = ''] = quantity.split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}
function verifyGrant(envelope, keyInput, expectedScope, authorityGeneration, now) {
  if (!envelope || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)) throw new Error('Invalid reservation signature');
  const grant = envelope.payload;
  if (!grant || grant.version !== 1 || grant.audience !== 'opervia-stock-reservation-v1') throw new Error('Invalid reservation grant');
  const encoded = canonical(grant);
  if (Buffer.byteLength(encoded) > 16384) throw new Error('Reservation too large');
  const key = keyInput?.type === 'public' ? keyInput : createPublicKey(keyInput);
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(encoded), key, Buffer.from(envelope.signature, 'base64url'))) throw new Error('Invalid reservation signature');
  if (canonical(normalizeScope(grant.scope)) !== canonical(normalizeScope(expectedScope))) throw new Error('Reservation scope mismatch');
  if (!Number.isSafeInteger(authorityGeneration) || authorityGeneration < 1 || grant.authorityGeneration !== authorityGeneration) throw new Error('Reservation authority mismatch');
  if (![grant.allocationId, grant.warehouseId, grant.variantId].every((id) => typeof id === 'string' && UUID.test(id)) || !(grant.lotId === null || (typeof grant.lotId === 'string' && UUID.test(grant.lotId)))) throw new Error('Invalid reservation identity');
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) || now < grant.issuedAt || now >= grant.expiresAt || grant.expiresAt <= grant.issuedAt) throw new Error('Reservation expired or invalid');
  if (quantityUnits(grant.quantity) <= 0n) throw new Error('Invalid reservation quantity');
  return grant;
}
module.exports = { quantityUnits, verifyGrant };
