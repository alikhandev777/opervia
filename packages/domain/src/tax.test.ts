/** Spec §8.2 example fixtures (illustrative rates, not statutory). */
import { describe, expect, it } from 'vitest';
import { quoteTaxes, type TaxComponentSpec, TaxCalculationError } from './tax.ts';

const comp = (over: Partial<TaxComponentSpec>): TaxComponentSpec => ({
  id: 'c1',
  code: 'T10',
  name: 'Tax 10%',
  rate: '0.10',
  basis: 'SALE_NET',
  behavior: 'EXCLUSIVE',
  recoverable: false,
  ...over,
});
const doc = (
  transactionType: 'SALE' | 'PURCHASE',
  lines: Parameters<typeof quoteTaxes>[0]['lines'],
  orderDiscount?: string,
) =>
  quoteTaxes({
    transactionType,
    minorUnits: 2,
    rounding: 'HALF_UP',
    lines,
    ...(orderDiscount ? { orderDiscount } : {}),
  });

describe('spec §8.2 fixtures', () => {
  it('purchase 100 with recoverable 10% input tax -> 110, cost 100', () => {
    const q = doc('PURCHASE', [
      {
        quantity: '1',
        unitPrice: '100',
        components: [comp({ basis: 'PURCHASE_NET', recoverable: true })],
      },
    ]);
    expect(q.lines[0]).toMatchObject({
      net: '100.00',
      taxTotal: '10.00',
      gross: '110.00',
      capitalizableCost: '100.00',
    });
  });

  it('sale net 150 with 10% output tax -> 165', () => {
    const q = doc('SALE', [{ quantity: '1', unitPrice: '150', components: [comp({})] }]);
    expect(q.lines[0]).toMatchObject({ net: '150.00', taxTotal: '15.00', gross: '165.00' });
  });

  it('inclusive sale gross 110 at 10% -> net 100, tax 10', () => {
    const q = doc('SALE', [
      { quantity: '1', unitPrice: '110', components: [comp({ behavior: 'INCLUSIVE' })] },
    ]);
    expect(q.lines[0]).toMatchObject({ net: '100.00', taxTotal: '10.00', gross: '110.00' });
  });

  it('discounted sale net 120 with exclusive retail reference 150 at 10% -> tax 15, total 135', () => {
    const q = doc('SALE', [
      {
        quantity: '1',
        unitPrice: '150',
        discount: '30',
        referenceRetailUnitPrice: '150',
        components: [comp({ basis: 'REFERENCE_RETAIL' })],
      },
    ]);
    expect(q.lines[0]).toMatchObject({ net: '120.00', taxTotal: '15.00', gross: '135.00' });
    expect(q.lines[0]?.taxes[0]?.taxableBase).toBe('150.00');
  });

  it('non-recoverable purchase tax 10 on 100 is capitalised (cost 110)', () => {
    const q = doc('PURCHASE', [
      {
        quantity: '1',
        unitPrice: '100',
        components: [comp({ basis: 'PURCHASE_NET', recoverable: false })],
      },
    ]);
    expect(q.lines[0]).toMatchObject({ gross: '110.00', capitalizableCost: '110.00' });
  });
});

describe('allocation and validation', () => {
  it('allocates an order discount with exact totals', () => {
    const q = doc(
      'SALE',
      [
        { quantity: '1', unitPrice: '10', components: [] },
        { quantity: '1', unitPrice: '10', components: [] },
        { quantity: '1', unitPrice: '10', components: [] },
      ],
      '10',
    );
    expect(q.lines.map((l) => l.orderDiscountShare)).toEqual(['3.34', '3.33', '3.33']);
    expect(q.totals).toMatchObject({ net: '20.00', discount: '10.00' });
  });

  it('splits parallel inclusive taxes exactly', () => {
    const q = doc('SALE', [
      {
        quantity: '1',
        unitPrice: '115',
        components: [
          comp({ behavior: 'INCLUSIVE' }),
          comp({ id: 'c2', code: 'T5', rate: '0.05', behavior: 'INCLUSIVE' }),
        ],
      },
    ]);
    expect(q.lines[0]).toMatchObject({ net: '100.00', taxTotal: '15.00', gross: '115.00' });
    expect(q.lines[0]?.taxes.map((t) => t.amount)).toEqual(['10.00', '5.00']);
  });

  it('rejects inclusive reference-basis and mismatched bases', () => {
    expect(() =>
      doc('SALE', [
        {
          quantity: '1',
          unitPrice: '1',
          referenceRetailUnitPrice: '1',
          components: [comp({ basis: 'REFERENCE_RETAIL', behavior: 'INCLUSIVE' })],
        },
      ]),
    ).toThrow(TaxCalculationError);
    expect(() =>
      doc('SALE', [
        { quantity: '1', unitPrice: '1', components: [comp({ basis: 'PURCHASE_NET' })] },
      ]),
    ).toThrow(/does not apply/);
    expect(() =>
      doc('SALE', [
        { quantity: '1', unitPrice: '1', components: [comp({ basis: 'REFERENCE_RETAIL' })] },
      ]),
    ).toThrow(/required/);
  });
});
