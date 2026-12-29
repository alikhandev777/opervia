import { describe, expect, it } from 'vitest';
import { quoteUsagePlan, type UsagePricingRates } from './usage-pricing.ts';

const rates: UsagePricingRates = {
  basePrice: '500',
  modulePrices: [
    { module: 'sales', price: '1000.50' },
    { module: 'hr', price: '700' },
  ],
  unitPrices: {
    perUser: '250',
    perBranch: '300',
    perHundredParties: '40',
    perHundredDailyTransactions: '20',
    perHundredStorageMb: '5',
  },
};

describe('quoteUsagePlan', () => {
  it('prices base, chosen modules and units exactly', () => {
    const quote = quoteUsagePlan(rates, {
      modules: ['sales'],
      maxUsers: 3,
      maxBranches: 2,
      maxParties: 250,
      maxDailyTransactions: 500,
      maxStorageMb: 1024,
    });
    // 500 + 1000.50 + 750 + 600 + 100 + 100 + 51.20
    expect(quote.total).toBe('3101.70');
    expect(quote.lines.some((l) => l.key === 'module:hr')).toBe(false);
  });

  it('charges only the base price for an empty selection', () => {
    const quote = quoteUsagePlan(rates, {
      modules: [],
      maxUsers: 0,
      maxBranches: 0,
      maxParties: 0,
      maxDailyTransactions: 0,
      maxStorageMb: 0,
    });
    expect(quote.total).toBe('500.00');
  });
});
