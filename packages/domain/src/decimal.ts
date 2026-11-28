/**
 * Exact decimal arithmetic primitives shared by API and web (previews only on the client).
 *
 * - Values cross boundaries as canonical decimal strings, never JS numbers.
 * - An isolated Decimal constructor is used so global decimal.js configuration elsewhere can
 *   never change financial rounding behaviour.
 * - Precision mirrors docs/ERP_MASTER_SPEC_V3.md §7: numeric(20,6) storage.
 */
import { Decimal as DecimalJs } from 'decimal.js';

/** Isolated, high-precision constructor. 40 significant digits covers numeric(20,6) products. */
export const ExactDecimal = DecimalJs.clone({
  precision: 40,
  rounding: DecimalJs.ROUND_HALF_UP,
  toExpNeg: -40,
  toExpPos: 40,
});
export type ExactDecimal = InstanceType<typeof ExactDecimal>;

export type RoundingMode = 'HALF_UP' | 'HALF_EVEN';

const ROUNDING: Record<RoundingMode, DecimalJs.Rounding> = {
  HALF_UP: DecimalJs.ROUND_HALF_UP,
  HALF_EVEN: DecimalJs.ROUND_HALF_EVEN,
};

/** Matches the contract's decimal transport format (no exponent, no leading zeros, ≤ 6 dp). */
export const DECIMAL_STRING_PATTERN = /^-?(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/;

export class DecimalFormatError extends Error {
  constructor(readonly input: unknown) {
    super(`Invalid decimal string: ${JSON.stringify(input)}`);
    this.name = 'DecimalFormatError';
  }
}

/** Parses a contract decimal string. Rejects numbers, exponents and malformed text. */
export function parseDecimal(input: string): ExactDecimal {
  if (typeof input !== 'string' || !DECIMAL_STRING_PATTERN.test(input)) {
    throw new DecimalFormatError(input);
  }
  return new ExactDecimal(input);
}

/** Rounds to `scale` fraction digits with an explicit rounding mode (default HALF_UP). */
export function quantize(
  value: ExactDecimal,
  scale: number,
  mode: RoundingMode = 'HALF_UP',
): ExactDecimal {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    throw new RangeError(`scale must be an integer between 0 and 6, got ${scale}`);
  }
  return value.toDecimalPlaces(scale, ROUNDING[mode]);
}

/**
 * Canonical transport string with exactly `scale` fraction digits (e.g. "12.50").
 * Negative zero is normalised to "0".
 */
export function toDecimalString(value: ExactDecimal, scale: number): string {
  const fixed = value.toFixed(scale);
  return /^-0(\.0+)?$/.test(fixed) ? fixed.slice(1) : fixed;
}

/** `amount × quantity`, quantised to `scale` — used by the Phase 0 contract probe. */
export function multiplyAndQuantize(
  amount: string,
  quantity: string,
  scale: number,
  mode: RoundingMode = 'HALF_UP',
): string {
  return toDecimalString(
    quantize(parseDecimal(amount).times(parseDecimal(quantity)), scale, mode),
    scale,
  );
}
