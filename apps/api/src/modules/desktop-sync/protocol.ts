import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

export const MAX_LEASE_MS = 24 * 60 * 60 * 1000;
export const DRAFT_OPERATION = 'SAVE_DRAFT' as const;
export interface DesktopScope {
  organizationId: string;
  userId: string;
  branchId: string;
  deviceId: string;
}
export interface DraftLease {
  version: 1;
  audience: 'opervia-offline-v1';
  scope: DesktopScope;
  issuedAt: number;
  expiresAt: number;
  permissionVersion: 1;
  authorityGeneration: 1;
  operations: ['SAVE_DRAFT'];
}

/** Keep byte-for-byte parity with desktop/src/queue-store.cjs. No coercion of signed values. */
export function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(',')}]`;
  if (value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
  }
  throw new Error('Only JSON values are supported');
}

export function publicKeyText(key: KeyObject): string {
  return ((key.type === 'private' ? createPublicKey(key) : key).export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url');
}

export function parsePublicKey(value: string): KeyObject {
  if (!/^[A-Za-z0-9_-]{59}$/.test(value)) throw new Error('Invalid Ed25519 key encoding');
  const key = createPublicKey({ key: Buffer.from(value, 'base64url'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || publicKeyText(key) !== value) throw new Error('Invalid Ed25519 public key');
  return key;
}

export function verifyProof(key: KeyObject, value: unknown, signature: string): boolean {
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const bytes = Buffer.from(signature, 'base64url');
  return bytes.toString('base64url') === signature && key.asymmetricKeyType === 'ed25519' && verify(null, Buffer.from(canonical(value)), key, bytes);
}

export function commandHash(command: unknown): string {
  return createHash('sha256').update(canonical(command)).digest('hex');
}

export function issueDraftLease(key: KeyObject, scope: DesktopScope, now: number) {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519' || !Number.isSafeInteger(now) || !Number.isSafeInteger(now + MAX_LEASE_MS)) throw new Error('Invalid lease issuer');
  const payload: DraftLease = { version: 1, audience: 'opervia-offline-v1', scope, issuedAt: now, expiresAt: now + MAX_LEASE_MS, permissionVersion: 1, authorityGeneration: 1, operations: [DRAFT_OPERATION] };
  return { payload, signature: sign(null, Buffer.from(canonical(payload)), key).toString('base64url') };
}

/** Only authorizes unpriced drafts. A client timestamp is not proof of a financial business date. */
export function validDraftLease(key: KeyObject, payload: { version: number; audience: string; scope: DesktopScope; issuedAt: number; expiresAt: number; permissionVersion: number; authorityGeneration: number; operations: string[] }, signature: string, scope: DesktopScope, occurredAt: string, now: number): boolean {
  const at = Date.parse(occurredAt);
  return payload.version === 1 && payload.audience === 'opervia-offline-v1' && payload.permissionVersion === 1 && payload.authorityGeneration === 1 &&
    canonical(payload.scope) === canonical(scope) && canonical(payload.operations) === canonical([DRAFT_OPERATION]) &&
    Number.isSafeInteger(payload.issuedAt) && Number.isSafeInteger(payload.expiresAt) && payload.expiresAt > payload.issuedAt && payload.expiresAt - payload.issuedAt <= MAX_LEASE_MS &&
    Number.isFinite(at) && at >= payload.issuedAt && at < payload.expiresAt && at <= now &&
    verifyProof(key, payload, signature);
}

export function recentProofTime(at: number, now: number): boolean {
  return Number.isSafeInteger(at) && Math.abs(at - now) <= 5 * 60 * 1000;
}
