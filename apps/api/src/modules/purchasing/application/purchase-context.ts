import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@erp/db';
import type { PurchaseLineInput } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CatalogRepository } from '../../catalog/public.ts';
import { InventoryContext } from '../../inventory/public.ts';
import { PurchasingRepository } from '../infrastructure/purchasing.repository.ts';

export const decimal = (v: string | number) => new ExactDecimal(v);
export function assertDraft(doc: { status: string; version: number }, version: number | undefined) {
  if (doc.status !== 'DRAFT')
    throw AppError.conflict('INVALID_STATE', 'This document is no longer a draft.');
  if (doc.version !== version) throw AppError.staleVersion();
}
export function positiveBaseQuantity(quantity: string, factor: string) {
  const base = decimal(quantity).times(factor);
  if (base.lte(0) || base.decimalPlaces() > 6)
    throw AppError.unprocessable(
      'INVALID_QUANTITY',
      'The base quantity must be positive and exactly representable to six decimal places.',
    );
  return base;
}

@Injectable()
export class PurchaseContext {
  constructor(
    readonly catalog: CatalogRepository,
    readonly inventory: InventoryContext,
    readonly repository: PurchasingRepository,
  ) {}
  async location(
    tx: TransactionContext,
    auth: OrgAuthContext,
    vendorId: string,
    warehouseId: string,
  ) {
    const vendor = await this.repository.vendor(tx, auth.organizationId, vendorId);
    if (vendor.status !== 'ACTIVE')
      throw AppError.unprocessable('VENDOR_INACTIVE', 'The vendor is inactive.');
    return this.inventory.warehouse(tx, auth, warehouseId);
  }
  async lines(tx: TransactionContext, orgId: string, lines: PurchaseLineInput[]) {
    const items = await this.inventory.stockItems(
      tx,
      orgId,
      lines.map((l) => l.variantId),
    );
    const result = [];
    for (const [i, l] of lines.entries()) {
      const item = items.get(l.variantId)!;
      const unitId = l.unitId ?? item.purchaseUnitId ?? item.baseUnitId;
      const unitFactor = await this.catalog.unitFactor(
        tx,
        orgId,
        item.productId,
        item.baseUnitId,
        unitId,
      );
      if (!unitFactor)
        throw AppError.unprocessable(
          'UNIT_NOT_ALLOWED',
          'The unit has no conversion for this product.',
        );
      positiveBaseQuantity(l.quantity, unitFactor);
      if (decimal(l.discount ?? '0').gt(l.unitPrice))
        throw AppError.unprocessable(
          'DISCOUNT_EXCEEDS_AMOUNT',
          'Discount per unit exceeds the unit price.',
        );
      result.push({
        orgId,
        lineNo: i + 1,
        variantId: l.variantId,
        unitId,
        unitFactor,
        description: l.description?.trim() || item.productName,
        unitPrice: l.unitPrice,
        discount: l.discount ?? '0',
        taxGroupId: l.taxGroupId ?? item.purchaseTaxGroupId,
      });
    }
    return result;
  }
}
