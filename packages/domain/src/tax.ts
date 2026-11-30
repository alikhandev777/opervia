/**
 * Pure tax engine (spec §8.2). Shared by the API (authoritative quote) and the web (preview only).
 *
 * Sequence per document:
 *  1. line amount = quantity × unit price (rounded to currency minor units)
 *  2. minus line discount
 *  3. minus order discount, allocated by discounted line value with largest-remainder rounding
 *  4. inclusive components (transaction-net basis only, parallel non-compounding): extracted from
 *     the discounted amount: tax = amount − amount / (1 + Σ rates), split across components by rate
 *  5. exclusive components: taxable base per basis (transaction net, tax-exclusive reference retail
 *     × qty, or reference cost × qty) × rate, rounded per component
 *  6. gross = net + all taxes; purchases also report capitalizable cost = net + non-recoverable tax
 * Unsupported combinations are rejected, never approximated.
 */
import { ExactDecimal, type RoundingMode, toDecimalString } from './decimal.ts';

export type TaxBasis = 'SALE_NET' | 'PURCHASE_NET' | 'REFERENCE_RETAIL' | 'REFERENCE_COST';
export type TaxBehavior = 'INCLUSIVE' | 'EXCLUSIVE';
export type TransactionType = 'SALE' | 'PURCHASE';

export interface TaxComponentSpec {
  id: string;
  code: string;
  name: string;
  /** Fraction, e.g. "0.17". */
  rate: string;
  basis: TaxBasis;
  behavior: TaxBehavior;
  recoverable: boolean;
}

export interface TaxLineSpec {
  quantity: string;
  unitPrice: string;
  discount?: string | undefined;
  referenceRetailUnitPrice?: string | null | undefined;
  referenceCostUnitPrice?: string | null | undefined;
  components: readonly TaxComponentSpec[];
}

export interface TaxDocumentSpec {
  transactionType: TransactionType;
  minorUnits: number;
  rounding: RoundingMode;
  orderDiscount?: string | undefined;
  lines: readonly TaxLineSpec[];
}

export interface TaxLineComponentResult {
  componentId: string;
  code: string;
  name: string;
  rate: string;
  basis: TaxBasis;
  behavior: TaxBehavior;
  recoverable: boolean;
  taxableBase: string;
  amount: string;
}

export interface TaxLineResult {
  lineNo: number;
  lineAmount: string;
  discount: string;
  orderDiscountShare: string;
  net: string;
  taxTotal: string;
  gross: string;
  capitalizableCost: string;
  taxes: TaxLineComponentResult[];
}

export interface TaxQuoteResult {
  lines: TaxLineResult[];
  totals: { lineAmount: string; discount: string; net: string; tax: string; gross: string };
}

export type TaxErrorCode =
  | 'DISCOUNT_EXCEEDS_AMOUNT'
  | 'UNSUPPORTED_INCLUSIVE_BASIS'
  | 'BASIS_NOT_APPLICABLE'
  | 'MISSING_REFERENCE_PRICE'
  | 'INVALID_AMOUNT';

export class TaxCalculationError extends Error {
  constructor(
    readonly code: TaxErrorCode,
    message: string,
    readonly lineNo: number | null = null,
  ) {
    super(message);
    this.name = 'TaxCalculationError';
  }
}

type D = InstanceType<typeof ExactDecimal>;
const ROUND = {
  HALF_UP: ExactDecimal.ROUND_HALF_UP,
  HALF_EVEN: ExactDecimal.ROUND_HALF_EVEN,
} as const;

function dec(value: string | undefined | null, field: string, lineNo: number | null): D {
  const text = value ?? '0';
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text)) {
    throw new TaxCalculationError(
      'INVALID_AMOUNT',
      `${field} must be a non-negative decimal string`,
      lineNo,
    );
  }
  return new ExactDecimal(text);
}

/**
 * Splits `total` (already at minor units) by weights; floor allocation + largest remainder so the
 * parts always sum exactly to the total. Ties go to the earlier index.
 */
export function allocateByWeight(total: D, weights: readonly D[], minorUnits: number): D[] {
  const sum = weights.reduce((acc, w) => acc.plus(w), new ExactDecimal(0));
  if (sum.isZero()) return weights.map(() => new ExactDecimal(0));
  const unit = new ExactDecimal(10).pow(-minorUnits);
  const raw = weights.map((w) => total.times(w).dividedBy(sum));
  const parts = raw.map((r) => r.toDecimalPlaces(minorUnits, ExactDecimal.ROUND_DOWN));
  let remainder = total.minus(parts.reduce((acc, p) => acc.plus(p), new ExactDecimal(0)));
  const order = raw
    .map((r, i) => ({ i, frac: r.minus(parts[i] as D) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  for (const { i } of order) {
    if (remainder.lessThan(unit)) break;
    parts[i] = (parts[i] as D).plus(unit);
    remainder = remainder.minus(unit);
  }
  return parts;
}

export function quoteTaxes(doc: TaxDocumentSpec): TaxQuoteResult {
  const mode = ROUND[doc.rounding];
  const m = doc.minorUnits;
  const round = (v: D) => v.toDecimalPlaces(m, mode);
  const fmt = (v: D) => toDecimalString(v, m);

  // Steps 1-2: line amounts after line discounts.
  const prepared = doc.lines.map((line, index) => {
    const lineNo = index + 1;
    const quantity = dec(line.quantity, 'quantity', lineNo);
    const lineAmount = round(quantity.times(dec(line.unitPrice, 'unitPrice', lineNo)));
    const discount = round(dec(line.discount, 'discount', lineNo));
    if (discount.greaterThan(lineAmount)) {
      throw new TaxCalculationError(
        'DISCOUNT_EXCEEDS_AMOUNT',
        'Line discount exceeds the line amount',
        lineNo,
      );
    }
    return {
      lineNo,
      line,
      quantity,
      lineAmount,
      discount,
      afterDiscount: lineAmount.minus(discount),
    };
  });

  // Step 3: order discount allocation.
  const orderDiscount = round(dec(doc.orderDiscount, 'orderDiscount', null));
  const discountable = prepared.reduce((acc, p) => acc.plus(p.afterDiscount), new ExactDecimal(0));
  if (orderDiscount.greaterThan(discountable)) {
    throw new TaxCalculationError(
      'DISCOUNT_EXCEEDS_AMOUNT',
      'Order discount exceeds the discounted total',
    );
  }
  const shares = allocateByWeight(
    orderDiscount,
    prepared.map((p) => p.afterDiscount),
    m,
  );

  const lines: TaxLineResult[] = prepared.map((p, index) => {
    const share = shares[index] as D;
    const discounted = p.afterDiscount.minus(share);
    const netBasis: TaxBasis = doc.transactionType === 'SALE' ? 'SALE_NET' : 'PURCHASE_NET';

    for (const c of p.line.components) {
      if ((c.basis === 'SALE_NET' || c.basis === 'PURCHASE_NET') && c.basis !== netBasis) {
        throw new TaxCalculationError(
          'BASIS_NOT_APPLICABLE',
          `${c.code}: basis ${c.basis} does not apply to a ${doc.transactionType}`,
          p.lineNo,
        );
      }
      if (c.behavior === 'INCLUSIVE' && c.basis !== netBasis) {
        throw new TaxCalculationError(
          'UNSUPPORTED_INCLUSIVE_BASIS',
          `${c.code}: inclusive taxes are supported only on the transaction net basis`,
          p.lineNo,
        );
      }
    }

    // Step 4: inclusive extraction.
    const inclusive = p.line.components.filter((c) => c.behavior === 'INCLUSIVE');
    const inclusiveRates = inclusive.map((c) => dec(c.rate, `${c.code} rate`, p.lineNo));
    const rateSum = inclusiveRates.reduce((acc, r) => acc.plus(r), new ExactDecimal(0));
    const inclusiveTotal = rateSum.isZero()
      ? new ExactDecimal(0)
      : round(discounted.minus(discounted.dividedBy(rateSum.plus(1))));
    const inclusiveParts = allocateByWeight(inclusiveTotal, inclusiveRates, m);
    const net = discounted.minus(inclusiveTotal);

    // Step 5: exclusive taxes per basis.
    const taxes: TaxLineComponentResult[] = p.line.components.map((c) => {
      const rate = dec(c.rate, `${c.code} rate`, p.lineNo);
      let base: D;
      let amount: D;
      if (c.behavior === 'INCLUSIVE') {
        base = net;
        amount = inclusiveParts[inclusive.indexOf(c)] as D;
      } else {
        if (c.basis === 'REFERENCE_RETAIL' || c.basis === 'REFERENCE_COST') {
          const unit =
            c.basis === 'REFERENCE_RETAIL'
              ? p.line.referenceRetailUnitPrice
              : p.line.referenceCostUnitPrice;
          if (unit === null || unit === undefined) {
            throw new TaxCalculationError(
              'MISSING_REFERENCE_PRICE',
              `${c.code}: a ${c.basis === 'REFERENCE_RETAIL' ? 'tax reference retail' : 'reference cost'} price is required`,
              p.lineNo,
            );
          }
          base = round(p.quantity.times(dec(unit, 'reference price', p.lineNo)));
        } else {
          base = net;
        }
        amount = round(base.times(rate));
      }
      return {
        componentId: c.id,
        code: c.code,
        name: c.name,
        rate: toDecimalString(rate, 6),
        basis: c.basis,
        behavior: c.behavior,
        recoverable: c.recoverable,
        taxableBase: fmt(base),
        amount: fmt(amount),
      };
    });

    // Step 6: totals.
    const taxTotal = taxes.reduce((acc, t) => acc.plus(t.amount), new ExactDecimal(0));
    const nonRecoverable = taxes
      .filter((t) => doc.transactionType === 'PURCHASE' && !t.recoverable)
      .reduce((acc, t) => acc.plus(t.amount), new ExactDecimal(0));
    return {
      lineNo: p.lineNo,
      lineAmount: fmt(p.lineAmount),
      discount: fmt(p.discount),
      orderDiscountShare: fmt(share),
      net: fmt(net),
      taxTotal: fmt(taxTotal),
      gross: fmt(net.plus(taxTotal)),
      capitalizableCost: fmt(net.plus(nonRecoverable)),
      taxes,
    };
  });

  const sum = (pick: (l: TaxLineResult) => string) =>
    fmt(lines.reduce((acc, l) => acc.plus(pick(l)), new ExactDecimal(0)));
  return {
    lines,
    totals: {
      lineAmount: sum((l) => l.lineAmount),
      discount: fmt(
        lines.reduce(
          (acc, l) => acc.plus(l.discount).plus(l.orderDiscountShare),
          new ExactDecimal(0),
        ),
      ),
      net: sum((l) => l.net),
      tax: sum((l) => l.taxTotal),
      gross: sum((l) => l.gross),
    },
  };
}
