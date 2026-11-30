import { Injectable } from '@nestjs/common';
import type { ImportOpeningStockRequest, ImportResult } from '@erp/contracts';
import { productVariants, products } from '@erp/db';
import { and, eq, inArray } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { StockAdjustmentsService } from './stock-adjustments.service.ts';

type Row = ImportResult['rows'][number];

/**
 * Opening stock import: validates SKUs, quantities, costs and lot/expiry requirements, then
 * creates ONE draft OPENING adjustment for review. Nothing posts until the user posts it.
 */
@Injectable()
export class OpeningStockImportService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly adjustments: StockAdjustmentsService,
  ) {}

  async run(auth: OrgAuthContext, input: ImportOpeningStockRequest): Promise<ImportResult> {
    const orgId = auth.organizationId;
    const dryRun = input.dryRun ?? true;
    const skus = [...new Set(input.rows.map((r) => r.sku.trim().toUpperCase()))];
    const found = await this.uow.db
      .select({ variant: productVariants, product: products })
      .from(productVariants)
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(and(eq(productVariants.orgId, orgId), inArray(productVariants.sku, skus)));
    const bySku = new Map(found.map((f) => [f.variant.sku.toUpperCase(), f]));
    const rows: Row[] = [];
    const lines: NonNullable<Parameters<StockAdjustmentsService['create']>[1]['lines']> = [];
    for (const [index, r] of input.rows.entries()) {
      const row = index + 1;
      const push = (
        status: Row['status'],
        message: string | null = null,
        id: string | null = null,
      ) => rows.push({ row, status, message, id });
      const match = bySku.get(r.sku.trim().toUpperCase());
      if (!match) {
        push('INVALID', `Unknown SKU ${r.sku}.`);
        continue;
      }
      if (match.product.productType !== 'STOCK') {
        push('INVALID', `${r.sku} is not a stock item.`);
        continue;
      }
      if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(r.quantity) || /^0(\.0+)?$/.test(r.quantity)) {
        push('INVALID', 'Quantity must be positive.');
        continue;
      }
      if (match.product.trackLots && !r.lotNumber?.trim()) {
        push('INVALID', `${r.sku} tracks lots: enter a lot number.`);
        continue;
      }
      if (match.product.trackExpiry && !r.expiryDate) {
        push('INVALID', `${r.sku} tracks expiry: enter an expiry date.`);
        continue;
      }
      lines.push({
        variantId: match.variant.id,
        quantity: r.quantity,
        unitCost: r.unitCost,
        lotNumber: r.lotNumber?.trim() || null,
        expiryDate: r.expiryDate ?? null,
      });
      push(dryRun ? 'VALID' : 'CREATED', null, match.variant.id);
    }
    let documentId: string | null = null;
    if (!dryRun && lines.length && rows.every((r) => r.status !== 'INVALID')) {
      try {
        const doc = await this.adjustments.create(auth, {
          kind: 'OPENING',
          warehouseId: input.warehouseId,
          businessDate: input.businessDate,
          reason: 'Imported opening stock',
          lines,
        });
        documentId = doc.id;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        throw e;
      }
    } else if (!dryRun) {
      // All-or-nothing: an opening adjustment is one document, so any invalid row blocks it.
      for (const r of rows) if (r.status === 'CREATED') r.status = 'VALID';
    }
    return {
      dryRun,
      created: documentId ? lines.length : 0,
      skipped: 0,
      failed: rows.filter((r) => r.status === 'INVALID').length,
      documentId,
      rows,
    };
  }
}
