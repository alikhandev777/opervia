import { randomUUID } from 'node:crypto';
import type {
  PosQuote,
  PosShift,
  Product,
  SalesInvoice,
  SalesReturn,
  HeldCart,
  HeldCartList,
  StockAdjustment,
  UnitList,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { parties, customerProfiles } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { UnitOfWork } from '../src/core/db/unit-of-work.ts';
import { PartiesService } from '../src/modules/parties/public.ts';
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

function ok<T>(res: ApiResponse<T>): T {
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(200);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

describe('POS checkout on real PostgreSQL', () => {
  let t: TestApp;
  let owner: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'CHECKOUT');
    owner = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'CHECKOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });
  it('repairs a missing walk-in without changing existing customers and remains idempotent', async () => {
    const legacy = await provisionTenant(t.app, 'WALKREPAIR');
    const uow = t.app.get(UnitOfWork, { strict: false });
    await uow.run(async (tx) => {
      const [walk] = await tx
        .select()
        .from(parties)
        .where(and(eq(parties.orgId, legacy.orgId), eq(parties.isWalkIn, true)));
      await tx
        .delete(customerProfiles)
        .where(
          and(eq(customerProfiles.orgId, legacy.orgId), eq(customerProfiles.partyId, walk!.id)),
        );
      await tx
        .delete(parties)
        .where(and(eq(parties.orgId, legacy.orgId), eq(parties.id, walk!.id)));
    });
    const cashier = await ownerSession(t.app, legacy);
    const unit = ok(await cashier.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const product = ok(
      await cashier.post<Product>('/products', {
        name: 'Walk-in repair service',
        productType: 'SERVICE',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
      }),
    );
    const quoteInput = {
      warehouseId: legacy.warehouseId,
      lines: [{ variantId: product.variants[0]!.id, quantity: '2' }],
    };
    const missing = await cashier.post('/pos/quotes', quoteInput);
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ code: 'WALK_IN_MISSING' });
    const svc = t.app.get(PartiesService, { strict: false });
    const auth = {
      organizationId: legacy.orgId,
      branchId: null,
      userId: legacy.ownerUserId,
      sessionId: randomUUID(),
      sessionExpiresAt: new Date(Date.now() + 60000),
      permissions: new Set(['parties.manage']),
    };
    const created = await svc.repairWalkIn(auth);
    expect(created.created).toBe(true);
    expect(await svc.repairWalkIn(auth)).toEqual({ id: created.id, created: false });
    const customer = await uow.run((tx) => svc.customerForSale(tx, legacy.orgId, null));
    expect(customer.isWalkIn).toBe(true);
    expect(new ExactDecimal(customer.creditLimit).isZero()).toBe(true);
    const quote = ok(await cashier.post<PosQuote>('/pos/quotes', quoteInput));
    expect(new ExactDecimal(quote.totals.gross).eq(200)).toBe(true);
  });
  it('posts and refunds without any register, even with an existing open legacy shift', async () => {
    const isolated = await provisionTenant(t.app, 'SHIFTLESS');
    const cashier = await ownerSession(t.app, isolated);
    const shift = ok(
      await cashier.post<PosShift>('/pos/shifts', {
        registerId: isolated.registerId,
        openingFloat: '0',
      }),
    );
    const unit = ok(await cashier.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(
      await cashier.post<Product>('/products', {
        name: 'Register independent service',
        productType: 'SERVICE',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: shift.businessDate },
      }),
    ).variants[0]!.id;
    const input = { warehouseId: isolated.warehouseId, lines: [{ variantId, quantity: '1' }] };
    expect((await other.post('/pos/quotes', input)).status).toBe(404);
    expect((await cashier.post('/pos/quotes', { ...input, shiftId: shift.id })).status).toBe(422);
    const held = ok(
      await cashier.post<HeldCart>('/pos/held-carts', {
        warehouseId: input.warehouseId,
        label: 'Test cart',
        cart: { lines: input.lines },
      }),
    );
    expect(held.registerId).toBeNull();
    const update = {
      warehouseId: input.warehouseId,
      label: 'Updated cart',
      cart: { lines: input.lines },
      replaceHeldCartId: held.id,
      expectedRevision: held.revision,
    };
    expect((await other.post('/pos/held-carts', update)).status).toBe(404);
    const updated = ok(await cashier.post<HeldCart>('/pos/held-carts', update));
    expect(updated.id).toBe(held.id);
    expect(updated.revision).not.toBe(held.revision);
    expect((await cashier.post('/pos/held-carts', update)).status).toBe(409);
    expect(
      (
        await cashier.request(
          'DELETE',
          `/pos/held-carts/${held.id}?expectedRevision=${held.revision}`,
        )
      ).status,
    ).toBe(409);
    expect(
      ok(await cashier.get<HeldCartList>(`/pos/held-carts?warehouseId=${input.warehouseId}`)).items,
    ).toHaveLength(1);
    const quote = ok(await cashier.post<PosQuote>('/pos/quotes', input));
    const id = randomUUID();
    const command = {
      ...input,
      heldCartId: held.id,
      heldCartRevision: updated.revision,
      quoteVersion: quote.quoteVersion,
      clientCommandId: id,
      tenders: [{ method: 'CASH', amount: '100', tendered: '150' }],
    };
    const staleCommandId = randomUUID();
    expect(
      (
        await cashier.post(
          '/pos/checkouts',
          { ...command, heldCartRevision: held.revision, clientCommandId: staleCommandId },
          { 'Idempotency-Key': staleCommandId },
        )
      ).status,
    ).toBe(409);
    const posted = ok(
      await cashier.post<SalesInvoice>('/pos/checkouts', command, { 'Idempotency-Key': id }),
    );
    expect(posted.shiftId).toBeNull();
    expect(posted.registerId).toBeNull();
    expect(new ExactDecimal(posted.changeGiven).eq(50)).toBe(true);
    expect(
      ok(await cashier.post<SalesInvoice>('/pos/checkouts', command, { 'Idempotency-Key': id })).id,
    ).toBe(posted.id);
    expect(
      ok(await cashier.get<HeldCartList>(`/pos/held-carts?warehouseId=${input.warehouseId}`)).items,
    ).toHaveLength(0);
    const returnId = randomUUID();
    const refund = ok(
      await cashier.post<SalesReturn>(
        '/sales-returns',
        {
          invoiceId: posted.id,
          clientCommandId: returnId,
          reason: 'Shiftless cash refund',
          lines: [{ invoiceLineId: posted.lines[0]!.id, quantity: '1', restock: true }],
          refunds: [{ method: 'CASH', amount: '100' }],
        },
        { 'Idempotency-Key': returnId },
      ),
    );
    expect(refund.shiftId).toBeNull();
    expect(new ExactDecimal(refund.refundTotal).eq(100)).toBe(true);
    const unchanged = ok(await cashier.get<PosShift>(`/pos/shifts/${shift.id}`));
    expect(unchanged.version).toBe(shift.version);
    expect(new ExactDecimal(unchanged.expectedCash).eq(0)).toBe(true);
  });
  it('rejects stale quotes and walk-in credit, posts a split sale once, and serializes overselling', async () => {
    const shift = ok(
      await owner.post<PosShift>('/pos/shifts', {
        registerId: tenant.registerId,
        openingFloat: '0',
      }),
    );
    const unit = ok(await owner.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const day = new Date(`${shift.businessDate}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    const variantId = ok(
      await owner.post<Product>('/products', {
        name: 'Checkout stock',
        productType: 'STOCK',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: day.toISOString().slice(0, 10) },
      }),
    ).variants[0]!.id;
    const opening = ok(
      await owner.post<StockAdjustment>('/stock-adjustments', {
        kind: 'OPENING',
        warehouseId: tenant.warehouseId,
        businessDate: shift.businessDate,
        reason: 'Checkout test',
        lines: [{ variantId, quantity: '3', unitCost: '40' }],
      }),
    );
    ok(
      await owner.post(
        `/stock-adjustments/${opening.id}/post`,
        { version: opening.version },
        idem(),
      ),
    );
    const input = { shiftId: shift.id, lines: [{ variantId, quantity: '1' }] };
    const quote = ok(await owner.post<PosQuote>('/pos/quotes', input));
    const command = (
      quoteVersion: string,
      tenders: { method: string; amount: string; tendered?: string; reference?: string }[],
    ) => ({ ...input, quoteVersion, clientCommandId: randomUUID(), tenders });
    const submit = (data: ReturnType<typeof command>, session = owner) =>
      session.post<SalesInvoice>('/pos/checkouts', data, {
        'Idempotency-Key': data.clientCommandId,
      });
    expect(
      (await submit(command('0'.repeat(64), [{ method: 'CASH', amount: '100' }]))).status,
    ).toBe(409);
    expect((await submit(command(quote.quoteVersion, []))).status).toBe(422);
    const sale = command(quote.quoteVersion, [
      { method: 'CASH', amount: '40', tendered: '50' },
      { method: 'CARD', amount: '60', reference: 'CHECKOUT-REF-1' },
    ]);
    expect((await submit(sale, other)).status).toBe(404);
    const results = await Promise.all([submit(sale), submit(sale)]);
    const invoice = ok(results[0]!);
    expect(ok(results[1]!).id).toBe(invoice.id);
    expect(new ExactDecimal(invoice.changeGiven).eq('10')).toBe(true);
    expect(new ExactDecimal(invoice.cogsTotal ?? '0').eq('40')).toBe(true);
    expect((await submit({ ...sale, tenders: [{ method: 'CASH', amount: '100' }] })).status).toBe(
      409,
    );
    const cart2 = { ...input, lines: [{ variantId, quantity: '2' }] };
    const quote2 = ok(await owner.post<PosQuote>('/pos/quotes', cart2));
    const next = () => ({
      ...command(quote2.quoteVersion, [{ method: 'CASH', amount: '200' }]),
      ...cart2,
    });
    const race = await Promise.all([submit(next()), submit(next())]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 422]);
    const counts = await t.database!.pool.query(
      'select count(*)::int as n from sales_invoices where org_id=$1',
      [tenant.orgId],
    );
    expect(counts.rows[0].n).toBe(2);
    const balance = await t.database!.pool.query(
      'select quantity, value from valuation_balances where org_id=$1 and variant_id=$2',
      [tenant.orgId, variantId],
    );
    expect(new ExactDecimal(balance.rows[0].quantity).isZero()).toBe(true);
    expect(new ExactDecimal(balance.rows[0].value).isZero()).toBe(true);
    const updated = ok(await owner.get<PosShift>(`/pos/shifts/${shift.id}`));
    expect(new ExactDecimal(updated.expectedCash).eq('240')).toBe(true);
    ok(
      await owner.post(
        `/pos/shifts/${shift.id}/close`,
        { version: updated.version, countedCash: '240' },
        idem(),
      ),
    );
    expect(ok(await submit(sale)).id).toBe(invoice.id);
  });
});
