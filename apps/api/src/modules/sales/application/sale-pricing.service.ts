import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../core/platform/idempotency.service.ts';
import { Injectable } from '@nestjs/common';
import type { Database, TransactionContext } from '@erp/db';
import { ExactDecimal } from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import { CatalogRepository } from '../../catalog/public.ts';
import { InventoryEngine } from '../../inventory/public.ts';
import { TaxService } from '../../tax/public.ts';

type Db = Database | TransactionContext;
type D = InstanceType<typeof ExactDecimal>;
const dec = (v: string | number) => new ExactDecimal(v);

export interface SaleLineRequest {
  variantId: string;
  unitId?: string | null;
  quantity: string;
  unitPrice?: string | null;
  discount?: string | null;
}

export interface PricedLine {
  variantId: string;
  sku: string;
  description: string;
  productType: string;
  trackLots: boolean;
  unitId: string;
  unitCode: string;
  unitFactor: string;
  quantity: D;
  baseQuantity: D;
  listPrice: D;
  unitPrice: D;
  discount: D;
  catalogDiscount?: { id: string; name: string };
  orderDiscountShare: string;
  lineAmount: string;
  net: string;
  tax: string;
  gross: string;
  taxSnapshot: unknown;
}

export interface PricedSale {
  currency: string;
  lines: PricedLine[];
  totals: { lineAmount: string; discount: string; net: string; tax: string; gross: string };
}

/**
 * Server-side sale pricing (spec §10.1 "never trust client totals"): list price from the customer
 * price list or the current retail price, permission-gated overrides and discounts, the minimum
 * sale price floor, and the tax engine. Used for quotes and again under lock at posting.
 */
@Injectable()
export class SalePricingService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly tax: TaxService,
    private readonly inventory: InventoryEngine,
  ) {}

  async price(
    db: Db,
    orgId: string,
    input: {
      businessDate: string;
      priceListId: string | null;
      applyCatalogDiscounts?: boolean;
      orderDiscount?: string | null;
      lines: SaleLineRequest[];
      permissions: ReadonlySet<string>;
      minorUnits: number;
      roundingMode: 'HALF_UP' | 'HALF_EVEN';
    },
  ): Promise<PricedSale> {
    const variantIds = [...new Set(input.lines.map((l) => l.variantId))];
    const items = new Map(
      (await this.catalog.stockItemInfo(db, orgId, variantIds)).map((i) => [i.variantId, i]),
    );
    const discounts = input.applyCatalogDiscounts
      ? await this.catalog.productDiscounts(
          db,
          orgId,
          [...new Set([...items.values()].map((item) => item.productId))],
          input.businessDate,
        )
      : undefined;
    const prices = await this.catalog.currentPrices(db, orgId, variantIds, input.businessDate);
    const listPrices = input.priceListId
      ? await this.catalog.priceListPrices(
          db,
          orgId,
          input.priceListId,
          variantIds,
          input.businessDate,
        )
      : new Map<string, string>();
    const canDiscount = input.permissions.has('pos.discount');
    const canOverride = input.permissions.has('pos.price_override');
    if (input.orderDiscount && dec(input.orderDiscount).gt(0) && !canDiscount) {
      throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: pos.discount');
    }

    const mode =
      input.roundingMode === 'HALF_EVEN'
        ? ExactDecimal.ROUND_HALF_EVEN
        : ExactDecimal.ROUND_HALF_UP;
    const unitIds = [
      ...new Set(
        [...items.values()]
          .flatMap((item) => [item.baseUnitId, item.saleUnitId ?? item.baseUnitId])
          .concat(input.lines.flatMap((line) => (line.unitId ? [line.unitId] : []))),
      ),
    ];
    const units = await this.catalog.saleUnits(db, orgId, unitIds);
    const orderDiscount = dec(input.orderDiscount ?? '0');
    if (orderDiscount.lt(0) || orderDiscount.decimalPlaces() > input.minorUnits) {
      throw AppError.unprocessable(
        'INVALID_DISCOUNT',
        'Order discount must match currency precision.',
      );
    }
    const prepared = [];
    for (const [i, line] of input.lines.entries()) {
      const n = i + 1;
      const item = items.get(line.variantId);
      if (!item)
        throw AppError.unprocessable(
          'VARIANT_NOT_FOUND',
          `Line ${n}: the item does not exist in this organization.`,
        );
      if (item.productStatus !== 'ACTIVE' || item.variantStatus !== 'ACTIVE') {
        throw AppError.unprocessable('VARIANT_INACTIVE', `Line ${n}: ${item.sku} is not for sale.`);
      }
      const quantity = dec(line.quantity);
      if (quantity.lte(0))
        throw AppError.unprocessable('INVALID_QUANTITY', `Line ${n}: quantity must be positive.`);
      const unitId = line.unitId ?? item.saleUnitId ?? item.baseUnitId;
      const unit = units.get(unitId);
      const baseUnit = units.get(item.baseUnitId);
      if (!unit || unit.status !== 'ACTIVE' || !baseUnit || baseUnit.status !== 'ACTIVE') {
        throw AppError.unprocessable(
          'UNIT_NOT_ALLOWED',
          `Line ${n}: the sale or base unit is inactive or unavailable.`,
        );
      }
      if (quantity.decimalPlaces() > unit.decimals)
        throw AppError.unprocessable(
          'INVALID_QUANTITY',
          `Line ${n}: quantity exceeds the unit precision.`,
        );
      const factor = await this.catalog.unitFactor(
        db,
        orgId,
        item.productId,
        item.baseUnitId,
        unitId,
      );
      if (!factor)
        throw AppError.unprocessable(
          'UNIT_NOT_ALLOWED',
          `Line ${n}: ${item.sku} cannot be sold in that unit.`,
        );
      const baseQuantity = quantity.times(factor);
      if (baseQuantity.decimalPlaces() > baseUnit.decimals || baseQuantity.gte('100000000000000'))
        throw AppError.unprocessable('INVALID_QUANTITY', `Line ${n}: quantity is too precise.`);

      const basePrice =
        listPrices.get(line.variantId) ??
        prices.find((p) => p.variantId === line.variantId && p.priceType === 'RETAIL')?.amount;
      if (basePrice === undefined && (line.unitPrice == null || !canOverride)) {
        throw AppError.unprocessable(
          'PRICE_NOT_SET',
          `Line ${n}: ${item.sku} has no selling price for ${input.businessDate}.`,
        );
      }
      const listPrice = dec(basePrice ?? '0')
        .times(factor)
        .toDecimalPlaces(input.minorUnits, mode);
      let unitPrice = listPrice;
      if (
        line.unitPrice !== undefined &&
        line.unitPrice !== null &&
        !dec(line.unitPrice).eq(listPrice)
      ) {
        if (!canOverride)
          throw new AppError(
            403,
            'PERMISSION_DENIED',
            'Forbidden',
            'Missing permission: pos.price_override',
          );
        unitPrice = dec(line.unitPrice);
      }
      if (unitPrice.lt(0) || unitPrice.decimalPlaces() > 6 || unitPrice.gte('100000000000000')) {
        throw AppError.unprocessable('INVALID_PRICE', `Line ${n}: invalid unit price.`);
      }
      let discount = dec(line.discount ?? '0');
      if (discount.lt(0) || discount.decimalPlaces() > input.minorUnits) {
        throw AppError.unprocessable(
          'INVALID_DISCOUNT',
          `Line ${n}: discount must match currency precision.`,
        );
      }
      if (discount.gt(0) && !canDiscount)
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: pos.discount',
        );
      const amount = unitPrice.times(quantity).toDecimalPlaces(input.minorUnits, mode);
      if (amount.gte('100000000000000'))
        throw AppError.unprocessable(
          'INVALID_PRICE',
          `Line ${n}: amount exceeds document precision.`,
        );
      const promotion = discounts?.get(item.productId);
      if (promotion) {
        if (discount.gt(0) || orderDiscount.gt(0))
          throw AppError.unprocessable(
            'DISCOUNT_ALREADY_APPLIED',
            `Line ${n}: ${item.sku} already has the "${promotion.name}" discount. Clear the manual line or receipt discount.`,
          );
        const reduction =
          promotion.discountType === 'PERCENTAGE'
            ? amount.times(promotion.value).div(100)
            : baseQuantity.times(promotion.value);
        discount = ExactDecimal.min(amount, reduction.toDecimalPlaces(input.minorUnits, mode));
      }
      if (discount.gt(amount))
        throw AppError.unprocessable(
          'DISCOUNT_EXCEEDS_AMOUNT',
          `Line ${n}: the discount exceeds the line amount.`,
        );
      const minSale = prices.find(
        (p) => p.variantId === line.variantId && p.priceType === 'MIN_SALE',
      )?.amount;
      prepared.push({
        item,
        unitId,
        unitCode: unit.code,
        factor,
        quantity,
        baseQuantity,
        listPrice,
        unitPrice,
        discount,
        minSale,
        promotion,
      });
    }

    const quote = await this.tax.quoteWith(db, orgId, {
      transactionType: 'SALE',
      businessDate: input.businessDate,
      ...(input.orderDiscount ? { orderDiscount: input.orderDiscount } : {}),
      lines: prepared.map((p) => ({
        variantId: p.item.variantId,
        taxGroupId: p.item.saleTaxGroupId,
        quantity: p.quantity.toFixed(),
        unitPrice: p.unitPrice.toFixed(),
        discount: p.discount.toFixed(),
        referenceUnitFactor: p.factor,
      })),
    });
    for (const [i, p] of prepared.entries()) {
      const q = quote.lines[i]!;
      const discounted = dec(q.lineAmount).minus(q.discount).minus(q.orderDiscountShare);
      if (
        p.minSale &&
        discounted.lt(
          dec(p.minSale).times(p.factor).times(p.quantity).toDecimalPlaces(input.minorUnits, mode),
        )
      ) {
        throw AppError.unprocessable(
          'BELOW_MIN_SALE_PRICE',
          `Line ${i + 1}: ${p.item.sku} cannot be sold below its minimum sale price.`,
        );
      }
    }
    if (Object.values(quote.totals).some((v) => dec(v).gte('100000000000000'))) {
      throw AppError.unprocessable('INVALID_PRICE', 'Sale total exceeds document precision.');
    }
    return {
      currency: quote.currency,
      totals: quote.totals,
      lines: prepared.map((p, i) => {
        const q = quote.lines[i]!;
        return {
          variantId: p.item.variantId,
          sku: p.item.sku,
          description:
            p.item.variantName === p.item.productName
              ? p.item.productName
              : `${p.item.productName} ${p.item.variantName}`,
          productType: p.item.productType,
          trackLots: p.item.trackLots,
          unitId: p.unitId,
          unitCode: p.unitCode,
          unitFactor: p.factor,
          quantity: p.quantity,
          baseQuantity: p.baseQuantity,
          listPrice: p.listPrice,
          unitPrice: p.unitPrice,
          discount: p.discount,
          ...(p.promotion ? { catalogDiscount: { id: p.promotion.id, name: p.promotion.name } } : {}),
          orderDiscountShare: q.orderDiscountShare,
          lineAmount: q.lineAmount,
          net: q.net,
          tax: q.taxTotal,
          gross: q.gross,
          taxSnapshot: q.taxes,
        };
      }),
    };
  }

  /** Display-only availability for quotes. */
  sellable(db: Db, orgId: string, warehouseId: string, variantIds: string[], date: string) {
    return this.inventory.sellable(db, orgId, warehouseId, variantIds, date);
  }
}

/** Stable economic fingerprint. Availability is deliberately excluded; posting must lock stock. */
export function quoteVersion(
  scope: {
    orgId: string;
    shiftId?: string;
    warehouseId?: string;
    customerId: string;
    date: string;
    returnMode?: true;
  },
  priced: PricedSale,
) {
  return createHash('sha256')
    .update(
      canonicalJson({
        scope,
        currency: priced.currency,
        totals: priced.totals,
        lines: priced.lines.map((l) => ({
          ...l,
          quantity: l.quantity.toFixed(),
          baseQuantity: l.baseQuantity.toFixed(),
          listPrice: l.listPrice.toFixed(),
          unitPrice: l.unitPrice.toFixed(),
          discount: l.discount.toFixed(),
        })),
      }),
    )
    .digest('hex');
}
