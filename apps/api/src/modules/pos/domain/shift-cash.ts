import { createHash } from 'node:crypto';
import { ExactDecimal, parseDecimal } from '@erp/domain';

export interface DrawerAmounts {
  openingFloat: string;
  cash: string;
  cashRefunds: string;
  payIns: string;
  payOuts: string;
}

/** Cash applied (not cash handed over) already excludes change. Noncash is not drawer cash. */
export function expectedDrawerCash(amounts: DrawerAmounts): ExactDecimal {
  return new ExactDecimal(amounts.openingFloat)
    .plus(amounts.cash)
    .minus(amounts.cashRefunds)
    .plus(amounts.payIns)
    .minus(amounts.payOuts);
}

/** Do not silently round the cashier's physical count or a submitted cash amount. */
export function cashAmount(value: string, minorUnits: number): ExactDecimal {
  const amount = parseDecimal(value);
  if (amount.lt(0) || amount.decimalPlaces() > minorUnits) {
    throw new RangeError('Cash amount must be nonnegative and match the currency precision.');
  }
  return amount;
}

/** Stable UUIDv8 source identity survives expiry of the HTTP replay record. */
export function cashEventId(orgId: string, key: string): string {
  const bytes = createHash('sha256')
    .update(JSON.stringify(['erp.cash-event.v1', orgId, key]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
