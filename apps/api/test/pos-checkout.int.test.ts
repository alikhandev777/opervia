import { randomUUID } from 'node:crypto';
import type {
  Brand,
  CatalogDiscount,
  CatalogDiscountList,
  CatalogDiscountEditor,
  Category,
  InventoryItemList,
  SalesInvoiceList,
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
import { parties, customerProfiles, accountMappings, journalLines, stockMovements } from '@erp/db';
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
  it('schedules product and whole-brand POS discounts atomically and posts the quoted discount', async () => {
    const promoTenant = await provisionTenant(t.app, 'PROMOTIONS');
    const cashier = await ownerSession(t.app, promoTenant);
    const unit = ok(await cashier.get<UnitList>('/units')).items[0]!;
    const brand = ok(
      await cashier.post<Brand>('/brands', { name: 'Promotion brand', code: 'PROMO' }),
    );
    const category = ok(
      await cashier.post<Category>('/categories', { name: 'Skin Care', code: 'SKIN' }),
    );
    async function product(name: string, brandId?: string, categoryId?: string) {
      return ok(
        await cashier.post<Product>('/products', {
          name,
          brandId,
          categoryId,
          productType: 'SERVICE',
          baseUnitId: unit.id,
          defaultVariant: { retailPrice: '20.50', priceEffectiveFrom: '2020-01-01' },
        }),
      );
    }
    const a = await product('Promotion A', brand.id, category.id);
    const b = await product('Promotion B', brand.id);
    const c = await product('Promotion C', undefined, category.id);
    const d = await product('Promotion D');
    const input = {
      warehouseId: promoTenant.warehouseId,
      lines: [a, b, c, d].map((p) => ({ variantId: p.variants[0]!.id, quantity: '2' })),
    };
    const quote = () => cashier.post<PosQuote>('/pos/quotes', input).then(ok);
    const before = await quote();
    const today = before.businessDate;
    const day = (offset: number) =>
      new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
    const schedule = {
      name: 'Brand weekend',
      discountType: 'PERCENTAGE',
      value: '12.5',
      startDate: today,
      endDate: today,
      brandIds: [brand.id],
      productIds: [a.id, c.id],
    };
    const create = (body: typeof schedule) =>
      cashier.post<CatalogDiscount>('/catalog-discounts', body);
    expect(
      ok(await create({ ...schedule, endDate: day(-1), startDate: day(-2) })).productCount,
    ).toBe(3);
    ok(await create({ ...schedule, startDate: day(1), endDate: day(3) }));
    expect((await quote()).quoteVersion).toBe(before.quoteVersion);
    const active = ok(await create(schedule));
    expect(active.productCount).toBe(3);
    const overlap = await create({ ...schedule, brandIds: [], productIds: [d.id, b.id] });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toMatchObject({
      code: 'DISCOUNT_PERIOD_OVERLAP',
      detail: expect.stringContaining(b.name),
    });
    expect((await create({ ...schedule, startDate: day(3), endDate: day(4) })).status).toBe(409);
    const fixed = {
      ...schedule,
      name: 'Fixed special',
      brandIds: [],
      productIds: [d.id],
      discountType: 'FIXED',
      value: '3.25',
    };
    const race = await Promise.all([create(fixed), create(fixed)]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    const filtered = ok(
      await cashier.get<CatalogDiscountList>('/catalog-discounts?q=AND%20week&pageSize=1&page=2'),
    );
    expect(filtered.total).toBe(3);
    expect(filtered.items.map((discount) => discount.name)).toEqual([schedule.name]);
    expect(ok(await cashier.get<CatalogDiscountList>('/catalog-discounts?q=%25')).total).toBe(0);
    expect((await other.post('/catalog-discounts', schedule)).status).toBe(422);
    expect(ok(await other.get<CatalogDiscountList>('/catalog-discounts')).items).toHaveLength(0);
    const priced = await quote();
    expect(priced.lines.map((line) => line.discount)).toEqual(['5.13', '5.13', '5.13', '6.50']);
    expect(priced.lines[1]!.catalogDiscountName).toBe(schedule.name);
    const bill = {
      ...input,
      clientCommandId: randomUUID(),
      quoteVersion: before.quoteVersion,
      tenders: [{ method: 'CASH', amount: priced.totals.gross }],
    };
    expect(
      (await cashier.post('/pos/checkouts', bill, { 'Idempotency-Key': bill.clientCommandId }))
        .body,
    ).toMatchObject({ code: 'QUOTE_CHANGED' });
    bill.clientCommandId = randomUUID();
    bill.quoteVersion = priced.quoteVersion;
    const sale = ok(
      await cashier.post<SalesInvoice>('/pos/checkouts', bill, {
        'Idempotency-Key': bill.clientCommandId,
      }),
    );
    expect(sale.lines[3]!.catalogDiscountName).toBe(fixed.name);
    expect(new ExactDecimal(sale.totals.discount).eq('21.89')).toBe(true);
    expect(
      (await cashier.post('/pos/quotes', { ...input, orderDiscount: '1' })).body,
    ).toMatchObject({ code: 'DISCOUNT_ALREADY_APPLIED' });
    const path = `/catalog-discounts/${active.id}`;
    const terms = {
      name: 'Skin special',
      version: active.version,
      value: '10',
      discountType: 'PERCENTAGE',
      startDate: today,
      endDate: today,
    };
    expect((await other.get(path)).status).toBe(404);
    expect((await other.put(path, terms)).status).toBe(404);
    expect((await other.request('DELETE', path + '?version=1')).status).toBe(404);
    expect(
      (await cashier.put(path, { ...terms, targets: { brandIds: [], productIds: [d.id] } })).status,
    ).toBe(409);
    expect((await quote()).quoteVersion).toBe(priced.quoteVersion);
    const changed = ok(
      await cashier.put<CatalogDiscount>(path, {
        ...terms,
        targets: { brandIds: [brand.id], categoryId: category.id, productIds: [] },
      }),
    );
    expect(changed.productCount).toBe(1);
    expect(ok(await cashier.get<CatalogDiscountEditor>(path))).toMatchObject({
      category: { id: category.id },
      brands: [{ id: brand.id }],
      products: [],
    });
    expect((await quote()).lines.map((l) => l.discount)).toEqual(['4.10', '0.00', '0.00', '6.50']);
    expect((await cashier.put(path, terms)).status).toBe(409);
    expect((await cashier.request('DELETE', path + '?version=1')).status).toBe(409);
    const categoryOnly = ok(
      await cashier.put<CatalogDiscount>(path, {
        ...terms,
        version: changed.version,
        targets: { brandIds: [], categoryId: category.id, productIds: [] },
      }),
    );
    expect(categoryOnly.productCount).toBe(2);
    expect((await quote()).lines.map((l) => l.discount)).toEqual(['4.10', '0.00', '4.10', '6.50']);
    expect(
      (await cashier.request('DELETE', path + '?version=' + categoryOnly.version)).status,
    ).toBe(204);
    expect((await cashier.get(path)).status).toBe(404);
    expect(
      ok(await cashier.get<CatalogDiscountList>('/catalog-discounts')).items.some(
        (d) => d.id === active.id,
      ),
    ).toBe(false);
    expect((await quote()).lines.map((l) => l.discount)).toEqual(['0.00', '0.00', '0.00', '6.50']);
    expect(
      ok(await cashier.get<SalesInvoice>('/sales-invoices/' + sale.id)).lines[0],
    ).toMatchObject({ catalogDiscountName: schedule.name, discount: sale.lines[0]!.discount });
    expect(ok(await create(schedule)).productCount).toBe(3);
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
  it('posts a same-screen return once, restores stock and credits cash without an original invoice', async () => {
    const isolated = await provisionTenant(t.app, 'UNLINKEDRET');
    const cashier = await ownerSession(t.app, isolated);
    const unit = ok(await cashier.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(await cashier.post<Product>('/products', {
      name: 'Standalone returned stock', productType: 'STOCK', baseUnitId: unit.id,
      defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
    })).variants[0]!.id;
    const input = { warehouseId: isolated.warehouseId, lines: [{ variantId, quantity: '1' }] };
    const quote = ok(await cashier.post<PosQuote>('/pos/quotes', input));
    const opening = ok(await cashier.post<StockAdjustment>('/stock-adjustments', {
      kind: 'OPENING', warehouseId: isolated.warehouseId, businessDate: quote.businessDate,
      reason: 'Standalone return test', lines: [{ variantId, quantity: '1', unitCost: '40' }],
    }));
    ok(await cashier.post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, idem()));
    const submit = (data: object, key: string) => cashier.post<SalesInvoice>('/pos/checkouts', data, { 'Idempotency-Key': key });
    const saleKey = randomUUID();
    const sale = ok(await submit({ ...input, quoteVersion: quote.quoteVersion, clientCommandId: saleKey,
      tenders: [{ method: 'CASH', amount: quote.totals.gross }] }, saleKey));
    const quantity = async () => Number(ok(await cashier.get<InventoryItemList>(`/inventory/items?warehouseId=${isolated.warehouseId}`)).items.find((r) => r.variantId === variantId)?.quantity ?? 0);
    expect(await quantity()).toBe(0);
    const retQuote = ok(await cashier.post<PosQuote>('/pos/quotes', { ...input, returnMode: true }));
    expect(retQuote.quoteVersion).not.toBe(quote.quoteVersion);
    const staleKey = randomUUID();
    expect((await submit({ ...input, returnMode: true, quoteVersion: quote.quoteVersion, clientCommandId: staleKey,
      tenders: [{ method: 'CASH', amount: quote.totals.gross }] }, staleKey)).status).toBe(409);
    expect(await quantity()).toBe(0);
    const key = randomUUID();
    const command = { ...input, returnMode: true, quoteVersion: retQuote.quoteVersion, clientCommandId: key,
      tenders: [{ method: 'CASH', amount: retQuote.totals.gross }] };
    const returned = ok(await submit(command, key));
    expect(ok(await submit(command, key)).id).toBe(returned.id);
    expect(Number(returned.totals.gross)).toBe(-100);
    expect(Number(returned.paidTotal)).toBe(-100);
    expect(Number(returned.lines[0]!.quantity)).toBe(-1);
    expect(Number(returned.cogsTotal)).toBe(-40);
    expect(await quantity()).toBe(1);
    expect(ok(await cashier.get<SalesInvoice>(`/sales-invoices/${sale.id}`)).returnStatus).toBe('NONE');
    expect(ok(await cashier.get<SalesInvoiceList>(`/sales-invoices?q=${returned.documentNumber}`)).items[0]?.id).toBe(returned.id);
    const uow = t.app.get(UnitOfWork, { strict: false });
    const cash = await uow.run(async (tx) => {
      const [mapping] = await tx.select().from(accountMappings).where(and(eq(accountMappings.orgId, isolated.orgId), eq(accountMappings.mappingKey, 'CASH_ON_HAND')));
      return tx.select().from(journalLines).where(and(eq(journalLines.orgId, isolated.orgId), eq(journalLines.journalEntryId, returned.journalEntryId), eq(journalLines.accountId, mapping!.accountId)));
    });
    expect(cash).toHaveLength(1);
    expect(Number(cash[0]!.credit)).toBe(100);
    expect(Number(cash[0]!.debit)).toBe(0);
    expect((await other.get(`/sales-invoices/${returned.id}`)).status).toBe(404);
  });
  it('accepts an unlinked return for stock with no cost history and posts the cash refund once', async () => {
    const isolated = await provisionTenant(t.app, 'ZEROCOSTRET');
    const cashier = await ownerSession(t.app, isolated);
    const unit = ok(await cashier.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(await cashier.post<Product>('/products', {
      name: 'Returned stock without cost history', productType: 'STOCK', baseUnitId: unit.id,
      defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
    })).variants[0]!.id;
    const uow = t.app.get(UnitOfWork, { strict: false });
    const movements = () => uow.run((tx) => tx.select().from(stockMovements).where(and(
      eq(stockMovements.orgId, isolated.orgId), eq(stockMovements.warehouseId, isolated.warehouseId),
      eq(stockMovements.variantId, variantId),
    )));
    expect(await movements()).toHaveLength(0);
    const input = { warehouseId: isolated.warehouseId, returnMode: true, lines: [{ variantId, quantity: '2' }] };
    const quote = ok(await cashier.post<PosQuote>('/pos/quotes', input));
    const key = randomUUID();
    const command = { ...input, quoteVersion: quote.quoteVersion, clientCommandId: key,
      tenders: [{ method: 'CASH', amount: quote.totals.gross }] };
    const submit = () => cashier.post<SalesInvoice>('/pos/checkouts', command, { 'Idempotency-Key': key });
    const returned = ok(await submit());
    expect(ok(await submit()).id).toBe(returned.id);
    expect(Number(returned.totals.gross)).toBe(-200);
    expect(Number(returned.paidTotal)).toBe(-200);
    expect(Number(returned.cogsTotal)).toBe(0);
    const item = ok(await cashier.get<InventoryItemList>(`/inventory/items?warehouseId=${isolated.warehouseId}`)).items.find((r) => r.variantId === variantId);
    expect(Number(item?.quantity)).toBe(2);
    expect(item?.value).not.toBeNull();
    expect(Number(item?.value)).toBe(0);
    const rows = await movements();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.movementType).toBe('CUSTOMER_RETURN');
    expect(Number(rows[0]!.quantity)).toBe(2);
    expect(Number(rows[0]!.unitCost)).toBe(0);
    expect(Number(rows[0]!.value)).toBe(0);
    const cash = await uow.run(async (tx) => {
      const [mapping] = await tx.select().from(accountMappings).where(and(eq(accountMappings.orgId, isolated.orgId), eq(accountMappings.mappingKey, 'CASH_ON_HAND')));
      return tx.select().from(journalLines).where(and(eq(journalLines.orgId, isolated.orgId), eq(journalLines.journalEntryId, returned.journalEntryId), eq(journalLines.accountId, mapping!.accountId)));
    });
    expect(cash).toHaveLength(1);
    expect(Number(cash[0]!.credit)).toBe(200);
    expect(Number(cash[0]!.debit)).toBe(0);
    const beforeCancellation = ok(await cashier.get<SalesInvoice>(`/sales-invoices/${returned.id}`));
    expect(beforeCancellation.posReturnCancellationEligible).toBe(true);
    const cancelKey = randomUUID();
    const cancellation = { clientCommandId: cancelKey, reason: 'Wrong return entered', refunds: [] };
    const cancel = (session = cashier) => session.post<SalesReturn>(`/sales-invoices/${returned.id}/void`, cancellation, { 'Idempotency-Key': cancelKey });
    expect((await cancel(other)).status).toBe(404);
    const result = ok(await cancel());
    expect(result.exchangeInvoiceNumber).toMatch(/^RC-/);
    expect(ok(await cancel()).exchangeInvoiceId).toBe(result.exchangeInvoiceId);
    const nextKey = randomUUID();
    expect((await cashier.post(`/sales-invoices/${returned.id}/void`, { ...cancellation, clientCommandId: nextKey }, { 'Idempotency-Key': nextKey })).status).toBe(409);
    const reopened = ok(await cashier.get<SalesInvoice>(`/sales-invoices/${returned.id}`));
    expect(reopened.voided).toBe(true);
    expect(reopened.posReturnCancellationEligible).toBe(false);
    const reversed = ok(await cashier.get<SalesInvoice>(`/sales-invoices/${result.exchangeInvoiceId}`));
    expect(Number(reversed.totals.gross)).toBe(200);
    expect(Number(reversed.paidTotal)).toBe(200);
    expect(Number(reversed.cogsTotal)).toBe(0);
    expect((await movements()).map((m) => Number(m.quantity)).sort((a,b) => a-b)).toEqual([-2, 2]);
    const after = ok(await cashier.get<InventoryItemList>(`/inventory/items?warehouseId=${isolated.warehouseId}`)).items.find((r) => r.variantId === variantId);
    expect(Number(after?.quantity ?? 0)).toBe(0);
    const reversedCash = await uow.run(async (tx) => {
      const [mapping] = await tx.select().from(accountMappings).where(and(eq(accountMappings.orgId, isolated.orgId), eq(accountMappings.mappingKey, 'CASH_ON_HAND')));
      return tx.select().from(journalLines).where(and(eq(journalLines.orgId, isolated.orgId), eq(journalLines.journalEntryId, reversed.journalEntryId), eq(journalLines.accountId, mapping!.accountId)));
    });
    expect(reversedCash).toHaveLength(1);
    expect(Number(reversedCash[0]!.debit)).toBe(200);
    expect(Number(reversedCash[0]!.credit)).toBe(0);
    const reverseKey = randomUUID();
    expect((await cashier.post(`/sales-invoices/${reversed.id}/void`, { clientCommandId: reverseKey, reason: 'Invalid second reversal', refunds: [{ method: 'CASH', amount: '200' }] }, { 'Idempotency-Key': reverseKey })).status).toBe(422);

  });
  it('uses the original invoice rate for an inline return and reverses original stock cost once', async () => {
    const isolated = await provisionTenant(t.app, 'LINKEDRET');
    const cashier = await ownerSession(t.app, isolated);
    const unit = ok(await cashier.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(await cashier.post<Product>('/products', {
      name: 'Linked returned stock', productType: 'STOCK', baseUnitId: unit.id,
      defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
    })).variants[0]!.id;
    const input = { warehouseId: isolated.warehouseId, lines: [{ variantId, quantity: '1' }] };
    const saleInput = { ...input, lines: [{ variantId, quantity: '1', unitPrice: '125', discount: '5' }] };
    const quote = ok(await cashier.post<PosQuote>('/pos/quotes', saleInput));
    const opening = ok(await cashier.post<StockAdjustment>('/stock-adjustments', {
      kind: 'OPENING', warehouseId: isolated.warehouseId, businessDate: quote.businessDate,
      reason: 'Linked return test', lines: [{ variantId, quantity: '1', unitCost: '40' }],
    }));
    ok(await cashier.post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, idem()));
    const submit = (data: object, key: string) => cashier.post<SalesInvoice>('/pos/checkouts', data, { 'Idempotency-Key': key });
    const saleKey = randomUUID();
    const sale = ok(await submit({ ...saleInput, quoteVersion: quote.quoteVersion, clientCommandId: saleKey, overrideReason: 'Original receipt special price',
      tenders: [{ method: 'CASH', amount: quote.totals.gross }] }, saleKey));
    const quantity = async () => Number(ok(await cashier.get<InventoryItemList>(`/inventory/items?warehouseId=${isolated.warehouseId}`)).items.find((r) => r.variantId === variantId)?.quantity ?? 0);
    expect(await quantity()).toBe(0);
    const returnInput = { ...input, returnMode: true, returnInvoiceId: sale.id };
    const retQuote = ok(await cashier.post<PosQuote>('/pos/quotes', returnInput));
    expect(Number(retQuote.lines[0]!.unitPrice)).toBe(125);
    expect(Number(retQuote.lines[0]!.discount)).toBe(5);
    expect(Number(retQuote.totals.gross)).toBe(120);
    expect((await cashier.post('/pos/quotes', { ...returnInput, lines: [{ variantId, quantity: '2' }] })).status).toBe(422);
    expect(retQuote.quoteVersion).not.toBe(quote.quoteVersion);
    const staleKey = randomUUID();
    expect((await submit({ ...returnInput, quoteVersion: quote.quoteVersion, clientCommandId: staleKey,
      tenders: [{ method: 'CASH', amount: quote.totals.gross }] }, staleKey)).status).toBe(409);
    expect(await quantity()).toBe(0);
    const key = randomUUID();
    const command = { ...returnInput, quoteVersion: retQuote.quoteVersion, clientCommandId: key,
      tenders: [{ method: 'CASH', amount: retQuote.totals.gross }] };
    const returned = ok(await submit(command, key));
    expect(ok(await submit(command, key)).id).toBe(returned.id);
    expect(Number(returned.totals.gross)).toBe(-120);
    expect(Number(returned.paidTotal)).toBe(-120);
    expect(Number(returned.lines[0]!.quantity)).toBe(-1);
    expect(Number(returned.cogsTotal)).toBe(-40);
    expect(await quantity()).toBe(1);
    expect(ok(await cashier.get<SalesInvoice>(`/sales-invoices/${returned.id}`)).posReturnCancellationEligible).toBe(false);
    const detail = ok(await cashier.get<SalesReturn>(`/sales-returns/${returned.id}`));
    expect(detail.invoiceId).toBe(sale.id);
    expect(detail.invoiceNumber).toBe(sale.documentNumber);
    expect((await cashier.post('/pos/quotes', returnInput)).status).toBe(422);
    expect(ok(await cashier.get<SalesInvoice>(`/sales-invoices/${sale.id}`)).returnStatus).toBe('FULL');
    expect(ok(await cashier.get<SalesInvoiceList>(`/sales-invoices?q=${returned.documentNumber}`)).items[0]?.id).toBe(returned.id);
    const uow = t.app.get(UnitOfWork, { strict: false });
    const cash = await uow.run(async (tx) => {
      const [mapping] = await tx.select().from(accountMappings).where(and(eq(accountMappings.orgId, isolated.orgId), eq(accountMappings.mappingKey, 'CASH_ON_HAND')));
      return tx.select().from(journalLines).where(and(eq(journalLines.orgId, isolated.orgId), eq(journalLines.journalEntryId, returned.journalEntryId), eq(journalLines.accountId, mapping!.accountId)));
    });
    expect(cash).toHaveLength(1);
    expect(Number(cash[0]!.credit)).toBe(120);
    expect(Number(cash[0]!.debit)).toBe(0);
    expect((await other.get(`/sales-invoices/${returned.id}`)).status).toBe(404);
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
