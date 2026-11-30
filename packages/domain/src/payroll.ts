import { ExactDecimal } from './decimal.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number | D) => new ExactDecimal(v);

export type ComponentKind = 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
export type PayrollLineKind = ComponentKind | 'COMMISSION' | 'ADVANCE_RECOVERY';

export interface PayrollComponentInput {
  code: string;
  name: string;
  kind: ComponentKind;
  calculation: 'FIXED' | 'PERCENT_OF_BASIC';
  /** Amount for FIXED (monthly, prorated like basic), percent for PERCENT_OF_BASIC. */
  value: string;
}

export interface PayrollEmployeeInput {
  periodStart: string;
  periodEnd: string;
  hireDate: string;
  terminationDate: string | null;
  basicSalary: string;
  components: PayrollComponentInput[];
  unpaidLeaveDays: string;
  /** Net unsettled commission (only a positive balance is paid; negatives carry forward). */
  commission: string;
  /** Outstanding advances in recovery order. */
  advances: { id: string; outstanding: string; installment: string }[];
  minorUnits: number;
  /** Supplemental runs pay only adjustments and commission (no basic or components). */
  supplemental?: boolean;
}

export interface PayrollLine {
  kind: PayrollLineKind;
  code: string;
  name: string;
  amount: string;
}

export interface PayrollResult {
  periodDays: number;
  payableDays: string;
  lines: PayrollLine[];
  advanceRecoveries: { id: string; amount: string }[];
  totals: PayrollTotals;
}

export interface PayrollTotals {
  gross: string;
  deductions: string;
  employerCost: string;
  commission: string;
  advanceRecovery: string;
  net: string;
  exception: string | null;
}

const DAY = 86_400_000;
const time = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const inclusiveDays = (from: string, to: string) =>
  Math.round((time(to) - time(from)) / DAY) + 1;

/** Days of [from, to] that overlap [start, end] (inclusive), never negative. */
export function overlapDays(from: string, to: string, start: string, end: string) {
  const a = from > start ? from : start;
  const b = to < end ? to : end;
  return a > b ? 0 : inclusiveDays(a, b);
}

/** Totals of a set of payroll lines (gross = earnings; net = gross + commission - deductions - recovery). */
export function payrollTotals(lines: PayrollLine[], minorUnits: number): PayrollTotals {
  const sum = (kind: PayrollLineKind) =>
    lines.filter((l) => l.kind === kind).reduce((s, l) => s.plus(l.amount), d(0));
  const gross = sum('EARNING');
  const deductions = sum('DEDUCTION');
  const commission = sum('COMMISSION');
  const recovery = sum('ADVANCE_RECOVERY');
  const net = gross.plus(commission).minus(deductions).minus(recovery);
  const f = (v: D) => v.toFixed(minorUnits);
  return {
    gross: f(gross),
    deductions: f(deductions),
    employerCost: f(sum('EMPLOYER_CONTRIBUTION')),
    commission: f(commission),
    advanceRecovery: f(recovery),
    net: f(net),
    exception: net.lt(0) ? 'NEGATIVE_NET_PAY' : null,
  };
}

/**
 * Deterministic monthly payroll for one employee (spec §13): basic and fixed components prorate by
 * employed days minus approved unpaid leave; percent components apply to the prorated basic;
 * commission is the positive unsettled balance; advances recover by installment up to available
 * net pay. Never produces negative net: the caller flags NEGATIVE_NET_PAY for review.
 */
export function calculatePayroll(input: PayrollEmployeeInput): PayrollResult {
  const round = (v: D) => v.toDecimalPlaces(input.minorUnits, ExactDecimal.ROUND_HALF_UP);
  const periodDays = inclusiveDays(input.periodStart, input.periodEnd);
  const employed = overlapDays(
    input.hireDate,
    input.terminationDate ?? '9999-12-31',
    input.periodStart,
    input.periodEnd,
  );
  const payable = ExactDecimal.max(0, d(employed).minus(input.unpaidLeaveDays));
  const ratio = payable.div(periodDays);
  const lines: PayrollLine[] = [];
  const add = (kind: PayrollLineKind, code: string, name: string, amount: D) => {
    const v = round(amount);
    if (v.gt(0)) lines.push({ kind, code, name, amount: v.toFixed(input.minorUnits) });
  };
  if (!input.supplemental) {
    const basic = round(d(input.basicSalary).times(ratio));
    add('EARNING', 'BASIC', 'Basic salary', basic);
    for (const c of input.components) {
      const amount =
        c.calculation === 'FIXED' ? d(c.value).times(ratio) : basic.times(c.value).div(100);
      add(c.kind, c.code, c.name, amount);
    }
  }
  const commission = d(input.commission);
  if (commission.gt(0)) add('COMMISSION', 'COMMISSION', 'Sales commission', commission);
  let available = d(payrollTotals(lines, input.minorUnits).net);
  const advanceRecoveries: { id: string; amount: string }[] = [];
  for (const a of input.advances) {
    if (available.lte(0)) break;
    const take = round(ExactDecimal.min(d(a.installment), d(a.outstanding), available));
    if (take.lte(0)) continue;
    advanceRecoveries.push({ id: a.id, amount: take.toFixed(input.minorUnits) });
    add('ADVANCE_RECOVERY', 'ADVANCE', 'Advance recovery', take);
    available = available.minus(take);
  }
  return {
    periodDays,
    payableDays: payable.toFixed(2),
    lines,
    advanceRecoveries,
    totals: payrollTotals(lines, input.minorUnits),
  };
}

/** Commission on one sale line by basis; gross-profit commission is never negative. */
export function lineCommission(
  rule: {
    basis: 'NET_REVENUE' | 'GROSS_PROFIT' | 'FIXED_PER_UNIT';
    rate: string | null;
    fixedPerUnit: string | null;
  },
  line: { net: string; cogs: string; baseQuantity: string },
  minorUnits: number,
) {
  const basisAmount =
    rule.basis === 'NET_REVENUE'
      ? d(line.net)
      : rule.basis === 'GROSS_PROFIT'
        ? ExactDecimal.max(0, d(line.net).minus(line.cogs))
        : d(line.baseQuantity);
  const amount =
    rule.basis === 'FIXED_PER_UNIT'
      ? basisAmount.times(rule.fixedPerUnit ?? '0')
      : basisAmount.times(rule.rate ?? '0').div(100);
  return {
    basisAmount: basisAmount.toFixed(6),
    amount: amount.toDecimalPlaces(minorUnits, ExactDecimal.ROUND_HALF_UP).toFixed(minorUnits),
  };
}

/** Cumulative proration of an original commission on return: final unit takes the residual. */
export function commissionReversal(
  original: string,
  alreadyReversed: string,
  soldQuantity: string,
  cumulativeReturned: string,
  minorUnits: number,
) {
  const target = d(original)
    .times(cumulativeReturned)
    .div(soldQuantity)
    .toDecimalPlaces(minorUnits, ExactDecimal.ROUND_HALF_UP);
  return target.minus(d(alreadyReversed).abs()).toFixed(minorUnits);
}
