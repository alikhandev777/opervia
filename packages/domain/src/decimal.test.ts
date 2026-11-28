import { describe, expect, it } from 'vitest';
import {
  DecimalFormatError,
  ExactDecimal,
  multiplyAndQuantize,
  parseDecimal,
  quantize,
  toDecimalString,
} from './decimal.ts';

describe('parseDecimal', () => {
  it('parses canonical decimal strings exactly', () => {
    expect(parseDecimal('0.1').plus(parseDecimal('0.2')).toString()).toBe('0.3');
    expect(parseDecimal('99999999999999.999999').toFixed(6)).toBe('99999999999999.999999');
  });

  it.each(['', '1e3', '01', '1.', '.5', ' 1', '1.1234567', '1,000', 'NaN', 'Infinity'])(
    'rejects %j',
    (input) => {
      expect(() => parseDecimal(input)).toThrow(DecimalFormatError);
    },
  );

  it('rejects JS numbers', () => {
    expect(() => parseDecimal(1.5 as unknown as string)).toThrow(DecimalFormatError);
  });
});

describe('quantize', () => {
  it('rounds half up by default', () => {
    expect(quantize(new ExactDecimal('2.345'), 2).toFixed(2)).toBe('2.35');
    expect(quantize(new ExactDecimal('-2.345'), 2).toFixed(2)).toBe('-2.35');
  });

  it('supports banker rounding', () => {
    expect(quantize(new ExactDecimal('2.345'), 2, 'HALF_EVEN').toFixed(2)).toBe('2.34');
    expect(quantize(new ExactDecimal('2.355'), 2, 'HALF_EVEN').toFixed(2)).toBe('2.36');
  });

  it('rejects invalid scales', () => {
    expect(() => quantize(new ExactDecimal('1'), 7)).toThrow(RangeError);
    expect(() => quantize(new ExactDecimal('1'), 1.5)).toThrow(RangeError);
  });
});

describe('toDecimalString', () => {
  it('pads to scale and normalises negative zero', () => {
    expect(toDecimalString(new ExactDecimal('12.5'), 2)).toBe('12.50');
    expect(toDecimalString(new ExactDecimal('-0.001'), 2)).toBe('0.00');
    expect(toDecimalString(new ExactDecimal('7'), 0)).toBe('7');
  });
});

describe('multiplyAndQuantize', () => {
  it('avoids binary floating point error', () => {
    // 0.1 * 3 in binary floating point is 0.30000000000000004
    expect(multiplyAndQuantize('0.1', '3', 6)).toBe('0.300000');
    expect(multiplyAndQuantize('10.50', '3', 2)).toBe('31.50');
  });

  it('handles the full numeric(20,6) range without precision loss', () => {
    expect(multiplyAndQuantize('99999999999999.999999', '99999999999999.999999', 6)).toBe(
      '9999999999999999999800000000.000000',
    );
  });

  it('applies the requested rounding mode', () => {
    expect(multiplyAndQuantize('1.125', '1', 2, 'HALF_UP')).toBe('1.13');
    expect(multiplyAndQuantize('1.125', '1', 2, 'HALF_EVEN')).toBe('1.12');
  });
});
