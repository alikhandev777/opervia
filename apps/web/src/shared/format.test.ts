import { describe, expect, it } from 'vitest';
import { formatAmount } from './format.ts';

describe('formatAmount', () => {
  it('groups digits without floating point conversion', () => {
    expect(formatAmount('99999999999999.999999')).toBe('99,999,999,999,999.999999');
    expect(formatAmount('-1234567.50')).toBe('-1,234,567.50');
    expect(formatAmount('0.00')).toBe('0.00');
    expect(formatAmount(null)).toBe('—');
  });
});
