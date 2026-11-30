import { randomUUID } from 'node:crypto';
import type {
  Dashboard,
  ImportResult,
  PosQuote,
  PosShift,
  ReportCatalog,
  ReportTable,
  RoleList,
  SalesInvoice,
  StockAdjustment,
  UnitList,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiSession,
  idem,
  ownerSession,
  provisionTenant,
  type ApiResponse,
  type Tenant,
} from './helpers/session.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function ok<T>(r: ApiResponse<T>): T {
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
}
const sum = (rows: Record<string, string | null>[], key: string) =>
  rows.reduce((s, r) => s.plus(r[key] ?? '0'), new ExactDecimal(0));

describe('Phase 7 imports, reports, exports, dashboard and reconciliations', () => {
  let t: TestApp;
  let s: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'REPORTS');
    s = await ownerSession(t.app, tenant);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('imports master data and opening stock, reports with parity and as-of history, exports safely', async () => {
    const shift = ok(
      await s.post<PosShift>('/pos/shifts', { registerId: tenant.registerId, openingFloat: '0' }),
    );
    const today = shift.businessDate;
    const y = new Date(`${today}T00:00:00Z`);
    y.setUTCDate(y.getUTCDate() - 1);
    const yesterday = y.toISOString().slice(0, 10);
    const unit = ok(await s.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;

    // Product import: dry run, real run, idempotent re-run, invalid unit.
    const rows = [
      {
        sku: 'IMP-1',
        name: '=1+1 Cola',
        unitCode: unit.code,
        retailPrice: '100',
        priceEffectiveFrom: yesterday,
      },
      {
        sku: 'IMP-2',
        name: 'Imported Tea',
        unitCode: unit.code,
        retailPrice: '50',
        priceEffectiveFrom: yesterday,
      },
    ];
    const dry = ok(await s.post<ImportResult>('/imports/products', { dryRun: true, rows }));
    expect(dry.rows.map((r) => r.status)).toEqual(['VALID', 'VALID']);
    const bad = ok(
      await s.post<ImportResult>('/imports/products', {
        dryRun: true,
        rows: [{ sku: 'IMP-X', name: 'X', unitCode: 'NOPE', retailPrice: '1' }],
      }),
    );
    expect(bad.failed).toBe(1);
    const real = ok(await s.post<ImportResult>('/imports/products', { dryRun: false, rows }));
    expect(real.created).toBe(2);
    const again = ok(await s.post<ImportResult>('/imports/products', { dryRun: false, rows }));
    expect([again.created, again.skipped]).toEqual([0, 2]);

    const parties = [
      { role: 'CUSTOMER', name: 'Imported Customer', creditLimit: '500' },
      { role: 'VENDOR', name: 'Imported Vendor', phone: '0300-0000000' },
    ];
    expect(
      ok(await s.post<ImportResult>('/imports/parties', { dryRun: false, rows: parties })).created,
    ).toBe(2);
    expect(
      ok(await s.post<ImportResult>('/imports/parties', { dryRun: false, rows: parties })).skipped,
    ).toBe(2);

    // Opening stock import creates one draft adjustment dated yesterday; post it.
    const opening = ok(
      await s.post<ImportResult>('/imports/opening-stock', {
        dryRun: false,
        warehouseId: tenant.warehouseId,
        businessDate: yesterday,
        rows: [
          { sku: 'IMP-1', quantity: '10', unitCost: '40' },
          { sku: 'IMP-2', quantity: '5', unitCost: '20' },
        ],
      }),
    );
    expect(opening.documentId).toBeTruthy();
    const adj = ok(await s.get<StockAdjustment>(`/stock-adjustments/${opening.documentId}`));
    ok(await s.post(`/stock-adjustments/${adj.id}/post`, { version: adj.version }, idem()));

    // Sell 2 x IMP-1 today.
    const variant = (await s.get<{ variantId: string }>('/barcodes/lookup?code=IMP-1')).body
      .variantId;
    const input = { shiftId: shift.id, lines: [{ variantId: variant, quantity: '2' }] };
    const quote = ok(await s.post<PosQuote>('/pos/quotes', input));
    const key = randomUUID();
    ok(
      await s.post<SalesInvoice>(
        '/pos/checkouts',
        {
          ...input,
          quoteVersion: quote.quoteVersion,
          clientCommandId: key,
          tenders: [{ method: 'CASH', amount: quote.totals.gross }],
        },
        { 'Idempotency-Key': key },
      ),
    );

    const catalog = ok(await s.get<ReportCatalog>('/reports/catalog'));
    expect(catalog.items.length).toBeGreaterThanOrEqual(14);
    expect(catalog.items.every((r) => r.available)).toBe(true);

    // As-of history: yesterday 10 units / 400; today 8 units / 320 (movements, not current average).
    const val = (asOf: string) =>
      s.get<ReportTable>(`/reports/tables/stock-valuation?asOf=${asOf}&pageSize=200`);
    const before = ok(await val(yesterday)).rows.find((r) => r.sku === 'IMP-1')!;
    const after = ok(await val(today)).rows.find((r) => r.sku === 'IMP-1')!;
    expect([before.quantity, before.value]).toEqual(['10', '400.00']);
    expect([after.quantity, after.value]).toEqual(['8', '320.00']);

    // Detail/total parity across paging.
    const analysis = ok(
      await s.get<ReportTable>(
        `/reports/tables/sales-by-dimension?groupBy=product&fromDate=${yesterday}&toDate=${today}&pageSize=1`,
      ),
    );
    expect(analysis.rows).toHaveLength(1);
    const full = ok(
      await s.get<ReportTable>(
        `/reports/tables/sales-by-dimension?groupBy=product&fromDate=${yesterday}&toDate=${today}&pageSize=200`,
      ),
    );
    for (const k of ['net', 'netSales', 'cogs', 'profit'])
      expect(sum(full.rows, k).toFixed(2)).toBe(new ExactDecimal(full.totals[k]!).toFixed(2));
    expect(full.totals.cogs).toBe('80.00');
    expect(analysis.totals).toEqual(full.totals);
    const period = ok(
      await s.get<ReportTable>(
        `/reports/tables/sales-by-period?fromDate=${yesterday}&toDate=${today}`,
      ),
    );
    expect(sum(period.rows, 'net').toFixed(2)).toBe(period.totals.net);
    expect((await s.get(`/reports/tables/sales-by-dimension?groupBy=planet`)).status).toBe(422);

    // Reconciliations: every subledger agrees with its control account.
    const rec = ok(await s.get<ReportTable>(`/reports/tables/reconciliations?asOf=${today}`));
    expect(rec.rows.map((r) => r.status)).toEqual(rec.rows.map(() => 'MATCHED'));
    for (const id of [
      'tender-summary',
      'low-stock',
      'expiry',
      'dead-stock',
      'purchase-order-status',
      'grni-open',
      'purchases-by-vendor',
      'journal-register',
      'payroll-register',
      'employee-roster',
    ])
      ok(await s.get<ReportTable>(`/reports/tables/${id}`));

    // CSV export: header, totals row, formula-injection cells neutralised.
    const csv = await s.text(
      `/reports/tables/sales-by-dimension/csv?groupBy=product&fromDate=${yesterday}&toDate=${today}`,
    );
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toContain('text/csv');
    expect(csv.body).toContain('IMP-1 · =1+1 Cola');
    const valuationCsv = await s.text(`/reports/tables/stock-valuation/csv?asOf=${today}`);
    expect(valuationCsv.body.split('\r\n').at(-2)!.startsWith('Total')).toBe(true);
    expect(valuationCsv.body).toContain(`"'=1+1 Cola"`);
    expect(valuationCsv.body).not.toMatch(/(^|,)=1\+1/m);

    const dash = ok(await s.get<Dashboard>('/reports/dashboard'));
    expect(dash.salesTrend).toHaveLength(14);
    expect(dash.metrics.find((m) => m.key === 'invoicesToday')!.value).toBe('1');
    expect(dash.metrics.find((m) => m.key === 'openShifts')!.value).toBe('1');

    // Authorization: a cashier has no report access; an accountant has reports but neither
    // sales data nor cost columns.
    const roles = ok(await s.get<RoleList>('/roles')).items;
    const user = async (code: string) => {
      const email = `${code}-${randomUUID().slice(0, 6)}@reports.test`;
      ok(
        await s.post('/users', {
          email,
          displayName: code,
          initialPassword: 'reports-password-1',
          roleAssignments: [{ roleId: roles.find((r) => r.code === code)!.id, branchId: null }],
        }),
      );
      const session = new ApiSession(t.app);
      await session.login(email, 'reports-password-1');
      return session;
    };
    const cashier = await user('cashier');
    expect((await cashier.get('/reports/tables/sales-by-period')).status).toBe(403);
    expect((await cashier.get('/reports/dashboard')).status).toBe(403);
    const accountant = await user('accountant');
    expect((await accountant.get('/reports/tables/sales-by-period')).status).toBe(403);
    expect((await accountant.text('/reports/tables/journal-register/csv')).status).toBe(403);
    const masked = await accountant.get<ReportTable>('/reports/tables/reconciliations');
    expect(masked.status).toBe(200);
  });
});
