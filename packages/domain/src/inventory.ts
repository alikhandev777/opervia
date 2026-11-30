/**
 * Perpetual weighted-average inventory math (spec §9.1). Pure functions over exact decimals;
 * persistence and locking live in the API inventory module.
 */
import { ExactDecimal, type RoundingMode } from './decimal.ts';

type D = InstanceType<typeof ExactDecimal>;
const ROUND = {
  HALF_UP: ExactDecimal.ROUND_HALF_UP,
  HALF_EVEN: ExactDecimal.ROUND_HALF_EVEN,
} as const;

export interface Valuation {
  quantity: D;
  value: D;
}

export class InventoryError extends Error {
  constructor(
    readonly code: 'INSUFFICIENT_STOCK' | 'INVALID_QUANTITY' | 'NEGATIVE_VALUE',
    message: string,
  ) {
    super(message);
    this.name = 'InventoryError';
  }
}

/** Receipt: newValue = oldValue + capitalisable cost, newQty = oldQty + qty. */
export function applyReceipt(current: Valuation, quantity: D, value: D): Valuation {
  if (quantity.lte(0))
    throw new InventoryError('INVALID_QUANTITY', 'Receipt quantity must be positive.');
  if (value.lt(0)) throw new InventoryError('NEGATIVE_VALUE', 'Receipt value cannot be negative.');
  return { quantity: current.quantity.plus(quantity), value: current.value.plus(value) };
}

/**
 * Issue at the pre-issue weighted average, rounded to currency precision. When the issue empties
 * the balance the remaining value goes with it, so zero quantity never keeps value (spec §9.1).
 */
export function issueCost(
  current: Valuation,
  quantity: D,
  minorUnits: number,
  rounding: RoundingMode = 'HALF_UP',
): D {
  if (quantity.lte(0))
    throw new InventoryError('INVALID_QUANTITY', 'Issue quantity must be positive.');
  if (quantity.gt(current.quantity)) {
    throw new InventoryError('INSUFFICIENT_STOCK', `Only ${current.quantity.toFixed()} available.`);
  }
  if (quantity.eq(current.quantity)) return current.value;
  const cost = current.value
    .times(quantity)
    .dividedBy(current.quantity)
    .toDecimalPlaces(minorUnits, ROUND[rounding]);
  return ExactDecimal.min(cost, current.value);
}

export function averageCost(v: Valuation): D {
  return v.quantity.gt(0)
    ? v.value.dividedBy(v.quantity).toDecimalPlaces(6, ExactDecimal.ROUND_HALF_UP)
    : new ExactDecimal(0);
}

export interface LotStock {
  lotId: string | null;
  quantity: D;
  expiryDate: string | null;
  receivedDate: string | null;
  status?: string;
}

export interface LotAllocation {
  lotId: string | null;
  quantity: D;
}

/**
 * FEFO by expiry, then receipt date, then stable id; non-expiring lots FIFO by receipt date
 * (spec §9.1). Expired or non-ACTIVE lots are skipped when `sellableOn` is given.
 */
export function allocateFefo(
  stock: readonly LotStock[],
  quantity: D,
  sellableOn?: string,
): LotAllocation[] {
  if (quantity.lte(0)) throw new InventoryError('INVALID_QUANTITY', 'Quantity must be positive.');
  const eligible = stock
    .filter((s) => s.quantity.gt(0))
    .filter(
      (s) =>
        !sellableOn ||
        ((s.status ?? 'ACTIVE') === 'ACTIVE' && (!s.expiryDate || s.expiryDate >= sellableOn)),
    )
    .sort((a, b) => {
      const ea = a.expiryDate ?? '9999-12-31';
      const eb = b.expiryDate ?? '9999-12-31';
      if (ea !== eb) return ea < eb ? -1 : 1;
      const ra = a.receivedDate ?? '';
      const rb = b.receivedDate ?? '';
      if (ra !== rb) return ra < rb ? -1 : 1;
      return String(a.lotId ?? '').localeCompare(String(b.lotId ?? ''));
    });
  const out: LotAllocation[] = [];
  let remaining = quantity;
  for (const lot of eligible) {
    if (remaining.lte(0)) break;
    const take = ExactDecimal.min(lot.quantity, remaining);
    out.push({ lotId: lot.lotId, quantity: take });
    remaining = remaining.minus(take);
  }
  if (remaining.gt(0)) {
    const available = eligible.reduce((s, l) => s.plus(l.quantity), new ExactDecimal(0));
    throw new InventoryError('INSUFFICIENT_STOCK', `Only ${available.toFixed()} available.`);
  }
  return out;
}

/** Splits a total value across parts by quantity with the exact remainder on the last part. */
export function splitValue(total: D, quantities: readonly D[], minorUnits: number): D[] {
  const sum = quantities.reduce((s, q) => s.plus(q), new ExactDecimal(0));
  if (sum.isZero()) return quantities.map(() => new ExactDecimal(0));
  let allocated = new ExactDecimal(0);
  return quantities.map((q, i) => {
    if (i === quantities.length - 1) return total.minus(allocated);
    const part = total.times(q).dividedBy(sum).toDecimalPlaces(minorUnits, ExactDecimal.ROUND_DOWN);
    allocated = allocated.plus(part);
    return part;
  });
}

/** Portion of a provisional receipt value relieved by matching/returning `quantity` of `total` units. */
export function proportionalRelief(
  lineValue: D,
  lineQuantity: D,
  alreadyRelievedValue: D,
  alreadyRelievedQuantity: D,
  quantity: D,
  minorUnits: number,
  rounding: RoundingMode = 'HALF_UP',
): D {
  const after = alreadyRelievedQuantity.plus(quantity);
  if (after.gt(lineQuantity))
    throw new InventoryError('INVALID_QUANTITY', 'Quantity exceeds the receipt line.');
  if (after.eq(lineQuantity)) return lineValue.minus(alreadyRelievedValue);
  return lineValue
    .times(after)
    .dividedBy(lineQuantity)
    .toDecimalPlaces(minorUnits, ROUND[rounding])
    .minus(alreadyRelievedValue);
}
