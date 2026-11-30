import { randomUUID } from 'node:crypto';
import type {
  PosQuote,
  PosShift,
  Product,
  SalesInvoice,
  SalesInvoiceList,
  SalesReturn,
  SalespersonList,
  StockAdjustment,
  UnitList,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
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
const eq = (a: string | null | undefined, b: string) => new ExactDecimal(a ?? '0').eq(b);
const key = () => {
  const id = randomUUID();
  return { id, headers: { 'Idempotency-Key': id } };
};

describe('Posted void, linked exchange, salesperson and receipt snapshot', () => {
  let t: TestApp;
  let s: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'VOIDX');
    s = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'VOIDXOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('voids by full linked reversal, links one exchange sale and snapshots the header', async () => {
    const shift = ok(
      await s.post<PosShift>('/pos/shifts', { registerId: tenant.registerId, openingFloat: '50' }),
    );
    const unit = ok(await s.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const day = new Date(`${shift.businessDate}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    const variantId = ok(
      await s.post<Product>('/products', {
        name: 'Void stock',
        productType: 'STOCK',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: day.toISOString().slice(0, 10) },
      }),
    ).variants[0]!.id;
    const opening = ok(
      await s.post<StockAdjustment>('/stock-adjustments', {
        kind: 'OPENING',
        warehouseId: tenant.warehouseId,
        businessDate: shift.businessDate,
        reason: 'Void test',
        lines: [{ variantId, quantity: '5', unitCost: '40' }],
      }),
    );
    ok(await s.post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, idem()));

    const people = ok(await s.get<SalespersonList>('/sales-salespeople'));
    expect(people.items.length).toBeGreaterThan(0);
    const me = people.items[0]!.id;
    const foreign = ok(await other.get<SalespersonList>('/sales-salespeople')).items[0]!.id;

    const sell = async (quantity: string, extra: Record<string, unknown> = {}) => {
      const input = { shiftId: shift.id, lines: [{ variantId, quantity }] };
      const quote = ok(await s.post<PosQuote>('/pos/quotes', input));
      const k = key();
      return s.post<SalesInvoice>(
        '/pos/checkouts',
        {
          ...input,
          quoteVersion: quote.quoteVersion,
          clientCommandId: k.id,
          tenders: [{ method: 'CASH', amount: quote.totals.gross }],
          ...extra,
        },
        k.headers,
      );
    };
    // Salesperson must be an active member of this organization.
    expect((await sell('1', { salespersonUserId: foreign })).status).toBe(422);
    const sale = ok(await sell('2', { salespersonUserId: me }));
    expect(sale.salespersonUserId).toBe(me);
    expect(sale.header.branchCode).not.toBe('');
    expect(sale.header.cashierName).not.toBe('');
    expect(sale.voided).toBe(false);

    // Void: every remaining line reversed and restocked; refund capped by original cash.
    const v = key();
    const voidBody = {
      clientCommandId: v.id,
      shiftId: shift.id,
      reason: 'Wrong customer rung up',
      refunds: [{ method: 'CASH', amount: '200' }],
    };
    expect((await other.post(`/sales-invoices/${sale.id}/void`, voidBody, v.headers)).status).toBe(
      404,
    );
    const [a, b] = await Promise.all([
      s.post<SalesReturn>(`/sales-invoices/${sale.id}/void`, voidBody, v.headers),
      s.post<SalesReturn>(`/sales-invoices/${sale.id}/void`, voidBody, v.headers),
    ]);
    const voided = ok(a);
    expect(ok(b).id).toBe(voided.id);
    expect(voided.kind).toBe('VOID');
    expect(eq(voided.refundTotal, '200')).toBe(true);
    expect(eq(voided.totals.gross, '200')).toBe(true);
    const after = ok(await s.get<SalesInvoice>(`/sales-invoices/${sale.id}`));
    expect(after.voided).toBe(true);
    expect(after.returnStatus).toBe('FULL');
    const again = key();
    expect(
      (
        await s.post(
          `/sales-invoices/${sale.id}/void`,
          { ...voidBody, clientCommandId: again.id },
          again.headers,
        )
      ).status,
    ).toBe(409);
    const stock = await t.database!.pool.query(
      'select quantity, value from valuation_balances where org_id=$1 and variant_id=$2',
      [tenant.orgId, variantId],
    );
    expect(eq(stock.rows[0].quantity, '5')).toBe(true);
    expect(eq(stock.rows[0].value, '200')).toBe(true);

    // Exchange: return one unit, then a new sale linked to that return (once only).
    const second = ok(await sell('2'));
    const r = key();
    const ret = ok(
      await s.post<SalesReturn>(
        '/sales-returns',
        {
          clientCommandId: r.id,
          invoiceId: second.id,
          shiftId: shift.id,
          reason: 'Exchange size',
          lines: [{ invoiceLineId: second.lines[0]!.id, quantity: '1', restock: true }],
          refunds: [{ method: 'CASH', amount: '100' }],
        },
        r.headers,
      ),
    );
    expect((await sell('1', { exchangeReturnId: voided.id })).status).toBe(422);
    const exchange = ok(await sell('1', { exchangeReturnId: ret.id }));
    expect(exchange.exchangeReturnId).toBe(ret.id);
    expect(exchange.exchangeReturnNumber).toBe(ret.documentNumber);
    expect((await sell('1', { exchangeReturnId: ret.id })).status).toBe(409);
    const linked = ok(await s.get<SalesReturn>(`/sales-returns/${ret.id}`));
    expect(linked.exchangeInvoiceId).toBe(exchange.id);

    // History filters: salesperson, tender, product text.
    const bySeller = ok(
      await s.get<SalesInvoiceList>(`/sales-invoices?salespersonUserId=${me}&tenderMethod=CASH`),
    );
    expect(bySeller.items.map((i) => i.id)).toContain(sale.id);
    expect(
      ok(await s.get<SalesInvoiceList>('/sales-invoices?tenderMethod=CARD')).items,
    ).toHaveLength(0);
    expect(
      ok(await s.get<SalesInvoiceList>('/sales-invoices?q=void%20stock')).total,
    ).toBeGreaterThanOrEqual(3);

    // Posted documents stay immutable at the database.
    await expect(
      t.database!.pool.query('update sales_invoices set header_snapshot=null where id=$1', [
        sale.id,
      ]),
    ).rejects.toThrow();
  });
});
