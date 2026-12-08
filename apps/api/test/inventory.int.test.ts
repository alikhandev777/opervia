/**
 * Phase 3 inventory documents on the real HTTP stack + PostgreSQL: opening stock, concurrent
 * issues racing for the same stock, transfers, count posting with staleness detection, write-off
 * and stock-to-GL reconciliation (spec §9.1, §12.2, §18).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CloseChecklist,
  FiscalYearList,
  InventoryItemList,
  Product,
  StockAdjustment,
  StockCount,
  StockTransfer,
  TrialBalance,
  UnitList,
  Warehouse,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import {
  idem,
  ownerSession,
  provisionTenant,
  type ApiResponse,
  type ApiSession,
} from './helpers/session.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function ok<T>(res: ApiResponse<T>): T {
  expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(200);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

describe('Inventory documents', () => {
  let t: TestApp;
  let s: ApiSession;
  let wh1: string;
  let wh2: string;
  let variantId: string;
  const businessDate = '2026-08-03';

  const adjust = async (kind: string, warehouseId: string, quantity: string, unitCost?: string) =>
    ok(
      await s.post<StockAdjustment>('/stock-adjustments', {
        kind,
        warehouseId,
        businessDate,
        reason: `${kind} test`,
        lines: [{ variantId, quantity, ...(unitCost ? { unitCost } : {}) }],
      }),
    );
  const post = (doc: StockAdjustment) =>
    s.post<StockAdjustment>(`/stock-adjustments/${doc.id}/post`, { version: doc.version }, idem());
  const stock = async (warehouseId: string) => {
    const items = ok(
      await s.get<InventoryItemList>(`/inventory/items?warehouseId=${warehouseId}`),
    ).items;
    const item = items.find((i) => i.variantId === variantId);
    return {
      quantity: new ExactDecimal(item?.quantity ?? '0').toFixed(),
      value: new ExactDecimal(item?.value ?? '0').toFixed(2),
    };
  };

  beforeAll(async () => {
    t = await startTestApp();
    const tenant = await provisionTenant(t.app, 'INVDOCS');
    s = await ownerSession(t.app, tenant);
    wh1 = tenant.warehouseId;
    wh2 = ok(
      await s.post<Warehouse>('/warehouses', {
        branchId: tenant.branchId,
        code: 'SECOND',
        name: 'Second warehouse',
      }),
    ).id;
    const unit = ok(await s.get<UnitList>('/units')).items[0]!;
    variantId = ok(
      await s.post<Product>('/products', {
        name: 'Plain stock item',
        productType: 'STOCK',
        baseUnitId: unit.id,
      }),
    ).variants[0]!.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('posts opening stock, serialises competing issues, transfers, counts and writes off with GL reconciliation', async () => {
    // Opening stock 10 @ 5.00.
    const opening = await adjust('OPENING', wh1, '10', '5');
    const postedOpening = ok(await post(opening));
    expect(postedOpening.status).toBe('POSTED');
    expect(postedOpening.journalEntryId).not.toBeNull();
    expect(await stock(wh1)).toEqual({ quantity: '10', value: '50.00' });

    // A later opening must not appear on the previous month's close checklist.
    const years = ok(await s.get<FiscalYearList>('/fiscal-years')).items;
    const july = years.flatMap((year) => year.periods).find((p) => p.endDate === '2026-07-31')!;
    const historical = ok(await s.get<CloseChecklist>(`/reports/close-checklist?periodId=${july.id}`));
    expect(historical.checks.find((check) => check.code === 'STOCK_TO_GL')).toMatchObject({
      status: 'PASS',
      detail: 'GL 0.00 vs stock valuation 0.00.',
    });

    // Two losses of 6 race for 10 units: exactly one posts, never negative stock.
    const [a, b] = [await adjust('ADJUSTMENT', wh1, '-6'), await adjust('ADJUSTMENT', wh1, '-6')];
    const results = await Promise.all([post(a), post(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(results.find((r) => r.status === 422)!.body).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    expect(await stock(wh1)).toEqual({ quantity: '4', value: '20.00' });

    // Transfer 3 to the second warehouse at the carried weighted-average value.
    const draft = ok(
      await s.post<StockTransfer>('/stock-transfers', {
        fromWarehouseId: wh1,
        toWarehouseId: wh2,
        businessDate,
        lines: [{ variantId, quantity: '3' }],
      }),
    );
    const dispatched = ok(
      await s.post<StockTransfer>(
        `/stock-transfers/${draft.id}/dispatch`,
        { version: draft.version },
        idem(),
      ),
    );
    expect(dispatched.status).toBe('DISPATCHED');
    expect(await stock(wh1)).toEqual({ quantity: '1', value: '5.00' });
    const received = ok(
      await s.post<StockTransfer>(
        `/stock-transfers/${draft.id}/receive`,
        { version: dispatched.version, receivedDate: businessDate },
        idem(),
      ),
    );
    expect(received.status).toBe('RECEIVED');
    expect(await stock(wh2)).toEqual({ quantity: '3', value: '15.00' });

    // Count warehouse 1: counted 0 of 1 expected -> loss of 5.00.
    let count = ok(await s.post<StockCount>('/stock-counts', { warehouseId: wh1, businessDate }));
    count = ok(
      await s.put<StockCount>(`/stock-counts/${count.id}/counts`, {
        version: count.version,
        counts: count.lines.map((l) => ({ lineId: l.id, countedQuantity: '0' })),
      }),
    );
    count = ok(
      await s.post<StockCount>(`/stock-counts/${count.id}/submit`, { version: count.version }),
    );
    count = ok(
      await s.post<StockCount>(
        `/stock-counts/${count.id}/post`,
        { version: count.version },
        idem(),
      ),
    );
    expect(count.status).toBe('POSTED');
    expect(await stock(wh1)).toEqual({ quantity: '0', value: '0.00' });

    // A count whose items moved after the snapshot is refused.
    let stale = ok(await s.post<StockCount>('/stock-counts', { warehouseId: wh2, businessDate }));
    stale = ok(
      await s.put<StockCount>(`/stock-counts/${stale.id}/counts`, {
        version: stale.version,
        counts: stale.lines.map((l) => ({ lineId: l.id, countedQuantity: '3' })),
      }),
    );
    stale = ok(
      await s.post<StockCount>(`/stock-counts/${stale.id}/submit`, { version: stale.version }),
    );
    ok(await post(await adjust('WRITE_OFF', wh2, '-1')));
    const refused = await s.post(
      `/stock-counts/${stale.id}/post`,
      { version: stale.version },
      idem(),
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'COUNT_STALE' });
    expect(await stock(wh2)).toEqual({ quantity: '2', value: '10.00' });

    // Inventory GL = stock value; losses (30 + 5 + 5) on the adjustment account; opening on equity.
    const tb = ok(
      await s.get<TrialBalance>('/reports/trial-balance?fromDate=2026-08-01&toDate=2026-08-31'),
    );
    expect(tb.isBalanced).toBe(true);
    expect(tb.rows.find((r) => r.accountCode === '1200')?.closingDebit).toBe('10.00');
    expect(tb.rows.find((r) => r.accountCode === '5100')?.closingDebit).toBe('40.00');
    expect(tb.rows.find((r) => r.accountCode === '3900')?.closingCredit).toBe('50.00');
  });
});
