import { describe, expect, it } from 'vitest';
import { calculatePayroll, commissionReversal, lineCommission, overlapDays } from './payroll.ts';

const base = {
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  hireDate: '2025-01-01',
  terminationDate: null,
  basicSalary: '1000',
  components: [],
  unpaidLeaveDays: '0',
  commission: '0',
  advances: [],
  minorUnits: 2,
};

describe('payroll calculation', () => {
  it('golden: salary 1000 + accrued commission 100 - deduction 50', () => {
    const r = calculatePayroll({
      ...base,
      commission: '100',
      components: [
        { code: 'TAX', name: 'Deduction', kind: 'DEDUCTION', calculation: 'FIXED', value: '50' },
      ],
    });
    expect(r.totals).toMatchObject({
      gross: '1000.00',
      commission: '100.00',
      deductions: '50.00',
      net: '1050.00',
    });
  });

  it('prorates for a mid-period hire and unpaid leave', () => {
    const r = calculatePayroll({ ...base, hireDate: '2026-11-16', unpaidLeaveDays: '5' });
    expect(r.payableDays).toBe('10.00');
    expect(r.totals.gross).toBe('333.33');
  });

  it('applies percent-of-basic and employer contributions', () => {
    const r = calculatePayroll({
      ...base,
      components: [
        {
          code: 'HRA',
          name: 'House rent',
          kind: 'EARNING',
          calculation: 'PERCENT_OF_BASIC',
          value: '10',
        },
        {
          code: 'PF',
          name: 'Provident fund',
          kind: 'EMPLOYER_CONTRIBUTION',
          calculation: 'PERCENT_OF_BASIC',
          value: '5',
        },
      ],
    });
    expect(r.totals).toMatchObject({ gross: '1100.00', employerCost: '50.00', net: '1100.00' });
  });

  it('recovers advances by installment up to available net and ignores negative commission', () => {
    const r = calculatePayroll({
      ...base,
      basicSalary: '150',
      commission: '-20',
      advances: [
        { id: 'a', outstanding: '100', installment: '100' },
        { id: 'b', outstanding: '300', installment: '100' },
      ],
    });
    expect(r.advanceRecoveries).toEqual([
      { id: 'a', amount: '100.00' },
      { id: 'b', amount: '50.00' },
    ]);
    expect(r.totals.net).toBe('0.00');
    expect(r.totals.commission).toBe('0.00');
  });

  it('flags negative net pay', () => {
    const r = calculatePayroll({
      ...base,
      components: [
        { code: 'X', name: 'X', kind: 'DEDUCTION', calculation: 'FIXED', value: '1200' },
      ],
    });
    expect(r.totals.exception).toBe('NEGATIVE_NET_PAY');
  });

  it('counts overlap days inclusively', () => {
    expect(overlapDays('2026-10-20', '2026-11-03', '2026-11-01', '2026-11-30')).toBe(3);
    expect(overlapDays('2026-12-01', '2026-12-03', '2026-11-01', '2026-11-30')).toBe(0);
  });
});

describe('commission', () => {
  it('golden: 5% of net revenue 300 = 15; return 1 of 2 reverses 7.50 and final unit the residual', () => {
    const c = lineCommission(
      { basis: 'NET_REVENUE', rate: '5', fixedPerUnit: null },
      { net: '300', cogs: '200', baseQuantity: '2' },
      2,
    );
    expect(c.amount).toBe('15.00');
    expect(commissionReversal('15.00', '0', '2', '1', 2)).toBe('7.50');
    expect(commissionReversal('15.00', '-7.50', '2', '2', 2)).toBe('7.50');
    expect(commissionReversal('10.00', '0', '3', '1', 2)).toBe('3.33');
    expect(commissionReversal('10.00', '-6.67', '3', '3', 2)).toBe('3.33');
  });
  it('never pays negative gross profit and supports fixed per unit', () => {
    expect(
      lineCommission(
        { basis: 'GROSS_PROFIT', rate: '10', fixedPerUnit: null },
        { net: '50', cogs: '80', baseQuantity: '1' },
        2,
      ).amount,
    ).toBe('0.00');
    expect(
      lineCommission(
        { basis: 'FIXED_PER_UNIT', rate: null, fixedPerUnit: '2.5' },
        { net: '50', cogs: '0', baseQuantity: '3' },
        2,
      ).amount,
    ).toBe('7.50');
  });
});
