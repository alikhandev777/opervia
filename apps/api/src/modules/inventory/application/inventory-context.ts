import { Injectable } from '@nestjs/common';
import type { Database, TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CatalogRepository } from '../../catalog/public.ts';
import { InventoryRepository } from '../infrastructure/inventory.repository.ts';

type Db = Database | TransactionContext;
export type StockItem = Awaited<ReturnType<CatalogRepository['stockItemInfo']>>[number];

export const qtyText = (v: string | InstanceType<typeof ExactDecimal>) =>
  new ExactDecimal(v).toFixed();
export const moneyText = (
  v: string | InstanceType<typeof ExactDecimal> | null | undefined,
  minorUnits: number,
) => (v === null || v === undefined ? null : toDecimalString(new ExactDecimal(v), minorUnits));
export const yearKey = (businessDate: string) => businessDate.slice(0, 4);

/** Shared access and validation rules for inventory documents. */
@Injectable()
export class InventoryContext {
  constructor(
    private readonly repository: InventoryRepository,
    private readonly catalog: CatalogRepository,
  ) {}

  /** A warehouse of the organization, within the caller's branch scope; ACTIVE for writes. */
  async warehouse(db: Db, auth: OrgAuthContext, id: string, write = true) {
    const row = await this.repository.warehouse(db, auth.organizationId, id);
    if (!row || (auth.branchId && row.branchId !== auth.branchId)) {
      throw write
        ? AppError.unprocessable(
            'WAREHOUSE_NOT_FOUND',
            'The warehouse does not exist in your scope.',
          )
        : AppError.notFound('Warehouse');
    }
    if (write && row.status !== 'ACTIVE')
      throw AppError.unprocessable('WAREHOUSE_INACTIVE', `Warehouse ${row.code} is inactive.`);
    return row;
  }

  /** Stock products by variant id; rejects services, non-stock items and inactive records. */
  async stockItems(
    db: Db,
    orgId: string,
    variantIds: string[],
    opts: { allowInactive?: boolean } = {},
  ) {
    const rows = await this.catalog.stockItemInfo(db, orgId, [...new Set(variantIds)]);
    const map = new Map(rows.map((r) => [r.variantId, r]));
    for (const id of new Set(variantIds)) {
      const item = map.get(id);
      if (!item)
        throw AppError.unprocessable(
          'VARIANT_NOT_FOUND',
          'A variant does not exist in this organization.',
        );
      if (item.productType !== 'STOCK') {
        throw AppError.unprocessable(
          'NOT_A_STOCK_ITEM',
          `${item.sku} is a ${item.productType.toLowerCase()} product and has no stock.`,
        );
      }
      if (
        !opts.allowInactive &&
        (item.productStatus !== 'ACTIVE' || item.variantStatus !== 'ACTIVE')
      ) {
        throw AppError.unprocessable('VARIANT_INACTIVE', `${item.sku} is inactive.`);
      }
    }
    return map;
  }

  /** Lot rules for stock entering a warehouse (spec §9.1). */
  assertInboundLot(
    item: StockItem,
    lotNumber: string | null | undefined,
    expiryDate: string | null | undefined,
    lineNo: number,
  ) {
    if (item.trackLots && !lotNumber?.trim()) {
      throw AppError.unprocessable(
        'LOT_REQUIRED',
        `Line ${lineNo}: ${item.sku} is lot-tracked; enter a lot number.`,
      );
    }
    if (!item.trackLots && lotNumber?.trim()) {
      throw AppError.unprocessable(
        'LOT_NOT_TRACKED',
        `Line ${lineNo}: ${item.sku} is not lot-tracked.`,
      );
    }
    if (item.trackExpiry && !expiryDate) {
      throw AppError.unprocessable(
        'EXPIRY_REQUIRED',
        `Line ${lineNo}: ${item.sku} tracks expiry; enter the expiry date.`,
      );
    }
  }

  async labels(db: Db, orgId: string, variantIds: string[], lotIds: (string | null)[]) {
    const [items, lots] = await Promise.all([
      this.catalog.stockItemInfo(db, orgId, [...new Set(variantIds)]),
      this.repository.lotsByIds(db, orgId, [
        ...new Set(lotIds.filter((l): l is string => Boolean(l))),
      ]),
    ]);
    const byVariant = new Map(items.map((i) => [i.variantId, i]));
    return {
      sku: (id: string) => byVariant.get(id)?.sku ?? '',
      productName: (id: string) => byVariant.get(id)?.productName ?? '',
      lotNumber: (id: string | null) => (id ? (lots.get(id)?.lotNumber ?? null) : null),
    };
  }
}
