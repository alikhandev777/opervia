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
  unitFactor: string;
  quantity: D;
  baseQuantity: D;
  listPrice: D;
  unitPrice: D;
  discount: D;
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
      orderDiscount?: string | null;
      lines: SaleLineRequest[];
      permissions: ReadonlySet<string>;
      minorUnits: number;
    },
  ): Promise<PricedSale> {
    const variantIds = [...new Set(input.lines.map((l) => l.variantId))];
    const items = new Map((await this.catalog.stockItemInfo(db, orgId, variantIds)).map((i) => [i.variantId, i]));
    const prices = await this.catalog.currentPrices(db, orgId, variantIds, input.businessDate);
    const listPrices = input.priceListId
      ? await this.catalog.priceListPrices(db, orgId, input.priceListId, variantIds, input.businessDate)
      : new Map<string, string>();
    const canDiscount = input.permissions.has('pos.discount');
    const canOverride = input.permissions.has('pos.price_override');
    if (input.orderDiscount && dec(input.orderDiscount).gt(0) && !canDiscount) {
      throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: pos.discount');
    }

    const prepared = [];
    for (const [i, line] of input.lines.entries()) {
      const n = i + 1;
      const item = items.get(line.variantId);
      if (!item) throw AppError.unprocessable('VARIANT_NOT_FOUND', `Line ${n}: the item does not exist in this organization.`);
      if (item.productStatus !== 'ACTIVE' || item.variantStatus !== 'ACTIVE') {
        throw AppError.unprocessable('VARIANT_INACTIVE', `Line ${n}: ${item.sku} is not for sale.`);
      }
      const quantity = dec(line.quantity);
      if (quantity.lte(0)) throw AppError.unprocessable('INVALID_QUANTITY', `Line ${n}: quantity must be positive.`);
      const unitId = line.unitId ?? item.saleUnitId ?? item.baseUnitId;
      const factor = await this.catalog.unitFactor(db, orgId, item.productId, item.baseUnitId, unitId);
      if (!factor) throw AppError.unprocessable('UNIT_NOT_ALLOWED', `Line ${n}: ${item.sku} cannot be sold in that unit.`);
      const baseQuantity = quantity.times(factor);
      if (baseQuantity.decimalPlaces() > 6) throw AppError.unprocessable('INVALID_QUANTITY', `Line ${n}: quantity is too precise.`);

      const basePrice = listPrices.get(line.variantId) ?? prices.find((p) => p.variantId === line.variantId && p.priceType === 'RETAIL')?.amount;
      if (basePrice === undefined && !line.unitPrice) {
        throw AppError.unprocessable('PRICE_NOT_SET', `Line ${n}: ${item.sku} has no selling price for ${input.businessDate}.`);
      }
      const listPrice = dec(basePrice ?? '0').times(factor).toDecimalPlaces(input.minorUnits, ExactDecimal.ROUND_HALF_UP);
      let unitPrice = listPrice;
      if (line.unitPrice !== undefined && line.unitPrice !== null && !dec(line.unitPrice).eq(listPrice)) {
        if (!canOverride) throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: pos.price_override');
        unitPrice = dec(line.unitPrice);
      }
      const discount = dec(line.discount ?? '0');
      if (discount.gt(0) && !canDiscount) throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: pos.discount');
      const amount = unitPrice.times(quantity);
      if (discount.gt(amount)) throw AppError.unprocessable('DISCOUNT_EXCEEDS_AMOUNT', `Line ${n}: the discount exceeds the line amount.`);
      const minSale = prices.find((p) => p.variantId === line.variantId && p.priceType === 'MIN_SALE')?.amount;
      if (minSale && amount.minus(discount).lt(dec(minSale).times(factor).times(quantity))) {
        throw AppError.unprocessable('BELOW_MIN_SALE_PRICE', `Line ${n}: ${item.sku} cannot be sold below its minimum sale price.`);
      }
      prepared.push({ item, unitId, factor, quantity, baseQuantity, listPrice, unitPrice, discount });
    }

    let quote;
    try {
      quote = await this.tax.quoteWith(db, orgId, {
        transactionType: 'SALE',
        businessDate: input.businessDate,
        ...(input.orderDiscount ? { orderDiscount: input.orderDiscount } : {}),
        lines: prepared.map((p) => ({
          variantId: p.item.variantId,
          quantity: p.quantity.toFixed(),
          unitPrice: p.unitPrice.toFixed(),
          discount: p.discount.toFixed(),
          referenceUnitFactor: p.factor,
        })),
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw error;
    }
    return {
      currency: quote.currency,
      totals: quote.totals,
      lines: prepared.map((p, i) => {
        const q = quote.lines[i]!;
        return {
          variantId: p.item.variantId,
          sku: p.item.sku,
          description: p.item.variantName === p.item.productName ? p.item.productName : `${p.item.productName} ${p.item.variantName}`,
          productType: p.item.productType,
          trackLots: p.item.trackLots,
          unitId: p.unitId,
          unitFactor: p.factor,
          quantity: p.quantity,
          baseQuantity: p.baseQuantity,
          listPrice: p.listPrice,
          unitPrice: p.unitPrice,
          discount: p.discount,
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
