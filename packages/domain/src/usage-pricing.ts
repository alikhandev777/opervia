/**
 * Usage-based subscription pricing: a base price plus a price per module and per unit of each
 * limit. Pure and shared so the sign-up preview and the server quote use the same arithmetic.
 * The server is authoritative; the web value is a preview only.
 */
import { ExactDecimal } from './decimal.ts';

export interface UsagePricingRates {
  basePrice: string;
  modulePrices: { module: string; price: string }[];
  unitPrices: {
    perUser: string;
    perBranch: string;
    perHundredParties: string;
    perHundredDailyTransactions: string;
    perHundredStorageMb: string;
  };
}

export interface UsageSelectionInput {
  modules: readonly string[];
  maxUsers: number;
  maxBranches: number;
  maxParties: number;
  maxDailyTransactions: number;
  maxStorageMb: number;
}

export interface UsageQuoteLine {
  key: string;
  label: string;
  quantity: string;
  amount: string;
}

export interface UsageQuote {
  /** Total rounded half-up to two decimals. */
  total: string;
  lines: UsageQuoteLine[];
}

const dec = (value: string) => new ExactDecimal(value);

/** Total = base + selected module prices + unit price × quantity (per-100 units pro rata). */
export function quoteUsagePlan(
  rates: UsagePricingRates,
  selection: UsageSelectionInput,
): UsageQuote {
  const lines: UsageQuoteLine[] = [
    { key: 'base', label: 'Base', quantity: '1', amount: dec(rates.basePrice).toFixed(2) },
  ];
  const chosen = new Set(selection.modules);
  for (const { module, price } of rates.modulePrices) {
    if (chosen.has(module)) {
      lines.push({
        key: `module:${module}`,
        label: module,
        quantity: '1',
        amount: dec(price).toFixed(2),
      });
    }
  }
  const units: [string, string, number, string, number][] = [
    ['maxUsers', 'Staff users', selection.maxUsers, rates.unitPrices.perUser, 1],
    ['maxBranches', 'Branches', selection.maxBranches, rates.unitPrices.perBranch, 1],
    ['maxParties', 'Parties', selection.maxParties, rates.unitPrices.perHundredParties, 100],
    [
      'maxDailyTransactions',
      'Transactions per day',
      selection.maxDailyTransactions,
      rates.unitPrices.perHundredDailyTransactions,
      100,
    ],
    [
      'maxStorageMb',
      'Storage (MB)',
      selection.maxStorageMb,
      rates.unitPrices.perHundredStorageMb,
      100,
    ],
  ];
  for (const [key, label, quantity, price, size] of units) {
    lines.push({
      key,
      label,
      quantity: String(quantity),
      amount: dec(price).times(quantity).div(size).toFixed(2),
    });
  }
  const total = lines.reduce((sum, line) => sum.plus(line.amount), new ExactDecimal(0));
  return { total: total.toFixed(2), lines };
}
