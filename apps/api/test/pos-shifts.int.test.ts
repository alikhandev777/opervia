/** Phase 4A: real Nest/Fastify, PostgreSQL migrations and generated contract validation. */
import type {
  AccountList,
  HeldCart,
  HeldCartList,
  PosShift,
  PosShiftList,
  Product,
  TrialBalance,
  UnitList,
} from '@erp/contracts';
import { idempotencyRecords } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  idem,
  ownerSession,
  provisionTenant,
  type ApiResponse,
  type ApiSession,
  type Tenant,
} from './helpers/session.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function ok<T>(response: ApiResponse<T>): T {
  expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(200);
  expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
  return response.body;
}

describe('POS shifts, cash movements and held carts', () => {
  let t: TestApp;
  let owner: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;

  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'POSSHIFT');
    owner = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'POSOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('automatically opens and resumes a unique register without a cashier selection', async () => {
    const autoTenant = await provisionTenant(t.app, 'POSAUTO');
    const cashier = await ownerSession(t.app, autoTenant);
    await cashier.refreshCsrf();
    expect((await cashier.post('/pos/shifts', {})).status).toBe(422);
    expect(
      (await cashier.post('/pos/shifts', { automatic: true, openingFloat: '50' })).status,
    ).toBe(422);
    const attempts = await Promise.all([
      cashier.post<PosShift>('/pos/shifts', { automatic: true }),
      cashier.post<PosShift>('/pos/shifts', { automatic: true }),
    ]);
    const first = ok(attempts[0]!);
    expect(ok(attempts[1]!).id).toBe(first.id);
    expect(first.registerId).toBe(autoTenant.registerId);
    expect(first.openingFloat).toBe('0.00');
    expect(ok(await cashier.get<PosShiftList>('/pos/shifts?status=OPEN')).total).toBe(1);
    expect((await other.get(`/pos/shifts/${first.id}`)).status).toBe(404);
    const closed = ok(
      await cashier.post<PosShift>(
        `/pos/shifts/${first.id}/close`,
        {
          version: first.version,
          countedCash: '0',
        },
        idem(),
      ),
    );
    expect(closed.status).toBe('CLOSED');
    const counted = ok(
      await cashier.post<PosShift>('/pos/shifts', {
        registerId: autoTenant.registerId,
        openingFloat: '25',
      }),
    );
    ok(
      await cashier.post<PosShift>(
        `/pos/shifts/${counted.id}/close`,
        {
          version: counted.version,
          countedCash: '25',
        },
        idem(),
      ),
    );
    const reopened = ok(await cashier.post<PosShift>('/pos/shifts', { automatic: true }));
    expect(reopened.id).not.toBe(counted.id);
    expect(reopened.openingFloat).toBe('25.00');
    expect(reopened.expectedCash).toBe('25.00');
  });

  it('serializes opening, prevents cross-tenant reads, and posts cash movements and variance exactly once', async () => {
    const input = { registerId: tenant.registerId, openingFloat: '100.00' };
    const attempts = await Promise.all([
      owner.post<PosShift>('/pos/shifts', input),
      owner.post<PosShift>('/pos/shifts', input),
    ]);
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
    const opened = ok(attempts.find((r) => r.status === 201)!);
    expect(opened.expectedCash).toBe('100.00');
    expect(opened.totals.salesCount).toBe(0);
    expect((await other.get(`/pos/shifts/${opened.id}`)).status).toBe(404);
    expect(ok(await other.get<PosShiftList>('/pos/shifts')).items).toEqual([]);
    expect((await other.post('/pos/shifts', input)).status).toBe(422);
    const accounts = ok(await owner.get<AccountList>('/accounts?pageSize=200')).items;
    const bank = accounts.find((a) => a.code === '1010')!;
    const ar = accounts.find((a) => a.code === '1100')!;
    const cash = accounts.find((a) => a.code === '1000')!;
    const path = `/pos/shifts/${opened.id}/cash-events`;
    for (const badAccount of [ar.id, cash.id]) {
      expect(
        (
          await owner.post(
            path,
            { type: 'PAY_IN', amount: '1', reason: 'Invalid counter', accountId: badAccount },
            idem(),
          )
        ).status,
      ).toBe(422);
    }
    expect(
      (
        await owner.post(
          path,
          { type: 'PAY_OUT', amount: '101', reason: 'Exceeds float', accountId: bank.id },
          idem(),
        )
      ).status,
    ).toBe(422);
    const key = idem();
    const payIn = { type: 'PAY_IN', amount: '50', reason: 'Bank withdrawal', accountId: bank.id };
    const receipts = await Promise.all([
      owner.post<PosShift>(path, payIn, key),
      owner.post<PosShift>(path, payIn, key),
    ]);
    expect(receipts.map((r) => r.status)).toEqual([200, 200]);
    expect(receipts[0]!.body).toEqual(receipts[1]!.body);
    expect(receipts[0]!.body.cashEvents).toHaveLength(1);
    expect(receipts[0]!.body.expectedCash).toBe('150.00');
    expect((await owner.post(path, { ...payIn, amount: '51' }, key)).status).toBe(409);
    // Simulate expiration of request replay storage: the financial identity remains permanent.
    await t
      .database!.db.delete(idempotencyRecords)
      .where(
        and(
          eq(idempotencyRecords.orgId, tenant.orgId),
          eq(idempotencyRecords.operationId, 'recordCashEvent'),
          eq(idempotencyRecords.idempotencyKey, key['idempotency-key']),
        ),
      );
    expect((await owner.post(path, payIn, key)).status).toBe(409);
    const paidOut = ok(
      await owner.post<PosShift>(
        path,
        { type: 'PAY_OUT', amount: '20', reason: 'Bank deposit', accountId: bank.id },
        idem(),
      ),
    );
    expect(paidOut.expectedCash).toBe('130.00');
    const closePath = `/pos/shifts/${opened.id}/close`;
    expect(
      (
        await owner.post(
          closePath,
          { version: opened.version, countedCash: '125', notes: 'Shortage' },
          idem(),
        )
      ).status,
    ).toBe(409);
    expect(
      (await owner.post(closePath, { version: paidOut.version, countedCash: '125' }, idem()))
        .status,
    ).toBe(422);
    const closeInput = {
      version: paidOut.version,
      countedCash: '125',
      notes: 'Cash count shortage',
    };
    const closeKey = idem();
    const closed = ok(await owner.post<PosShift>(closePath, closeInput, closeKey));
    expect(closed.status).toBe('CLOSED');
    expect(closed.variance).toBe('-5.00');
    expect(closed.expectedCash).toBe('130.00');
    expect(ok(await owner.post<PosShift>(closePath, closeInput, closeKey))).toEqual(closed);
    expect((await owner.post(path, payIn, idem())).status).toBe(409);
    // Direct SQL cannot modify or delete posted history, reopen the shift, or attach new money.
    const pool = t.database!.pool;
    const eventId = closed.cashEvents[0]!.id;
    for (const query of [
      'update cash_drawer_events set amount = amount + 1 where id = $1',
      'delete from cash_drawer_events where id = $1',
    ]) {
      await expect(pool.query(query, [eventId])).rejects.toMatchObject({ code: 'ERP03' });
    }
    for (const query of [
      "update pos_shifts set status = 'OPEN', version = version + 1 where id = $1",
      'update pos_shifts set expected_cash = 0, version = version + 1 where id = $1',
      'delete from pos_shifts where id = $1',
    ]) {
      await expect(pool.query(query, [opened.id])).rejects.toMatchObject({ code: 'ERP03' });
    }
    await expect(
      pool.query(
        `insert into cash_drawer_events
      (org_id, shift_id, event_type, amount, reason, account_id, created_by)
      select org_id, id, 'PAY_IN', 1, 'Unposted cash', $2, cashier_user_id from pos_shifts where id = $1`,
        [opened.id, bank.id],
      ),
    ).rejects.toMatchObject({ code: 'ERP03' });
    const next = ok(await owner.post<PosShift>('/pos/shifts', input));
    await expect(
      pool.query(
        `insert into cash_drawer_events
      (org_id, shift_id, event_type, amount, reason, account_id, created_by)
      select org_id, id, 'PAY_IN', 1, 'Unposted cash', $2, cashier_user_id from pos_shifts where id = $1`,
        [next.id, bank.id],
      ),
    ).rejects.toMatchObject({ code: 'ERP03' });
    await expect(
      pool.query(
        `update pos_shifts set status = 'CLOSED', version = version + 1,
      closed_at = now(), closed_by = cashier_user_id, counted_cash = 100, expected_cash = 99,
      variance = 1 where id = $1`,
        [next.id],
      ),
    ).rejects.toMatchObject({ code: 'ERP03' });
    await expect(
      pool.query(
        `update pos_shifts set status = 'CLOSED', version = version + 1,
      closed_at = now(), closed_by = cashier_user_id, counted_cash = 99, expected_cash = 100,
      variance = -1, notes = 'Missing journal' where id = $1`,
        [next.id],
      ),
    ).rejects.toMatchObject({ code: 'ERP03' });
    ok(
      await owner.post(
        `/pos/shifts/${next.id}/close`,
        { version: next.version, countedCash: '100' },
        idem(),
      ),
    );
    const tb = ok(
      await owner.get<TrialBalance>(
        `/reports/trial-balance?fromDate=${opened.businessDate}&toDate=${opened.businessDate}`,
      ),
    );
    expect(tb.isBalanced).toBe(true);
    expect(tb.rows.find((r) => r.accountCode === '1000')?.closingDebit).toBe('25.00'); // existing opening float was not income
    expect(tb.rows.find((r) => r.accountCode === '1010')?.closingCredit).toBe('30.00');
    expect(tb.rows.find((r) => r.accountCode === '6300')?.closingDebit).toBe('5.00');
  });

  it('persists and discards a scoped draft without stock or financial effects; rejects payment fields', async () => {
    const unit = ok(await owner.get<UnitList>('/units')).items[0]!;
    const product = ok(
      await owner.post<Product>('/products', {
        name: 'Held item',
        productType: 'STOCK',
        baseUnitId: unit.id,
      }),
    );
    const input = {
      registerId: tenant.registerId,
      label: 'Customer waiting',
      cart: { lines: [{ variantId: product.variants[0]!.id, quantity: '2' }] },
    };
    expect(
      (await owner.post('/pos/held-carts', { ...input, cart: { ...input.cart, tenders: [] } }))
        .status,
    ).toBe(400);
    const held = ok(await owner.post<HeldCart>('/pos/held-carts', input));
    expect(
      ok(await owner.get<HeldCartList>(`/pos/held-carts?registerId=${tenant.registerId}`)).items,
    ).toContainEqual(held);
    expect(
      ok(await other.get<HeldCartList>(`/pos/held-carts?registerId=${tenant.registerId}`)).items,
    ).toEqual([]);
    expect((await other.request('DELETE', `/pos/held-carts/${held.id}`)).status).toBe(404);
    expect((await owner.request('DELETE', `/pos/held-carts/${held.id}`)).status).toBe(204);
    expect(
      ok(await owner.get<HeldCartList>(`/pos/held-carts?registerId=${tenant.registerId}`)).items,
    ).toEqual([]);
  });
});
