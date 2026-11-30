import { randomUUID } from 'node:crypto';
import type {
  Customer,
  GoodsReceipt,
  OpenItemList,
  PosQuote,
  PosShift,
  Product,
  PurchaseInvoice,
  PurchaseOrder,
  SalesInvoice,
  SalesReturn,
  TrialBalance,
  UnitList,
  Vendor,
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
function ok<T>(r: ApiResponse<T>): T {
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
}
const m = (v: string | null | undefined) => new ExactDecimal(v ?? '0').toFixed(2);
const key = () => {
  const id = randomUUID();
  return { clientCommandId: id, headers: { 'Idempotency-Key': id } };
};

describe('Phase 4 golden purchasing -> sale -> refund and reconciliation', () => {
  let t: TestApp;
  let s: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'SALESGOLD');
    s = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'SALESGOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });
  it('receives lots, posts AP, sells with credit and cash, refunds original lot cost and reconciles GL', async () => {
    const shift = ok(
      await s.post<PosShift>('/pos/shifts', { registerId: tenant.registerId, openingFloat: '0' }),
    );
    const date = shift.businessDate;
    const warehouseId = tenant.warehouseId;
    const vendorId = ok(await s.post<Vendor>('/vendors', { name: 'Golden supplier' })).id;
    const customerId = ok(
      await s.post<Customer>('/customers', { name: 'Golden customer', creditLimit: '100' }),
    ).id;
    const unit = ok(await s.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(
      await s.post<Product>('/products', {
        name: 'Golden stock',
        productType: 'STOCK',
        baseUnitId: unit.id,
        trackLots: true,
        trackExpiry: true,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: date },
      }),
    ).variants[0]!.id;
    const expiry = new Date(`${date}T00:00:00Z`);
    expiry.setUTCDate(expiry.getUTCDate() + 60);
    const order = ok(
      await s.post<PurchaseOrder>('/purchase-orders', {
        warehouseId,
        vendorId,
        businessDate: date,
        lines: [{ variantId, quantity: '5', unitPrice: '40' }],
      }),
    );
    ok(await s.post(`/purchase-orders/${order.id}/approve`, { version: order.version }));
    const draft = ok(
      await s.post<GoodsReceipt>('/goods-receipts', {
        warehouseId,
        vendorId,
        purchaseOrderId: order.id,
        businessDate: date,
        lines: [
          {
            purchaseOrderLineId: order.lines[0]!.id,
            variantId,
            receivedQuantity: '5',
            unitPrice: '40',
            lotNumber: 'GOLD-LOT',
            expiryDate: expiry.toISOString().slice(0, 10),
          },
        ],
      }),
    );
    const grn = ok(
      await s.post<GoodsReceipt>(
        `/goods-receipts/${draft.id}/post`,
        { version: draft.version },
        idem(),
      ),
    );
    const pi = ok(
      await s.post<PurchaseInvoice>('/purchase-invoices', {
        vendorId,
        businessDate: date,
        supplierInvoiceNumber: 'GOLD-PI-1',
        lines: [{ goodsReceiptLineId: grn.lines[0]!.id, quantity: '5', unitPrice: '40' }],
      }),
    );
    ok(await s.post(`/purchase-invoices/${pi.id}/post`, { version: pi.version }, idem()));
    const input = { shiftId: shift.id, customerId, lines: [{ variantId, quantity: '2' }] };
    const quote = ok(await s.post<PosQuote>('/pos/quotes', input));
    expect(m(quote.totals.gross)).toBe('200.00');
    const rejected = key();
    expect(
      (
        await s.post(
          '/pos/checkouts',
          {
            ...input,
            quoteVersion: quote.quoteVersion,
            clientCommandId: rejected.clientCommandId,
            tenders: [],
          },
          rejected.headers,
        )
      ).status,
    ).toBe(422);
    const saleKey = key();
    const invoice = ok(
      await s.post<SalesInvoice>(
        '/pos/checkouts',
        {
          ...input,
          quoteVersion: quote.quoteVersion,
          clientCommandId: saleKey.clientCommandId,
          tenders: [{ method: 'CASH', amount: '120' }],
        },
        saleKey.headers,
      ),
    );
    expect(m(invoice.cogsTotal)).toBe('80.00');
    expect(m(invoice.creditAmount)).toBe('80.00');
    expect(invoice.lines[0]!.lots[0]?.lotNumber).toBe('GOLD-LOT');
    const bad = key();
    expect(
      (
        await s.post(
          '/sales-returns',
          {
            clientCommandId: bad.clientCommandId,
            invoiceId: invoice.id,
            shiftId: shift.id,
            reason: 'Too much',
            lines: [{ invoiceLineId: invoice.lines[0]!.id, quantity: '3', restock: true }],
          },
          bad.headers,
        )
      ).status,
    ).toBe(422);
    const over = key();
    expect(
      (
        await s.post(
          '/sales-returns',
          {
            clientCommandId: over.clientCommandId,
            invoiceId: invoice.id,
            shiftId: shift.id,
            reason: 'Too much refund',
            lines: [{ invoiceLineId: invoice.lines[0]!.id, quantity: '1', restock: true }],
            refunds: [{ method: 'CASH', amount: '21' }],
          },
          over.headers,
        )
      ).status,
    ).toBe(422);
    const returnKey = key();
    const command = {
      clientCommandId: returnKey.clientCommandId,
      invoiceId: invoice.id,
      shiftId: shift.id,
      reason: 'Original sale refund',
      lines: [{ invoiceLineId: invoice.lines[0]!.id, quantity: '1', restock: true }],
      refunds: [{ method: 'CASH', amount: '20' }],
    };
    expect((await other.post('/sales-returns', command, returnKey.headers)).status).toBe(404);
    const [a, b] = await Promise.all([
      s.post<SalesReturn>('/sales-returns', command, returnKey.headers),
      s.post<SalesReturn>('/sales-returns', command, returnKey.headers),
    ]);
    const returned = ok(a);
    expect(ok(b).id).toBe(returned.id);
    expect(m(returned.arReduction)).toBe('80.00');
    expect(m(returned.refundTotal)).toBe('20.00');
    expect(m(returned.lines[0]!.cogs)).toBe('40.00');
    expect(ok(await s.get<SalesInvoice>(`/sales-invoices/${invoice.id}`)).returnStatus).toBe(
      'PARTIAL',
    );
    const tb = ok(
      await s.get<TrialBalance>(`/reports/trial-balance?fromDate=${date}&toDate=${date}`),
    );
    expect(tb.isBalanced).toBe(true);
    expect(m(tb.rows.find((r) => r.accountCode === '1200')?.closingDebit)).toBe('160.00');
    expect(m(tb.rows.find((r) => r.accountCode === '2000')?.closingCredit)).toBe('200.00');
    expect(m(tb.rows.find((r) => r.accountCode === '1100')?.closingDebit)).toBe('0.00');
    expect(m(tb.rows.find((r) => r.accountCode === '5000')?.closingDebit)).toBe('40.00');
    const ar = ok(await s.get<OpenItemList>('/open-items?kind=AR')).items.find(
      (x) => x.sourceId === invoice.id,
    )!;
    expect(m(ar.outstandingAmount)).toBe('0.00');
    const valuation = await t.database!.pool.query(
      'select quantity,value from valuation_balances where org_id=$1 and variant_id=$2',
      [tenant.orgId, variantId],
    );
    expect(m(valuation.rows[0].quantity)).toBe('4.00');
    expect(m(valuation.rows[0].value)).toBe('160.00');
    const pool = t.database!.pool;
    await expect(
      pool.query('update sales_invoice_lines set sku=$1 where id=$2', [
        'TAMPER',
        invoice.lines[0]!.id,
      ]),
    ).rejects.toThrow();
    await expect(
      pool.query('update sales_invoice_lines set returned_quantity=2 where id=$1', [
        invoice.lines[0]!.id,
      ]),
    ).rejects.toThrow();
    await expect(
      pool.query(
        "insert into sales_tenders (org_id,document_type,document_id,shift_id,method,amount,tendered,change_given) values ($1,'SALE',$2,$3,'CASH',1,1,0)",
        [tenant.orgId, invoice.id, shift.id],
      ),
    ).rejects.toThrow();
    // Competing final returns serialize. The second must not create another refund.
    const finalReturn = () => {
      const k = key();
      return s.post<SalesReturn>(
        '/sales-returns',
        {
          ...command,
          clientCommandId: k.clientCommandId,
          refunds: [{ method: 'CASH', amount: '100' }],
        },
        k.headers,
      );
    };
    const race = await Promise.all([finalReturn(), finalReturn()]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(ok(await s.get<SalesInvoice>(`/sales-invoices/${invoice.id}`)).returnStatus).toBe(
      'FULL',
    );
    const closed = ok(await s.get<PosShift>(`/pos/shifts/${shift.id}`));
    expect(m(closed.expectedCash)).toBe('0.00');
    ok(
      await s.post(
        `/pos/shifts/${shift.id}/close`,
        { version: closed.version, countedCash: '0' },
        idem(),
      ),
    );
  });
});
