import { randomUUID } from 'node:crypto';
import type {
  CommissionBalanceList,
  CommissionEventList,
  Employee,
  EmployeeAdvance,
  FinancialAccountList,
  PayrollPayment,
  PayrollRun,
  Payslip,
  PosQuote,
  PosShift,
  Product,
  SalaryComponent,
  SalesInvoice,
  SalesReturn,
  SalespersonList,
  StockAdjustment,
  TrialBalance,
  UnitList,
  BankSheet,
  LeaveRequest,
  LeaveTypeList,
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

describe('Phase 6 commission, payroll, payouts and advances', () => {
  let t: TestApp;
  let s: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;
  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'PAYROLL');
    s = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'PAYROLLOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('earns and reverses commission, settles it in payroll once, pays in parts and blocks duplicates', async () => {
    const shift = ok(
      await s.post<PosShift>('/pos/shifts', { registerId: tenant.registerId, openingFloat: '0' }),
    );
    const date = shift.businessDate;
    const year = date.slice(0, 4);
    const periodStart = `${date.slice(0, 7)}-01`;
    const end = new Date(Date.UTC(Number(year), Number(date.slice(5, 7)), 0));
    const periodEnd = end.toISOString().slice(0, 10);
    const ownerId = ok(await s.get<SalespersonList>('/sales-salespeople')).items[0]!.id;

    // Employee linked to the cashier login, with basic 1000 and a fixed 50 deduction.
    const employee = ok(
      await s.post<Employee>('/employees', {
        code: 'E001',
        fullName: 'Golden Seller',
        hireDate: `${year}-01-01`,
        userId: ownerId,
        bankName: 'Test Bank',
        bankAccountTitle: 'Golden Seller',
        bankAccountNumber: '1234567890',
      }),
    );
    expect(
      (
        await s.post('/employees', {
          code: 'E002',
          fullName: 'Dup',
          hireDate: date,
          userId: ownerId,
        })
      ).status,
    ).toBe(409);
    expect((await other.get(`/employees/${employee.id}`)).status).toBe(404);
    const deduction = ok(
      await s.post<SalaryComponent>('/salary-components', {
        code: 'DED',
        name: 'Employee deduction',
        kind: 'DEDUCTION',
        calculation: 'FIXED',
      }),
    );
    ok(
      await s.post(`/employees/${employee.id}/compensation`, {
        effectiveFrom: `${year}-01-01`,
        basicSalary: '1000',
        components: [{ componentId: deduction.id, value: '50' }],
      }),
    );
    ok(
      await s.post('/commission-rules', {
        name: 'Default 5% of net revenue',
        basis: 'NET_REVENUE',
        rate: '5',
        effectiveFrom: `${year}-01-01`,
      }),
    );
    expect(
      (
        await s.post('/commission-rules', {
          name: 'Duplicate scope',
          basis: 'NET_REVENUE',
          rate: '6',
          effectiveFrom: `${year}-01-01`,
        })
      ).status,
    ).toBe(409);

    // Golden sale: 2 units at net 150 each, cost 100 each -> commission 15.
    const unit = ok(await s.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const variantId = ok(
      await s.post<Product>('/products', {
        name: 'Commission stock',
        productType: 'STOCK',
        baseUnitId: unit.id,
        defaultVariant: { retailPrice: '150', priceEffectiveFrom: `${year}-01-01` },
      }),
    ).variants[0]!.id;
    const opening = ok(
      await s.post<StockAdjustment>('/stock-adjustments', {
        kind: 'OPENING',
        warehouseId: tenant.warehouseId,
        businessDate: date,
        reason: 'Payroll test',
        lines: [{ variantId, quantity: '10', unitCost: '100' }],
      }),
    );
    ok(await s.post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, idem()));
    const input = { shiftId: shift.id, lines: [{ variantId, quantity: '2' }] };
    const quote = ok(await s.post<PosQuote>('/pos/quotes', input));
    const saleKey = randomUUID();
    const sale = ok(
      await s.post<SalesInvoice>(
        '/pos/checkouts',
        {
          ...input,
          quoteVersion: quote.quoteVersion,
          clientCommandId: saleKey,
          tenders: [{ method: 'CASH', amount: quote.totals.gross }],
        },
        { 'Idempotency-Key': saleKey },
      ),
    );
    expect(m(sale.totals.net)).toBe('300.00');
    const events = ok(
      await s.get<CommissionEventList>(`/commission-events?employeeId=${employee.id}`),
    );
    expect(events.items.map((e) => [e.kind, m(e.amount)])).toEqual([['EARNED', '15.00']]);

    const returnUnit = async (reason: string) => {
      const k = randomUUID();
      return ok(
        await s.post<SalesReturn>(
          '/sales-returns',
          {
            clientCommandId: k,
            invoiceId: sale.id,
            shiftId: shift.id,
            reason,
            lines: [{ invoiceLineId: sale.lines[0]!.id, quantity: '1', restock: true }],
            refunds: [
              { method: 'CASH', amount: m(new ExactDecimal(sale.totals.gross).div(2).toFixed()) },
            ],
          },
          { 'Idempotency-Key': k },
        ),
      );
    };
    await returnUnit('Golden return of one unit');
    const balance1 = ok(
      await s.get<CommissionBalanceList>(
        `/commission-balances?fromDate=${year}-01-01&toDate=${date}`,
      ),
    );
    expect(m(balance1.items[0]!.outstanding)).toBe('7.50');
    expect(m(balance1.items[0]!.reversed)).toBe('-7.50');

    // Advance 100, recovered by a 100 installment in payroll.
    const accounts = ok(await s.get<FinancialAccountList>('/financial-accounts')).items;
    const bank = accounts.find((a) => a.code === 'BANK')!;
    const advance = ok(
      await s.post<EmployeeAdvance>(
        '/employee-advances',
        {
          employeeId: employee.id,
          financialAccountId: bank.id,
          businessDate: date,
          amount: '100',
          installmentAmount: '100',
          reason: 'Salary advance',
        },
        idem(),
      ),
    );
    expect(m(advance.outstanding)).toBe('100.00');

    // Leave: an approved paid leave does not prorate pay.
    const annual = ok(await s.get<LeaveTypeList>('/leave-types')).items.find(
      (l) => l.code === 'ANNUAL',
    )!;
    const leave = ok(
      await s.post<LeaveRequest>('/leave-requests', {
        employeeId: employee.id,
        leaveTypeId: annual.id,
        startDate: periodStart,
        endDate: periodStart,
      }),
    );
    ok(await s.post(`/leave-requests/${leave.id}/decision`, { decision: 'APPROVED' }));

    // Regular run: 1000 + commission 7.50 - deduction 50 - advance 100 = 857.50.
    const draft = ok(
      await s.post<PayrollRun>('/payroll-runs', { kind: 'REGULAR', periodStart, periodEnd }),
    );
    const line = draft.employees[0]!;
    expect([
      m(line.gross),
      m(line.commission),
      m(line.deductions),
      m(line.advanceRecovery),
      m(line.net),
    ]).toEqual(['1000.00', '7.50', '50.00', '100.00', '857.50']);
    expect(
      (await s.post('/payroll-runs', { kind: 'REGULAR', periodStart, periodEnd })).status,
    ).toBe(409);
    const adjusted = ok(
      await s.post<PayrollRun>(`/payroll-runs/${draft.id}/adjustments`, {
        employeeId: employee.id,
        kind: 'EARNING',
        name: 'Sales bonus',
        amount: '20',
        reason: 'Monthly target met',
        version: draft.version,
      }),
    );
    expect(m(adjusted.totals.net)).toBe('877.50');
    expect(
      (await s.post(`/payroll-runs/${draft.id}/approve`, { version: draft.version })).status,
    ).toBe(409);
    const approved = ok(
      await s.post<PayrollRun>(`/payroll-runs/${draft.id}/approve`, { version: adjusted.version }),
    );
    expect(approved.status).toBe('APPROVED');
    expect(
      (await s.post(`/payroll-runs/${draft.id}/cancel`, { version: approved.version })).status,
    ).toBe(409);
    const settled = ok(
      await s.get<CommissionBalanceList>(
        `/commission-balances?fromDate=${year}-01-01&toDate=${periodEnd}`,
      ),
    );
    expect(m(settled.items[0]!.outstanding)).toBe('0.00');

    // Pay 500 now and the rest later; a third payment has nothing to pay.
    const pay = (body: Record<string, unknown>) =>
      s.post<PayrollPayment>(`/payroll-runs/${draft.id}/payments`, body, idem());
    ok(
      await pay({
        financialAccountId: bank.id,
        businessDate: date,
        allocations: [{ employeeId: employee.id, amount: '500' }],
      }),
    );
    expect(ok(await s.get<PayrollRun>(`/payroll-runs/${draft.id}`)).paymentStatus).toBe(
      'PARTIALLY_PAID',
    );
    const sheet = ok(await s.get<BankSheet>(`/payroll-runs/${draft.id}/bank-sheet`));
    expect(sheet.rows.map((r) => [r.accountNumber, m(r.amount)])).toEqual([
      ['1234567890', '377.50'],
    ]);
    expect(
      (
        await pay({
          financialAccountId: bank.id,
          businessDate: date,
          allocations: [{ employeeId: employee.id, amount: '400' }],
        })
      ).status,
    ).toBe(422);
    ok(await pay({ financialAccountId: bank.id, businessDate: date }));
    expect((await pay({ financialAccountId: bank.id, businessDate: date })).status).toBe(409);
    const slip = ok(await s.get<Payslip>(`/payroll-runs/${draft.id}/payslips/${employee.id}`));
    expect([m(slip.net), slip.paymentStatus]).toEqual(['877.50', 'PAID']);

    // A return after settlement creates a negative balance that is carried forward, never
    // deducted from salary silently.
    await returnUnit('Second unit returned after payroll');
    const after = ok(
      await s.get<CommissionBalanceList>(
        `/commission-balances?fromDate=${year}-01-01&toDate=${periodEnd}`,
      ),
    );
    expect(m(after.items[0]!.outstanding)).toBe('-7.50');
    expect(
      (await s.post('/payroll-runs', { kind: 'SUPPLEMENTAL', periodStart, periodEnd })).status,
    ).toBe(422);

    // No double expense: commission expense nets to zero, salary expense = 1000 + bonus 20.
    const tb = ok(
      await s.get<TrialBalance>(
        `/reports/trial-balance?fromDate=${year}-01-01&toDate=${periodEnd}`,
      ),
    );
    expect(tb.isBalanced).toBe(true);
    const net = (code: string) => {
      const r = tb.rows.find((x) => x.accountCode === code)!;
      return m(new ExactDecimal(r.closingDebit).minus(r.closingCredit).toFixed());
    };
    expect(net('6100')).toBe('0.00');
    expect(net('2210')).toBe('7.50');
    expect(net('6000')).toBe('1020.00');
    expect(net('2200')).toBe('0.00');
    expect(net('2250')).toBe('-50.00');
    expect(net('1150')).toBe('0.00');
  });
});
