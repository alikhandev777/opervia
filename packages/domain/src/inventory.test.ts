import { describe, expect, it } from 'vitest';
import { ExactDecimal } from './decimal.ts';
import {
  allocateFefo,
  applyReceipt,
  InventoryError,
  issueCost,
  proportionalRelief,
  splitValue,
} from './inventory.ts';

const d = (v: string | number) => new ExactDecimal(v);

describe('weighted average', () => {
  it('receives and issues at the average (golden: 10 @ 100, issue 2 -> 200)', () => {
    const v = applyReceipt({ quantity: d(0), value: d(0) }, d(10), d(1000));
    expect(issueCost(v, d(2), 2).toFixed(2)).toBe('200.00');
  });

  it('moves the average on a second receipt', () => {
    let v = applyReceipt({ quantity: d(0), value: d(0) }, d(3), d(10));
    v = applyReceipt(v, d(1), d(5));
    expect(issueCost(v, d(1), 2).toFixed(2)).toBe('3.75');
  });

  it('takes the full remaining value when the balance empties', () => {
    const v = { quantity: d(3), value: d(10) };
    const first = issueCost(v, d(1), 2);
    const rest = issueCost({ quantity: d(2), value: v.value.minus(first) }, d(2), 2);
    expect(first.plus(rest).toFixed(2)).toBe('10.00');
  });

  it('rejects issuing more than on hand', () => {
    expect(() => issueCost({ quantity: d(1), value: d(5) }, d(2), 2)).toThrow(InventoryError);
  });
});

describe('FEFO allocation', () => {
  const lots = [
    { lotId: 'b', quantity: d(5), expiryDate: '2027-03-01', receivedDate: '2026-01-02' },
    { lotId: 'a', quantity: d(5), expiryDate: '2027-01-01', receivedDate: '2026-01-05' },
    { lotId: 'x', quantity: d(5), expiryDate: '2026-01-01', receivedDate: '2025-01-01' },
  ];
  it('picks the earliest expiry first and skips expired stock when selling', () => {
    expect(
      allocateFefo(lots, d(7), '2026-06-01').map((a) => [a.lotId, a.quantity.toFixed()]),
    ).toEqual([
      ['a', '5'],
      ['b', '2'],
    ]);
  });
  it('fails when eligible stock is insufficient', () => {
    expect(() => allocateFefo(lots, d(11), '2026-06-01')).toThrow(/available/);
  });
});

describe('value splitting', () => {
  it('keeps exact totals', () => {
    expect(splitValue(d(10), [d(1), d(1), d(1)], 2).map((v) => v.toFixed(2))).toEqual([
      '3.33',
      '3.33',
      '3.34',
    ]);
  });
  it('relieves the remainder on the final match', () => {
    const first = proportionalRelief(d(10), d(3), d(0), d(0), d(1), 2);
    const last = proportionalRelief(d(10), d(3), first, d(1), d(2), 2);
    expect(first.plus(last).toFixed(2)).toBe('10.00');
  });
});
