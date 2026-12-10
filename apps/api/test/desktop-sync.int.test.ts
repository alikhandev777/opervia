import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HeldCartList, Product, UnitList } from '@erp/contracts';
import { desktopCommandReceipts, journalEntries, salesInvoices, stockMovements } from '@erp/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonical, publicKeyText, type DesktopScope } from '../src/modules/desktop-sync/protocol.ts';
import { ApiSession, ownerSession, provisionTenant, type Tenant, type ApiResponse } from './helpers/session.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function ok<T>(res: ApiResponse<T>): T {
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(200);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}
interface Envelope { payload: Record<string, unknown>; signature: string }
interface Receipt { commandId: string; scope: DesktopScope; status: string; receiptId?: string; code?: string }

describe('desktop draft pilot: real HTTP and disposable PostgreSQL', () => {
  let t: TestApp;
  let dir: string;
  let tenant: Tenant;
  let owner: ApiSession;
  let other: ApiSession;
  let scope: DesktopScope;
  let variantId: string;
  const device = generateKeyPairSync('ed25519');
  const proof = (value: unknown) => sign(null, Buffer.from(canonical(value)), device.privateKey).toString('base64url');
  function enrollment() {
    const publicKey = publicKeyText(device.publicKey), requestedAt = Date.now();
    return { deviceId: scope.deviceId, publicKey, requestedAt, signature: proof({ purpose: 'ENROLL', scope, publicKey, requestedAt }) };
  }
  function leaseRequest() {
    const requestedAt = Date.now();
    return { deviceId: scope.deviceId, requestedAt, signature: proof({ purpose: 'LEASE', scope, requestedAt }) };
  }
  const send = (command: Record<string, unknown>, session = owner) => session.post<Receipt>('/desktop/push-draft', { command, signature: proof({ purpose: 'PUSH_DRAFT', command }) });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'opervia-desktop-server-'));
    const path = join(dir, 'issuer.pem');
    writeFileSync(path, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
    t = await startTestApp({ env: { DESKTOP_SIGNING_KEY_FILE: path } });
    tenant = await provisionTenant(t.app, 'DESKTOP');
    owner = await ownerSession(t.app, tenant);
    const second = await provisionTenant(t.app, 'DESKOTHER');
    other = await ownerSession(t.app, second);
    ok(await owner.put('/auth/session/context', { organizationId: tenant.orgId, branchId: tenant.branchId }));
    ok(await other.put('/auth/session/context', { organizationId: second.orgId, branchId: second.branchId }));
    scope = { organizationId: tenant.orgId, branchId: tenant.branchId, userId: tenant.ownerUserId, deviceId: randomUUID() };
    const unit = ok(await owner.get<UnitList>('/units')).items[0]!;
    const product = ok(await owner.post<Product>('/products', { name: 'Desktop draft product', productType: 'STOCK', baseUnitId: unit.id }));
    variantId = product.variants[0]!.id;
  });
  afterAll(async () => {
    try { await t?.close(); } finally { if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });

  it('binds identity, deduplicates concurrent replays, keeps conflicts, and never posts financial records', async () => {
    const register = enrollment();
    const anonymous = new ApiSession(t.app);
    expect((await anonymous.post('/desktop/enroll', register)).status).toBe(401);
    expect((await other.post('/desktop/enroll', register)).status).toBe(403);
    expect((await owner.post('/desktop/enroll', { ...register, signature: proof({ wrong: true }) })).status).toBe(403);
    expect(ok(await owner.post('/desktop/enroll', register))).toMatchObject({ scope });
    const different = generateKeyPairSync('ed25519');
    const requestedAt = Date.now(), publicKey = publicKeyText(different.publicKey);
    const signature = sign(null, Buffer.from(canonical({ purpose: 'ENROLL', scope, publicKey, requestedAt })), different.privateKey).toString('base64url');
    expect((await owner.post('/desktop/enroll', { deviceId: scope.deviceId, publicKey, requestedAt, signature })).status).toBe(409);
    const lease = ok(await owner.post<Envelope>('/desktop/lease', leaseRequest()));
    const catalogAt = Date.now();
    const catalogRequest = { deviceId: scope.deviceId, requestedAt: catalogAt, signature: proof({ purpose: 'CATALOG', scope, requestedAt: catalogAt }) };
    const catalog = ok(await owner.post<{scope: DesktopScope; items: {variantId: string}[]}>('/desktop/catalog-snapshot', catalogRequest));
    expect(catalog.scope).toEqual(scope);
    expect(catalog.items.some((item) => item.variantId === variantId)).toBe(true);
    expect(catalog.items.find((item) => item.variantId === variantId)).not.toHaveProperty('retailPrice');
    expect((await other.post('/desktop/catalog-snapshot', catalogRequest)).status).toBe(403);
    expect((await owner.post('/desktop/catalog-snapshot', leaseRequest())).status).toBe(403);
    const create = (productId = variantId) => ({ commandId: randomUUID(), scope, operation: 'SAVE_DRAFT', schemaVersion: 1, dependsOn: [], occurredAt: new Date().toISOString(), payload: { lease, cart: { warehouseId: tenant.warehouseId, label: 'Offline held draft', cart: { lines: [{ variantId: productId, quantity: '1' }] } } } });
    const command = create();
    const [first, second] = await Promise.all([send(command), send(command)]);
    const accepted = ok(first);
    expect(accepted.status).toBe('ACCEPTED');
    expect(ok(second)).toEqual(accepted);
    expect((await send(command, other)).status).toBe(403);
    expect((await send({ ...command, payload: { ...command.payload, cart: { ...command.payload.cart, label: 'Tampered ID' } } })).status).toBe(409);
    const conflict = create(randomUUID());
    expect(ok(await send(conflict))).toMatchObject({ status: 'CONFLICT', code: 'INVALID_CART_PRODUCT' });
    expect(ok(await send(conflict))).toMatchObject({ status: 'CONFLICT', code: 'INVALID_CART_PRODUCT' });
    expect((await send({ ...create(), operation: 'CREATE_SALE' })).status).toBe(400);
    const carts = ok(await owner.get<HeldCartList>(`/pos/held-carts?warehouseId=${tenant.warehouseId}`));
    expect(carts.items.filter((cart) => cart.label === 'Offline held draft')).toHaveLength(1);
    expect(carts.items.find((cart) => cart.id === accepted.receiptId)).toBeDefined();
    const db = t.database!.db;
    expect(await db.select().from(desktopCommandReceipts).where(eq(desktopCommandReceipts.orgId, tenant.orgId))).toHaveLength(2);
    expect(await db.select().from(salesInvoices).where(eq(salesInvoices.orgId, tenant.orgId))).toHaveLength(0);
    expect(await db.select().from(stockMovements).where(eq(stockMovements.orgId, tenant.orgId))).toHaveLength(0);
    expect(await db.select().from(journalEntries).where(eq(journalEntries.orgId, tenant.orgId))).toHaveLength(0);
    expect((await owner.post('/desktop/revoke', { deviceId: scope.deviceId })).status).toBe(204);
    expect((await owner.post('/desktop/lease', leaseRequest())).status).toBe(403);
    expect((await owner.post('/desktop/catalog-snapshot', catalogRequest)).status).toBe(403);
    expect((await send(create())).status).toBe(403);
    expect((await owner.post('/desktop/enroll', enrollment())).status).toBe(403);
  });
});
