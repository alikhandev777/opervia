import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExactDecimal } from '@erp/domain';
import type {
  PurchaseInvoice,
  PurchaseOrder,
  PurchaseReturn,
  GoodsReceipt,
  NextDocumentNumber,
  Product,
  Vendor,
  UnitList,
  InventoryItemList,
  OpenItemList,
  TrialBalance,
} from '@erp/contracts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';
import {
  idem,
  ownerSession,
  provisionTenant,
  type ApiResponse,
  type ApiSession,
} from './helpers/session.ts';

function success<T>(res: ApiResponse<T>) {
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(200);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}
describe('Purchasing and inventory reconciliation', () => {
  let t: TestApp, session: ApiSession, warehouseId: string, vendorId: string, variantId: string;
  const businessDate = '2026-08-01';
  beforeAll(async () => {
    t = await startTestApp();
    const tenant = await provisionTenant(t.app, 'PURCHASE');
    warehouseId = tenant.warehouseId;
    session = await ownerSession(t.app, tenant);
    vendorId = success(await session.post<Vendor>('/vendors', { name: 'Test supplier' })).id;
    const unit = success(await session.get<UnitList>('/units')).items[0]!;
    variantId = success(
      await session.post<Product>('/products', {
        name: 'Test lot item',
        productType: 'STOCK',
        baseUnitId: unit.id,
        trackLots: true,
        trackExpiry: true,
      }),
    ).variants[0]!.id;
  });
  afterAll(async () => {
    await t?.close();
  });
  it('partially receives a PO, serializes invoice matching and credits the original invoice while reconciling GRNI, AP and stock', async () => {
    const preview = async (type: 'PURCHASE_ORDER' | 'GOODS_RECEIPT') =>
      success(
        await session.get<NextDocumentNumber>(
          `/purchasing/next-number?documentType=${type}&businessDate=${businessDate}`,
        ),
      ).documentNumber;
    const poNumber = await preview('PURCHASE_ORDER');
    expect(poNumber).toMatch(/^PO-2026-\d{6}$/);
    const order = success(
      await session.post<PurchaseOrder>('/purchase-orders', {
        warehouseId,
        vendorId,
        businessDate,
        lines: [{ variantId, quantity: '10', unitPrice: '10' }],
      }),
    );
    expect(order.documentNumber).toBe(poNumber);
    const approved = success(
      await session.post<PurchaseOrder>('/purchase-orders/' + order.id + '/approve', {
        version: order.version,
      }),
    );
    expect(approved.documentNumber).toBe(poNumber);
    const grnNumber = await preview('GOODS_RECEIPT');
    expect(grnNumber).toMatch(/^GRN-2026-\d{6}$/);
    const draft = success(
      await session.post<GoodsReceipt>('/goods-receipts', {
        warehouseId,
        vendorId,
        purchaseOrderId: order.id,
        businessDate,
        lines: [
          {
            purchaseOrderLineId: order.lines[0]!.id,
            variantId,
            receivedQuantity: '6',
            bonusQuantity: '2',
            unitPrice: '10',
            discount: '1',
            lotNumber: 'LOT-A',
            expiryDate: '2027-01-01',
          },
        ],
      }),
    );
    const keys = idem(),
      path = '/goods-receipts/' + draft.id + '/post';
    expect(draft.documentNumber).toBe(grnNumber);
    expect(await preview('GOODS_RECEIPT')).not.toBe(grnNumber);
    const receipt = success(
      await session.post<GoodsReceipt>(path, { version: draft.version }, keys),
    );
    expect(receipt.documentNumber).toBe(grnNumber);
    expect(
      success(await session.post<GoodsReceipt>(path, { version: draft.version }, keys)),
    ).toEqual(receipt);
    expect(success(await session.get<PurchaseOrder>('/purchase-orders/' + order.id)).status).toBe(
      'PARTIALLY_RECEIVED',
    );
    const source = receipt.lines[0]!.id;
    const input = {
      vendorId,
      businessDate,
      supplierInvoiceNumber: 'INV 001',
      lines: [{ goodsReceiptLineId: source, quantity: '4', unitPrice: '12', discount: '1' }],
    };
    const invoice = success(await session.post<PurchaseInvoice>('/purchase-invoices', input));
    expect(
      (await session.post('/purchase-invoices', { ...input, supplierInvoiceNumber: 'inv001' }))
        .status,
    ).toBe(409);
    const competing = success(
      await session.post<PurchaseInvoice>('/purchase-invoices', {
        ...input,
        supplierInvoiceNumber: 'INV 002',
      }),
    );
    const results = await Promise.all(
      [invoice, competing].map((d) =>
        session.post<PurchaseInvoice>(
          '/purchase-invoices/' + d.id + '/post',
          { version: d.version },
          idem(),
        ),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const posted = results.find((r) => r.status === 200)!.body;
    expect(new ExactDecimal(posted.grossTotal!).toFixed(2)).toBe('44.00');
    const ret = success(
      await session.post<PurchaseReturn>('/purchase-returns', {
        goodsReceiptId: receipt.id,
        businessDate,
        reason: 'Damaged delivery',
        lines: [{ goodsReceiptLineId: source, quantity: '3' }],
      }),
    );
    const credit = success(
      await session.post<PurchaseReturn>(
        '/purchase-returns/' + ret.id + '/post',
        { version: ret.version },
        idem(),
      ),
    );
    expect(new ExactDecimal(credit.lines[0]!.unitPrice).toFixed(2)).toBe('10.00');
    expect(new ExactDecimal(credit.lines[0]!.discount).toFixed(2)).toBe('1.00');
    expect(new ExactDecimal(credit.creditTotal!).toFixed(2)).toBe('11.00');
    const item = success(await session.get<InventoryItemList>('/inventory/items')).items.find(
      (l) => l.variantId === variantId,
    )!;
    expect(new ExactDecimal(item.quantity).toFixed()).toBe('5');
    expect(new ExactDecimal(item.value!).toFixed(2)).toBe('33.75');
    expect(item.lots[0]?.lotNumber).toBe('LOT-A');
    const ap = success(await session.get<OpenItemList>('/open-items?kind=AP')).items;
    expect(ap.reduce((sum, i) => sum.plus(i.originalAmount), new ExactDecimal(0)).toFixed(2)).toBe(
      '33.00',
    );
    const tb = success(
      await session.get<TrialBalance>(
        '/reports/trial-balance?fromDate=2026-08-01&toDate=2026-08-31',
      ),
    );
    expect(tb.isBalanced).toBe(true);
    expect(tb.rows.find((r) => r.accountCode === '1200')?.closingDebit).toBe('33.75');
    expect(tb.rows.find((r) => r.accountCode === '2000')?.closingCredit).toBe('33.00');
    const grni = tb.rows.find((r) => r.accountCode === '2050')!;
    expect(grni.closingDebit).toBe('0.00');
    expect(grni.closingCredit).toBe('0.00');
  });
});
