/** Explicit local catalog seed. No inventory, cash, tax or journal writes. */
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { CreateProductBody } from '@erp/contracts/zod';
import { brands, categories, organizations, units, users } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { AppModule } from '../app.ts';
import { loadConfig } from '../core/config/app-config.ts';
import { UnitOfWork } from '../core/db/unit-of-work.ts';
import type { OrgAuthContext } from '../core/security/auth-context.ts';
import {
  CatalogMastersService,
  CatalogRepository,
  ProductsService,
} from '../modules/catalog/public.ts';
import { RolesRepository } from '../modules/roles/public.ts';
import { cosmeticBrands, cosmeticCategories, cosmeticProducts } from './cosmetics-catalog.ts';

const config = loadConfig({ ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn' });
if (config.env === 'production') throw new Error('Cosmetics seed is disabled in production.');
const orgCode = process.env.COSMETICS_ORG_CODE?.trim().toUpperCase();
const email = process.env.COSMETICS_OPERATOR_EMAIL?.trim().toLowerCase();
if (!orgCode || !email) {
  throw new Error('Set COSMETICS_ORG_CODE and COSMETICS_OPERATOR_EMAIL before running the seed.');
}

const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), {
  logger: ['error', 'warn'],
});
try {
  const { db } = app.get(UnitOfWork, { strict: false });
  const [org] = await db.select().from(organizations).where(eq(organizations.code, orgCode));
  if (!org || org.status !== 'ACTIVE' || org.baseCurrency !== 'PKR') {
    throw new Error('Choose an existing active PKR organization. No organization was created.');
  }
  const orgId = org.id;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.emailNormalized, email), eq(users.status, 'ACTIVE')));
  if (!user) throw new Error('Choose an existing active operator.');
  const roles = app.get(RolesRepository, { strict: false });
  const permissions = new Set(await roles.effectivePermissions(db, orgId, user.id, null));
  for (const permission of ['catalog.manage', 'catalog.price.manage', 'catalog.cost.read']) {
    if (!permissions.has(permission)) throw new Error(`Operator lacks ${permission}.`);
  }
  // Trusted local CLI identity; no session is created or impersonated over HTTP.
  const auth: OrgAuthContext = {
    organizationId: orgId,
    branchId: null,
    userId: user.id,
    sessionId: randomUUID(),
    sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    permissions,
    requestId: `cosmetics-${randomUUID()}`,
  };
  const repository = app.get(CatalogRepository, { strict: false });
  const masters = app.get(CatalogMastersService, { strict: false });
  const products = app.get(ProductsService, { strict: false });
  const [piece] = await db
    .select()
    .from(units)
    .where(and(eq(units.orgId, orgId), eq(units.code, 'PCS')));
  if (!piece || piece.status !== 'ACTIVE' || piece.decimals !== 0) {
    throw new Error('The organization needs an active whole-piece PCS unit.');
  }

  // Check both namespaces before making changes. Never silently attach a barcode to another item.
  const existing = new Set<string>();
  for (const item of cosmeticProducts) {
    const bySku = await repository.lookup(db, orgId, item.sku);
    const byBarcode = await repository.lookup(db, orgId, item.barcode);
    if (bySku || byBarcode) {
      if (
        bySku?.matchedBy !== 'SKU' ||
        byBarcode?.matchedBy !== 'BARCODE' ||
        bySku.variant.id !== byBarcode.variant.id
      ) {
        throw new Error(
          `Catalog collision for ${item.sku} / ${item.barcode}. Resolve it before retrying.`,
        );
      }
      existing.add(item.sku);
    }
  }

  async function ensureMaster(
    kind: 'brand' | 'category',
    code: string,
    name: string,
  ): Promise<string> {
    const table = kind === 'brand' ? brands : categories;
    // Only scoped reads; all master creation and auditing use the existing application service.
    const rows = await db
      .select({ id: table.id, code: table.code, name: table.name, status: table.status })
      .from(table)
      .where(eq(table.orgId, orgId));
    const byCode = rows.find((row) => row.code === code);
    const byName = rows.filter((row) => row.name.trim().toLowerCase() === name.toLowerCase());
    if (byCode && byCode.name.trim().toLowerCase() !== name.toLowerCase()) {
      throw new Error(`Existing ${kind} code ${code} has a different name.`);
    }
    if (byName.length > 1 || (byCode && byName.some((row) => row.id !== byCode.id))) {
      throw new Error(`Ambiguous ${kind} name ${name}.`);
    }
    const current = byCode ?? byName[0];
    if (current) {
      if (current.status !== 'ACTIVE') throw new Error(`${kind} ${name} is inactive.`);
      return current.id;
    }
    const created = (await masters.create(auth, kind, { code, name })) as { id: string };
    return created.id;
  }

  const brandIds = new Map<string, string>();
  const categoryIds = new Map<string, string>();
  for (const brand of cosmeticBrands) {
    brandIds.set(brand.code, await ensureMaster('brand', brand.code, brand.name));
  }
  for (const category of cosmeticCategories) {
    categoryIds.set(category.code, await ensureMaster('category', category.code, category.name));
  }

  let created = 0;
  for (const item of cosmeticProducts) {
    if (existing.has(item.sku)) continue;
    const brandId = brandIds.get(item.brandCode);
    const categoryId = categoryIds.get(item.categoryCode);
    if (!brandId || !categoryId) throw new Error(`Missing master for ${item.sku}.`);
    const body = CreateProductBody.parse({
      name: item.name,
      description: item.name,
      productType: 'STOCK',
      baseUnitId: piece.id,
      brandId,
      categoryId,
      trackLots: false,
      trackExpiry: false,
      reorderLevel: '5',
      reorderQuantity: '12',
      defaultVariant: {
        sku: item.sku,
        barcode: item.barcode,
        referenceCost: item.referenceCost,
        retailPrice: item.retailPrice,
      },
    });
    await products.create(auth, body as Parameters<ProductsService['create']>[1]);
    created++;
  }
  console.log(
    `[cosmetics] ${created} created, ${existing.size} unchanged, ${cosmeticProducts.length} total.`,
  );
  console.log(
    '[cosmetics] Stock remains unchanged. Review the optional opening-stock CSV separately.',
  );
} finally {
  await app.close();
}
