import { describe, expect, it } from 'vitest';
import { formatAmount, formatQuantity } from './format.ts';

describe('formatAmount', () => {
  it('groups digits without floating point conversion', () => {
    expect(formatAmount('99999999999999.999999')).toBe('99,999,999,999,999.999999');
    expect(formatAmount('-1234567.50')).toBe('-1,234,567.50');
    expect(formatAmount('0.00')).toBe('0.00');
    expect(formatAmount(null)).toBe('—');
  });

  it('drops stored trailing zeros beyond two decimals without rounding', () => {
    expect(formatAmount('8223.000000')).toBe('8,223.00');
    expect(formatAmount('185000.000000')).toBe('185,000.00');
    expect(formatAmount('7436.500000')).toBe('7,436.50');
    expect(formatAmount('12.345600')).toBe('12.3456');
    expect(formatAmount('-0.500000')).toBe('-0.50');
    expect(formatAmount('1200')).toBe('1,200');
  });
});

describe('formatQuantity', () => {
  it('shows only significant fraction digits', () => {
    expect(formatQuantity('61.000000')).toBe('61');
    expect(formatQuantity('2.500000')).toBe('2.5');
    expect(formatQuantity('1250.125000')).toBe('1,250.125');
    expect(formatQuantity('-3.000000')).toBe('-3');
    expect(formatQuantity(null)).toBe('—');
  });
});
