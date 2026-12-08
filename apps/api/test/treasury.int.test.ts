import { randomUUID } from 'node:crypto';
import type {
  AccountList,
  AccountStatement,
  AgingReport,
  BalanceSheet,
  BankReconciliation,
  BankReconciliationPreview,
  BankStatementLine,
  CashFlow,
  CloseChecklist,
  Customer,
  FinancialAccountList,
  FiscalYear,
  FiscalYearList,
  FundTransfer,
  ImportBankStatementResult,
  OpenItem,
  OpenItemList,
  PartyStatement,
  Payment,
  PosQuote,
  PosShift,
  Product,
  ProfitAndLoss,
  SalesInvoice,
  StockAdjustment,
  TaxSummary,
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

describe('Phase 5 treasury, allocations, reconciliation, statements and year close', () => {
  let t: TestApp;
  let s: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'TREAS');
    s = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'TREASOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('reconstructs closed AR and AP items before later payments and excludes later documents', async () => {
    const isolated = await ownerSession(t.app, await provisionTenant(t.app, 'HISTARAP'));
    const accounts = ok(await isolated.get<FinancialAccountList>('/financial-accounts')).items;
    const bank = accounts.find((a) => a.code === 'BANK')!;
    const customer = ok(await isolated.post<Customer>('/customers', { name: 'Historical AR' }));
    const vendor = ok(await isolated.post<Vendor>('/vendors', { name: 'Historical AP' }));
    const initial = '2026-01-01';
    const later = '2026-01-02';
    const opening = async (kind: 'AR' | 'AP', partyId: string, amount: string, businessDate: string, reference: string) =>
      ok(await isolated.post<OpenItem>('/party-opening-balances', { kind, partyId, amount, businessDate, reference }, idem()));
    const ar = await opening('AR', customer.id, '100', initial, 'AR-1');
    const ap = await opening('AP', vendor.id, '70', initial, 'AP-1');
    await opening('AR', customer.id, '30', later, 'AR-2');
    const pay = async (direction: string, partyId: string, item: OpenItem, amount: string) =>
      ok(await isolated.post<Payment>('/payments', { direction, partyId, financialAccountId: bank.id, businessDate: later, amount, allocations: [{ openItemId: item.id, amount }] }, idem()));
    await pay('CUSTOMER_RECEIPT', customer.id, ar, '100');
    await pay('VENDOR_PAYMENT', vendor.id, ap, '70');
    for (const [kind, asOf, expected] of [
      ['AR', initial, '100.00'], ['AP', initial, '70.00'],
      ['AR', later, '30.00'], ['AP', later, '0.00'],
    ] as const) {
      const aging = ok(await isolated.get<AgingReport>(`/reports/aging?kind=${kind}&asOf=${asOf}`));
      expect(m(aging.totals.total)).toBe(expected);
    }
    const statement = ok(await isolated.get<PartyStatement>(`/reports/party-statement?partyId=${customer.id}&kind=AR&fromDate=${initial}&toDate=${initial}`));
    expect(m(statement.closingBalance)).toBe('100.00');
    expect(m(statement.subledgerOutstanding)).toBe('100.00');
    expect(statement.openItems.map((item) => item.id)).toEqual([ar.id]);
  });

  it('pays, receives, settles, reconciles and reports from the posted GL', async () => {
    const accounts = ok(await s.get<FinancialAccountList>('/financial-accounts')).items;
    const fa = (code: string) => accounts.find((a) => a.code === code)!;
    expect(accounts.map((a) => a.code).sort()).toEqual(['BANK', 'CARD', 'CASH', 'WALLET-CLR']);
    const bank = fa('BANK');
    const card = fa('CARD');
    const cash = fa('CASH');

    const shift = ok(
      await s.post<PosShift>('/pos/shifts', { registerId: tenant.registerId, openingFloat: '0' }),
    );
    const date = shift.businessDate;
    const year = date.slice(0, 4);
    const unit = ok(await s.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(
      await s.post<Product>('/products', {
        name: 'Treasury stock',
        productType: 'STOCK',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: `${year}-01-01` },
      }),
    ).variants[0]!.id;
    const opening = ok(
      await s.post<StockAdjustment>('/stock-adjustments', {
        kind: 'OPENING',
        warehouseId: tenant.warehouseId,
        businessDate: date,
        reason: 'Treasury test',
        lines: [{ variantId, quantity: '10', unitCost: '40' }],
      }),
    );
    ok(await s.post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, idem()));
    const customerId = ok(
      await s.post<Customer>('/customers', { name: 'Ledger customer', creditLimit: '1000' }),
    ).id;
    const vendorId = ok(await s.post<Vendor>('/vendors', { name: 'Ledger vendor' })).id;

    // Credit sale: 200 gross, 50 card, 150 on account.
    const input = { shiftId: shift.id, customerId, lines: [{ variantId, quantity: '2' }] };
    const quote = ok(await s.post<PosQuote>('/pos/quotes', input));
    const saleKey = randomUUID();
    const sale = ok(
      await s.post<SalesInvoice>(
        '/pos/checkouts',
        {
          ...input,
          quoteVersion: quote.quoteVersion,
          clientCommandId: saleKey,
          tenders: [{ method: 'CARD', amount: '50', reference: 'TR-CARD-1' }],
        },
        { 'Idempotency-Key': saleKey },
      ),
    );
    expect(m(sale.creditAmount)).toBe('150.00');
    const arItems = ok(
      await s.get<OpenItemList>(`/open-items?kind=AR&partyId=${customerId}&status=OPEN`),
    ).items;
    const invoiceItem = arItems.find((i) => i.sourceId === sale.id)!;

    const pay = (body: Record<string, unknown>, key = `test-${randomUUID()}`) =>
      s.post<Payment>('/payments', body, { 'idempotency-key': key });
    // Receipt 100 allocated, then 80 with 50 allocated -> 30 customer credit.
    const r1 = ok(
      await pay({
        direction: 'CUSTOMER_RECEIPT',
        partyId: customerId,
        financialAccountId: bank.id,
        businessDate: date,
        amount: '100',
        reference: 'BANK-IN-1',
        allocations: [{ openItemId: invoiceItem.id, amount: '100' }],
      }),
    );
    expect(m(r1.unallocatedAmount)).toBe('0.00');
    expect(
      (
        await pay({
          direction: 'CUSTOMER_RECEIPT',
          partyId: customerId,
          financialAccountId: bank.id,
          businessDate: date,
          amount: '80',
          allocations: [{ openItemId: invoiceItem.id, amount: '60' }],
        })
      ).status,
    ).toBe(422);
    const r2 = ok(
      await pay({
        direction: 'CUSTOMER_RECEIPT',
        partyId: customerId,
        financialAccountId: bank.id,
        businessDate: date,
        amount: '80',
        allocations: [{ openItemId: invoiceItem.id, amount: '50' }],
      }),
    );
    expect(m(r2.unallocatedAmount)).toBe('30.00');
    const credit = ok(
      await s.get<OpenItemList>(`/open-items?kind=AR&partyId=${customerId}&status=OPEN`),
    ).items.find((i) => i.sourceId === r2.id)!;
    expect(m(credit.outstandingAmount)).toBe('-30.00');
    // Refund 10 of the credit; refunds must be fully allocated to credit items.
    expect(
      (
        await pay({
          direction: 'CUSTOMER_REFUND',
          partyId: customerId,
          financialAccountId: bank.id,
          businessDate: date,
          amount: '10',
        })
      ).status,
    ).toBe(422);
    const refundKey = `test-${randomUUID()}`;
    const refundBody = {
      direction: 'CUSTOMER_REFUND',
      partyId: customerId,
      financialAccountId: bank.id,
      businessDate: date,
      amount: '10',
      allocations: [{ openItemId: credit.id, amount: '10' }],
    };
    const [x, y] = await Promise.all([pay(refundBody, refundKey), pay(refundBody, refundKey)]);
    expect(ok(x).id).toBe(ok(y).id);
    expect((await other.post('/payments', refundBody, idem())).status).toBe(404);

    // Opening balances: AR 25 for the customer; AP 500 for the vendor (once per reference).
    const arOpening = ok(
      await s.post<OpenItem>(
        '/party-opening-balances',
        { kind: 'AR', partyId: customerId, amount: '25', businessDate: date, reference: 'OB-AR' },
        idem(),
      ),
    );
    const apBody = {
      kind: 'AP',
      partyId: vendorId,
      amount: '500',
      businessDate: date,
      reference: 'OB-AP',
    };
    const apOpening = ok(await s.post<OpenItem>('/party-opening-balances', apBody, idem()));
    expect((await s.post('/party-opening-balances', apBody, idem())).status).toBe(409);
    // Apply the remaining 20 customer credit to the opening balance (no GL).
    ok(
      await s.post(
        '/credit-allocations',
        { debitItemId: arOpening.id, creditItemId: credit.id, amount: '20', businessDate: date },
        idem(),
      ),
    );

    // Vendor payment 200 (golden step 3 shape) and cash overdraft protection.
    ok(
      await pay({
        direction: 'VENDOR_PAYMENT',
        partyId: vendorId,
        financialAccountId: bank.id,
        businessDate: date,
        amount: '200',
        allocations: [{ openItemId: apOpening.id, amount: '200' }],
      }),
    );
    expect(
      (
        await pay({
          direction: 'VENDOR_PAYMENT',
          partyId: vendorId,
          financialAccountId: cash.id,
          businessDate: date,
          amount: '1',
        })
      ).status,
    ).toBe(422);

    // Card settlement (golden step 7 shape): gross 50, fee 1, bank 49.
    const settlement = ok(
      await s.post<FundTransfer>(
        '/fund-transfers',
        {
          kind: 'SETTLEMENT',
          fromAccountId: card.id,
          toAccountId: bank.id,
          businessDate: date,
          amount: '50',
          fee: '1',
          reference: 'BATCH-1',
        },
        idem(),
      ),
    );
    expect(m(settlement.netAmount)).toBe('49.00');
    expect(
      (
        await s.post(
          '/fund-transfers',
          {
            kind: 'SETTLEMENT',
            fromAccountId: cash.id,
            toAccountId: bank.id,
            businessDate: date,
            amount: '5',
          },
          idem(),
        )
      ).status,
    ).toBe(422);
    const after = ok(await s.get<FinancialAccountList>('/financial-accounts')).items;
    expect(m(after.find((a) => a.code === 'CARD')!.balance)).toBe('0.00');
    expect(m(after.find((a) => a.code === 'BANK')!.balance)).toBe('19.00');

    // Bank reconciliation: statement has every bank movement plus a 5 bank fee.
    const imported = ok(
      await s.post<ImportBankStatementResult>(`/financial-accounts/${bank.id}/statement-lines`, {
        lines: [
          { statementDate: date, amount: '100', reference: 'BANK-IN-1' },
          { statementDate: date, amount: '80' },
          { statementDate: date, amount: '-10' },
          { statementDate: date, amount: '-200' },
          { statementDate: date, amount: '49', reference: 'BATCH-1' },
          { statementDate: date, amount: '-5', description: 'Monthly fee' },
        ],
      }),
    );
    expect(imported).toEqual({ imported: 6, duplicates: 0 });
    const statement = ok(
      await s.get<AccountStatement>(
        `/financial-accounts/${bank.id}/statement?fromDate=${year}-01-01&toDate=${date}`,
      ),
    );
    expect(m(statement.closingBalance)).toBe('19.00');
    const lines = ok(
      await s.get<{ items: BankStatementLine[] }>(
        `/financial-accounts/${bank.id}/statement-lines?status=UNMATCHED`,
      ),
    ).items;
    const used = new Set<string>();
    for (const line of lines.filter((l) => m(l.amount) !== '-5.00')) {
      const gl = statement.lines.find(
        (g) =>
          !used.has(g.journalLineId) && new ExactDecimal(g.debit).minus(g.credit).eq(line.amount),
      )!;
      used.add(gl.journalLineId);
      ok(
        await s.post(`/bank-statement-lines/${line.id}/match`, { journalLineId: gl.journalLineId }),
      );
    }
    const preview1 = ok(
      await s.get<BankReconciliationPreview>(
        `/financial-accounts/${bank.id}/reconciliation-preview?statementDate=${date}&statementBalance=14`,
      ),
    );
    expect(preview1.canClose).toBe(false);
    expect(preview1.unmatchedStatementLines).toBe(1);
    const charges = ok(await s.get<AccountList>('/accounts?pageSize=200')).items.find(
      (a) => a.code === '6200',
    )!;
    const fee = lines.find((l) => m(l.amount) === '-5.00')!;
    ok(
      await s.post(
        `/bank-statement-lines/${fee.id}/adjust`,
        { accountId: charges.id, description: 'Bank monthly fee' },
        idem(),
      ),
    );
    const preview2 = ok(
      await s.get<BankReconciliationPreview>(
        `/financial-accounts/${bank.id}/reconciliation-preview?statementDate=${date}&statementBalance=14`,
      ),
    );
    expect(preview2).toMatchObject({ canClose: true, unmatchedStatementLines: 0 });
    expect(m(preview2.difference)).toBe('0.00');
    const rec = ok(
      await s.post<BankReconciliation>('/bank-reconciliations', {
        financialAccountId: bank.id,
        statementDate: date,
        statementBalance: '14',
      }),
    );
    expect(rec.clearedLines).toBe(6);
    expect((await s.post(`/bank-statement-lines/${fee.id}/unmatch`, {})).status).toBe(409);
    const again = ok(
      await s.post<ImportBankStatementResult>(`/financial-accounts/${bank.id}/statement-lines`, {
        lines: [{ statementDate: date, amount: '100', reference: 'BANK-IN-1' }],
      }),
    );
    expect(again).toEqual({ imported: 0, duplicates: 1 });

    // Statements, aging and financial statements from the posted GL.
    const st = ok(
      await s.get<PartyStatement>(
        `/reports/party-statement?partyId=${customerId}&kind=AR&fromDate=${year}-01-01&toDate=${date}`,
      ),
    );
    expect(m(st.closingBalance)).toBe('5.00');
    expect(m(st.subledgerOutstanding)).toBe('5.00');
    const arAging = ok(await s.get<AgingReport>(`/reports/aging?kind=AR&asOf=${date}`));
    expect(m(arAging.totals.total)).toBe('5.00');
    const apAging = ok(await s.get<AgingReport>(`/reports/aging?kind=AP&asOf=${date}`));
    expect(m(apAging.totals.total)).toBe('300.00');
    const pl = ok(
      await s.get<ProfitAndLoss>(`/reports/profit-and-loss?fromDate=${year}-01-01&toDate=${date}`),
    );
    expect(m(pl.revenue.total)).toBe(m(sale.totals.net));
    expect(m(pl.costOfSales.total)).toBe('80.00');
    expect(m(pl.expenses.total)).toBe('6.00');
    const bs = ok(await s.get<BalanceSheet>(`/reports/balance-sheet?asOf=${date}`));
    expect(bs.isBalanced).toBe(true);
    expect(m(bs.currentEarnings)).toBe(m(pl.netProfit));
    const cf = ok(
      await s.get<CashFlow>(`/reports/cash-flow?fromDate=${year}-01-01&toDate=${date}`),
    );
    expect(cf.reconciles).toBe(true);
    expect(m(cf.closingCash)).toBe('14.00');
    ok(await s.get<TaxSummary>(`/reports/tax-summary?fromDate=${year}-01-01&toDate=${date}`));
    const tb = ok(
      await s.get<TrialBalance>(`/reports/trial-balance?fromDate=${year}-01-01&toDate=${date}`),
    );
    expect(tb.isBalanced).toBe(true);

    // Close checklist flags the open shift; year close requires every period closed.
    const years = ok(await s.get<FiscalYearList>('/fiscal-years')).items;
    const fy = years.find((f) => f.startDate <= date && f.endDate >= date)!;
    const current = fy.periods.find((p) => p.startDate <= date && p.endDate >= date)!;
    const checklist = ok(
      await s.get<CloseChecklist>(`/reports/close-checklist?periodId=${current.id}`),
    );
    expect(checklist.readyToClose).toBe(false);
    expect(checklist.checks.find((c) => c.code === 'POS_SHIFTS')!.status).toBe('FAIL');
    expect(checklist.checks.find((c) => c.code === 'AR_SUBLEDGER')!.status).toBe('PASS');
    expect(checklist.checks.find((c) => c.code === 'STOCK_TO_GL')!.status).toBe('PASS');
    expect((await s.post(`/fiscal-years/${fy.id}/close`, { reason: 'Year end' })).status).toBe(409);
    const shiftNow = ok(await s.get<PosShift>(`/pos/shifts/${shift.id}`));
    ok(
      await s.post(
        `/pos/shifts/${shift.id}/close`,
        { version: shiftNow.version, countedCash: '0' },
        idem(),
      ),
    );
    for (const p of fy.periods) {
      const target = p.startDate === fy.startDate || p.endDate === fy.endDate ? 'SOFT_CLOSED' : 'CLOSED';
      ok(
        await s.post(`/fiscal-periods/${p.id}/close`, {
          targetStatus: target,
          reason: 'Year-end close test',
          version: p.version,
        }),
      );
    }
    const closeYear = () => s.post<FiscalYear>(`/fiscal-years/${fy.id}/close`, { reason: 'Year end' });
    const premature = await closeYear();
    expect(premature.status).toBe(409);
    expect(premature.body).toMatchObject({ code: 'PERIODS_OPEN' });
    const first = ok(await s.get<FiscalYearList>('/fiscal-years')).items.find((year) => year.id === fy.id)!
      .periods.find((p) => p.startDate === fy.startDate)!;
    ok(await s.post(`/fiscal-periods/${first.id}/close`, {
      targetStatus: 'CLOSED', reason: 'Finalize first period', version: first.version,
    }));
    const attempts = await Promise.all([closeYear(), closeYear()]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
    const closed = ok(attempts.find((r) => r.status === 200)!);
    expect(closed.status).toBe('CLOSED');
    expect(closed.periods.every((p) => p.status === 'CLOSED')).toBe(true);
    const closedPeriod = closed.periods[0]!;
    expect((await s.post(`/fiscal-periods/${closedPeriod.id}/reopen`, {
      reason: 'Attempt to reopen closed year', version: closedPeriod.version,
    })).status).toBe(409);
    const plAfter = ok(
      await s.get<ProfitAndLoss>(
        `/reports/profit-and-loss?fromDate=${fy.startDate}&toDate=${fy.endDate}`,
      ),
    );
    expect(m(plAfter.netProfit)).toBe(m(pl.netProfit));
    const bsAfter = ok(await s.get<BalanceSheet>(`/reports/balance-sheet?asOf=${fy.endDate}`));
    expect(bsAfter.isBalanced).toBe(true);
    expect(m(bsAfter.currentEarnings)).toBe('0.00');
    const re = bsAfter.equity.accounts.find((a) => a.code === '3100')!;
    expect(m(re.amount)).toBe(m(pl.netProfit));
    expect((await s.post(`/fiscal-years/${fy.id}/close`, { reason: 'Again' })).status).toBe(409);
  });
});
