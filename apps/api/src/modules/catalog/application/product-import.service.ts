import { Injectable } from '@nestjs/common';
import type { ImportProductsRequest, ImportResult } from '@erp/contracts';
import { CreateProductBody } from '@erp/contracts/zod';
import { categories, units } from '@erp/db';
import { eq } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { CatalogRepository } from '../infrastructure/catalog.repository.ts';
import { ProductsService } from './products.service.ts';

type Row = ImportResult['rows'][number];

/** Spreadsheet product import (spec §18 phase 7): validate all, create new SKUs only. */
@Injectable()
export class ProductImportService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: CatalogRepository,
    private readonly products: ProductsService,
    private readonly tenant: TenantSettingsService,
  ) {}

  async run(auth: OrgAuthContext, input: ImportProductsRequest): Promise<ImportResult> {
    const orgId = auth.organizationId;
    const db = this.uow.db;
    const dryRun = input.dryRun ?? true;
    const today = businessToday((await this.tenant.get(db, orgId)).timezone);
    const unitByCode = new Map(
      (await db.select().from(units).where(eq(units.orgId, orgId))).map((u) => [
        u.code.toUpperCase(),
        u,
      ]),
    );
    const categoryByCode = new Map(
      (await db.select().from(categories).where(eq(categories.orgId, orgId))).map((c) => [
        c.code.toUpperCase(),
        c,
      ]),
    );
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (const [index, r] of input.rows.entries()) {
      const row = index + 1;
      const sku = r.sku.trim().toUpperCase();
      const result = (
        status: Row['status'],
        message: string | null = null,
        id: string | null = null,
      ) => rows.push({ row, status, message, id });
      if (seen.has(sku)) {
        result('INVALID', 'Duplicate SKU in the file.');
        continue;
      }
      seen.add(sku);
      const existing = await this.repository.lookup(db, orgId, sku);
      if (existing) {
        result('EXISTS', 'SKU or barcode already exists; skipped.', existing.product.id);
        continue;
      }
      const unit = unitByCode.get(r.unitCode.trim().toUpperCase());
      if (!unit) {
        result('INVALID', `Unknown unit ${r.unitCode}.`);
        continue;
      }
      const category = r.categoryCode
        ? categoryByCode.get(r.categoryCode.trim().toUpperCase())
        : null;
      if (r.categoryCode && !category) {
        result('INVALID', `Unknown category ${r.categoryCode}.`);
        continue;
      }
      const body = {
        name: r.name.trim(),
        productType: r.productType ?? 'STOCK',
        baseUnitId: unit.id,
        categoryId: category?.id ?? null,
        trackLots: r.trackLots ?? false,
        trackExpiry: r.trackExpiry ?? false,
        reorderLevel: r.reorderLevel ?? null,
        defaultVariant: {
          sku,
          retailPrice: r.retailPrice,
          priceEffectiveFrom: r.priceEffectiveFrom ?? today,
          ...(r.barcode ? { barcode: r.barcode.trim() } : {}),
        },
      };
      const parsed = CreateProductBody.safeParse(body);
      if (!parsed.success) {
        result(
          'INVALID',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
        continue;
      }
      if (dryRun) {
        result('VALID');
        continue;
      }
      try {
        const product = await this.products.create(
          auth,
          parsed.data as Parameters<ProductsService['create']>[1],
        );
        result('CREATED', null, product.id);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        result('INVALID', e.detail ?? e.title);
      }
    }
    return summarize(dryRun, rows);
  }
}

export function summarize(
  dryRun: boolean,
  rows: Row[],
  documentId: string | null = null,
): ImportResult {
  return {
    dryRun,
    created: rows.filter((r) => r.status === 'CREATED').length,
    skipped: rows.filter((r) => r.status === 'EXISTS').length,
    failed: rows.filter((r) => r.status === 'INVALID').length,
    documentId,
    rows,
  };
}
