import { randomUUID } from 'node:crypto';
import type { TransactionNotificationList } from '@erp/contracts';
import { auditEvents, mobilePushDeliveries, mobilePushSubscriptions } from '@erp/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { NotificationsService } from '../src/modules/notifications/notifications.module.ts';
import { ApiSession, ownerSession, provisionTenant, type Tenant } from './helpers/session.ts';
import { matchesComponent, startTestApp, type TestApp } from './helpers/test-app.ts';

let t: TestApp;
let tenant: Tenant;
let other: Tenant;
let owner: ApiSession;
beforeAll(async () => {
  t = await startTestApp();
  tenant = await provisionTenant(t.app, 'NOTIFY');
  other = await provisionTenant(t.app, 'OTHER');
  owner = await ownerSession(t.app, tenant);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await t?.close();
});

it('returns committed events only, isolates tenants and branches, and filters dates in the organization timezone', async () => {
  const first = randomUUID();
  const second = randomUUID();
  await t.database!.db.insert(auditEvents).values([
    {
      id: first,
      orgId: tenant.orgId,
      branchId: tenant.branchId,
      action: 'sales_invoice.posted',
      entityType: 'sales_invoice',
      occurredAt: new Date('2026-12-16T19:01:00Z'),
      metadata: { private: 'must-not-be-exposed' },
    },
    {
      id: second,
      orgId: tenant.orgId,
      branchId: randomUUID(),
      action: 'sales_return.posted',
      entityType: 'sales_return',
      occurredAt: new Date('2026-12-17T18:59:00Z'),
    },
    {
      orgId: tenant.orgId,
      action: 'sales_invoice.posted',
      entityType: 'sales_invoice',
      occurredAt: new Date('2026-12-17T19:01:00Z'),
    },
    {
      orgId: other.orgId,
      action: 'sales_invoice.posted',
      entityType: 'sales_invoice',
      occurredAt: new Date('2026-12-17T10:00:00Z'),
    },
    {
      orgId: tenant.orgId,
      action: 'auth.login',
      entityType: 'session',
      occurredAt: new Date('2026-12-17T10:00:00Z'),
    },
  ]);
  await expect(
    t.database!.db.transaction(async (tx) => {
      await tx.insert(auditEvents).values({
        orgId: tenant.orgId,
        action: 'sales_invoice.posted',
        entityType: 'sales_invoice',
        occurredAt: new Date('2026-12-17T10:00:00Z'),
      });
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  const path = '/notifications?fromDate=2026-12-17&toDate=2026-12-17';
  const result = await owner.get<TransactionNotificationList>(path);
  expect(result.status).toBe(200);
  expect(matchesComponent('TransactionNotificationList', result.body).ok).toBe(true);
  expect(result.body.items.map((item) => item.id)).toEqual([second, first]);
  expect(result.body.total).toBe(2);
  expect(JSON.stringify(result.body)).not.toContain('must-not-be-exposed');
  expect(
    (await owner.get<TransactionNotificationList>(path + '&pageSize=1&page=2')).body.items[0]?.id,
  ).toBe(first);
  expect((await owner.get('/notifications?fromDate=2026-12-18&toDate=2026-12-17')).status).toBe(
    400,
  );
  expect(
    (
      await owner.put('/auth/session/context', {
        organizationId: tenant.orgId,
        branchId: tenant.branchId,
      })
    ).status,
  ).toBe(200);
  expect(
    (await owner.get<TransactionNotificationList>(path)).body.items.map((item) => item.id),
  ).toEqual([first]);
  await owner.put('/auth/session/context', { organizationId: tenant.orgId, branchId: null });
  expect((await new ApiSession(t.app).get(path)).status).toBe(401);
});

it('applies module permissions, including for counts', async () => {
  const role = await owner.post<{ id: string }>('/roles', {
    code: 'notification_sales',
    name: 'Sales reader',
    permissions: ['sales.read'],
  });
  expect(role.status).toBe(201);
  expect(
    (
      await owner.post('/users', {
        email: 'notify-reader@test.local',
        displayName: 'Notification reader',
        initialPassword: 'test-reader-password-123',
        roleAssignments: [{ roleId: role.body.id, branchId: null }],
      })
    ).status,
  ).toBe(201);
  const reader = new ApiSession(t.app);
  expect((await reader.login('notify-reader@test.local', 'test-reader-password-123')).status).toBe(
    200,
  );
  await t
    .database!.db.insert(auditEvents)
    .values({ orgId: tenant.orgId, action: 'payroll_run.paid', entityType: 'payroll_run' });
  const result = await reader.get<TransactionNotificationList>('/notifications');
  expect(result.status).toBe(200);
  expect(result.body.items.every((item) => item.category === 'Sales')).toBe(true);
  expect(result.body.total).toBe(3);
});

it('keeps organization-wide price alerts visible while a branch is selected', async () => {
  const [event] = await t
    .database!.db.insert(auditEvents)
    .values({
      orgId: tenant.orgId,
      action: 'price.set',
      entityType: 'product_variant',
      occurredAt: new Date('2000-01-01T00:00:00Z'),
    })
    .returning();
  await owner.put('/auth/session/context', {
    organizationId: tenant.orgId,
    branchId: tenant.branchId,
  });
  const result = await owner.get<TransactionNotificationList>(
    '/notifications?fromDate=2000-01-01&toDate=2000-01-01',
  );
  expect(result.body.items.map((item) => item.id)).toEqual([event!.id]);
  await owner.put('/auth/session/context', { organizationId: tenant.orgId, branchId: null });
});

it('enforces CSRF and token validation and submits each event once, stopping after logout', async () => {
  const phone = await ownerSession(t.app, tenant);
  const token = 'ExpoPushToken[test-device-1]';
  expect((await phone.put('/notifications/push-subscription', { token: 'invalid' })).status).toBe(
    400,
  );
  const noCsrf = await t.app.inject({
    method: 'PUT',
    url: '/api/v1/notifications/push-subscription',
    headers: { cookie: `erp_session=${phone.sessionCookie}` },
    payload: { token },
  });
  expect(noCsrf.statusCode).toBe(403);
  expect((await phone.put('/notifications/push-subscription', { token })).status).toBe(204);
  // Fixtures are dated before registration except this newly committed transaction.
  await t
    .database!.db.update(mobilePushSubscriptions)
    .set({ createdAt: new Date(Date.now() - 1000) })
    .where(eq(mobilePushSubscriptions.token, token));
  const [event] = await t
    .database!.db.insert(auditEvents)
    .values({ orgId: tenant.orgId, action: 'price.set', entityType: 'product_variant' })
    .returning();
  const send = vi.fn(async () => Response.json({ data: { status: 'ok', id: 'test-ticket' } }));
  vi.stubGlobal('fetch', send);
  const worker = t.app.get(NotificationsService);
  await worker.deliver();
  expect(send).toHaveBeenCalledTimes(1);
  const deliveries = await t
    .database!.db.select()
    .from(mobilePushDeliveries)
    .where(eq(mobilePushDeliveries.eventId, event!.id));
  expect(deliveries).toHaveLength(1);
  await worker.deliver();
  expect(send).toHaveBeenCalledTimes(1);
  await phone.logout();
  await t
    .database!.db.insert(auditEvents)
    .values({ orgId: tenant.orgId, action: 'price.set', entityType: 'product_variant' });
  await worker.deliver();
  expect(send).toHaveBeenCalledTimes(1);
});

it('unregisters only the calling session', async () => {
  const phone = await ownerSession(t.app, tenant);
  const anotherPhone = await ownerSession(t.app, tenant);
  await phone.put('/notifications/push-subscription', { token: 'ExpoPushToken[phone-a]' });
  await anotherPhone.put('/notifications/push-subscription', { token: 'ExpoPushToken[phone-b]' });
  expect((await phone.request('DELETE', '/notifications/push-subscription')).status).toBe(204);
  const rows = await t.database!.db.select().from(mobilePushSubscriptions);
  expect(rows.some((row) => row.token === 'ExpoPushToken[phone-a]')).toBe(false);
  expect(rows.some((row) => row.token === 'ExpoPushToken[phone-b]')).toBe(true);
  await anotherPhone.request('DELETE', '/notifications/push-subscription');
});

it('removes tokens rejected by a delayed Expo receipt', async () => {
  const phone = await ownerSession(t.app, tenant);
  const token = 'ExpoPushToken[uninstalled-device]';
  await phone.put('/notifications/push-subscription', { token });
  const [event] = await t
    .database!.db.insert(auditEvents)
    .values({ orgId: tenant.orgId, action: 'price.set', entityType: 'product_variant' })
    .returning();
  await t.database!.db.insert(mobilePushDeliveries).values({
    token,
    eventId: event!.id,
    orgId: tenant.orgId,
    ticketId: 'uninstalled-ticket',
    submittedAt: new Date(Date.now() - 16 * 60_000),
  });
  const fetchReceipt = vi.fn(async () =>
    Response.json({
      data: {
        'uninstalled-ticket': { status: 'error', details: { error: 'DeviceNotRegistered' } },
      },
    }),
  );
  vi.stubGlobal('fetch', fetchReceipt);
  await t.app.get(NotificationsService).checkReceipts();
  expect(fetchReceipt).toHaveBeenCalledTimes(1);
  expect(
    await t
      .database!.db.select()
      .from(mobilePushSubscriptions)
      .where(eq(mobilePushSubscriptions.token, token)),
  ).toHaveLength(0);
  expect(
    await t
      .database!.db.select()
      .from(mobilePushDeliveries)
      .where(eq(mobilePushDeliveries.token, token)),
  ).toHaveLength(0);
});
