import { ExactDecimal } from '@erp/domain';
import { describe, expect, it } from 'vitest';
import { returnSlice } from './sales-returns.service.ts';

describe('return snapshots', () => {
  it('allocates final cent from original cumulative amount', () => {
    let relieved = new ExactDecimal(0);
    const parts = [];
    for (let i = 1; i <= 3; i++) {
      const p = returnSlice('10', relieved.toFixed(), '3', new ExactDecimal(i), 2, 'HALF_UP');
      parts.push(p.toFixed(2));
      relieved = relieved.plus(p);
    }
    expect(parts).toEqual(['3.33', '3.34', '3.33']);
    expect(relieved.toFixed(2)).toBe('10.00');
  });
});
