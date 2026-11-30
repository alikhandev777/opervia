import { describe, expect, it } from 'vitest';
import { cashAmount, cashEventId, expectedDrawerCash } from './shift-cash.ts';

describe('drawer cash calculations', () => {
  it('counts applied cash rather than the amount handed over and excludes noncash tenders', () => {
    expect(
      expectedDrawerCash({
        openingFloat: '100.00',
        cash: '65.10',
        cashRefunds: '5.05',
        payIns: '20.00',
        payOuts: '10.05',
      }).toFixed(2),
    ).toBe('170.00');
  });
  it('does not round, accept negatives, or accept numeric strings in scientific notation', () => {
    expect(cashAmount('0', 2).toFixed(2)).toBe('0.00');
    expect(cashAmount('1.230000', 2).toFixed(2)).toBe('1.23');
    for (const invalid of ['-1', '1.001', '1e2', '01', ''])
      expect(() => cashAmount(invalid, 2)).toThrow();
  });
  it('derives a stable, tenant-scoped permanent cash command identity', () => {
    const id = cashEventId('org-a', 'same-command');
    expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(cashEventId('org-a', 'same-command')).toBe(id);
    expect(cashEventId('org-b', 'same-command')).not.toBe(id);
    expect(cashEventId('org-a', 'other-command')).not.toBe(id);
  });
});
