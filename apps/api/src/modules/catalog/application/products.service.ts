import { Injectable } from '@nestjs/common';
import type { BarcodeLookup, Product, ProductBarcode, ProductList, ProductLookupIndex } from '@erp/contracts';
import type { Database, TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { CatalogRepository } from '../infrastructure/catalog.repository.ts';
import { PricingService } from './pricing.service.ts';
import { amountText, imageUrl, presentProduct, qtyText, sameAmount } from './presenters.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';
type ProductType = 'STOCK' | 'SERVICE' | 'NON_STOCK';

export interface ProductInput {
  name?: string;
  alternateName?: string | null;
  hsCode?: string | null;
  taxBasis?: 'COST' | 'SALE_PRICE';
  vendorId?: string | null;
  description?: string | null;
  productType?: ProductType;
  categoryId?: string | null;
  brandId?: string | null;
  baseUnitId?: string;
  purchaseUnitId?: string | null;
  saleUnitId?: string | null;
  saleTaxGroupId?: string | null;
  purchaseTaxGroupId?: string | null;
  trackLots?: boolean;
  trackExpiry?: boolean;
  shelfLifeDays?: number | null;
  reorderLevel?: string | null;
  reorderQuantity?: string | null;
  minStock?: string | null;
  commissionEligible?: boolean;
  status?: Status;
}

const normalizeBarcode = (b: string) => b.trim();
const normalizeSku = (s: string) => s.trim().toUpperCase();

/** Maps tenant-qualified FK/unique violations to business errors (never SQL text). */
function mapCatalogError(error: unknown): never {
  if (isPgError(error, PG.uniqueViolation, 'product_variants_org_sku_uq'))
    throw AppError.conflict('DUPLICATE_SKU', 'This SKU is already used.');
  if (isPgError(error, PG.uniqueViolation, 'product_barcodes_org_code_uq'))
    throw AppError.conflict('DUPLICATE_BARCODE', 'This barcode is already assigned.');
  const fk: Record<string, [string, string]> = {
    products_vendor_fk: ['VENDOR_NOT_FOUND', 'Select a vendor in this organization.'],
    products_category_fk: [
      'CATEGORY_NOT_FOUND',
      'The category does not exist in this organization.',
    ],
    products_brand_fk: ['BRAND_NOT_FOUND', 'The brand does not exist in this organization.'],
    products_base_unit_fk: ['UNIT_NOT_FOUND', 'The base unit does not exist in this organization.'],
    products_purchase_unit_fk: [
      'UNIT_NOT_FOUND',
      'The purchase unit does not exist in this organization.',
    ],
    products_sale_unit_fk: ['UNIT_NOT_FOUND', 'The sale unit does not exist in this organization.'],
    products_sale_tax_fk: [
      'TAX_GROUP_NOT_FOUND',
      'The sale tax group does not exist in this organization.',
    ],
    products_purchase_tax_fk: [
      'TAX_GROUP_NOT_FOUND',
      'The purchase tax group does not exist in this organization.',
    ],
    product_unit_conversions_unit_fk: [
      'UNIT_NOT_FOUND',
      'A conversion unit does not exist in this organization.',
    ],
    product_barcodes_unit_fk: [
      'UNIT_NOT_FOUND',
      'The barcode unit does not exist in this organization.',
    ],
  };
  for (const [constraint, [code, detail]] of Object.entries(fk)) {
    if (isPgError(error, PG.foreignKeyViolation, constraint))
      throw AppError.unprocessable(code, detail);
  }
  throw error;
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: CatalogRepository,
    private readonly pricing: PricingService,
    private readonly numbering: NumberingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private costsVisible(auth: OrgAuthContext) {
    return auth.permissions.has('catalog.cost.read');
  }

  async load(db: Db, auth: OrgAuthContext, productId: string): Promise<Product> {
    const product = await this.repository.getProduct(db, auth.organizationId, productId);
    if (!product) throw AppError.notFound('Product');
    const settings = await this.tenant.get(db, auth.organizationId);
    const variants = await this.repository.variants(db, auth.organizationId, productId);
    const ids = variants.map((v) => v.id);
    const [barcodes, prices, conversions, images] = await Promise.all([
      this.repository.barcodesFor(db, auth.organizationId, ids),
      this.repository.currentPrices(db, auth.organizationId, ids, businessToday(settings.timezone)),
      this.repository.conversions(db, auth.organizationId, productId),
      this.repository.images(db, auth.organizationId, productId),
    ]);
    return presentProduct(
      { product, variants, barcodes, prices, conversions, images },
      settings.currencyMinorUnits,
      this.costsVisible(auth),
    );
  }

  async list(
    auth: OrgAuthContext,
    filters: {
      status?: Status;
      q?: string;
      categoryId?: string;
      brandId?: string;
      barcode?: string;
      description?: string;
      retailPrice?: string;
    },
    page: PageRequest,
  ): Promise<ProductList> {
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    const { rows, total } = await this.repository.listProducts(
      this.uow.db,
      auth.organizationId,
      filters,
      businessToday(settings.timezone),
      page,
      settings.currencyMinorUnits,
    );
    return {
      items: rows.map((r) => ({
        id: r.product.id,
        name: r.product.name,
        productType: r.product.productType as ProductType,
        categoryId: r.product.categoryId,
        brandId: r.product.brandId,
        status: r.product.status as Status,
        defaultSku: r.defaultSku,
        variantCount: Number(r.variantCount),
        retailPrice: amountText(r.retailPrice, settings.currencyMinorUnits),
        primaryImageUrl: r.primaryImageId ? imageUrl(r.primaryImageId) : null,
      })),
      ...page,
      total,
    };
  }

  /** Flat index of all active variants for client-side lookup (one request, cached by clients). */
  async lookupIndex(auth: OrgAuthContext): Promise<ProductLookupIndex> {
    const LIMIT = 50_000;
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    const businessDate = businessToday(settings.timezone);
    const { variants, barcodes, conversions, prices } = await this.repository.lookupIndex(
      this.uow.db,
      auth.organizationId,
      businessDate,
      LIMIT,
    );
    const barcodesOf = new Map<string, { barcode: string; unitId: string | null }[]>();
    for (const b of barcodes) {
      const list = barcodesOf.get(b.variantId) ?? [];
      list.push({ barcode: b.barcode, unitId: b.unitId });
      barcodesOf.set(b.variantId, list);
    }
    const conversionsOf = new Map<string, { unitId: string; factor: string }[]>();
    for (const c of conversions) {
      const list = conversionsOf.get(c.productId) ?? [];
      list.push({ unitId: c.unitId, factor: qtyText(c.factor) as string });
      conversionsOf.set(c.productId, list);
    }
    const priceOf = new Map(prices.map((p) => [p.variantId, p.amount]));
    return {
      businessDate,
      truncated: variants.length > LIMIT,
      items: variants.slice(0, LIMIT).map((v) => ({
        productId: v.productId,
        productName: v.productName,
        alternateName: v.alternateName,
        description: v.description,
        productType: v.productType as ProductType,
        baseUnitId: v.baseUnitId,
        saleUnitId: v.saleUnitId,
        unitConversions: conversionsOf.get(v.productId) ?? [],
        variantId: v.variantId,
        variantName: v.variantName,
        sku: v.sku,
        barcodes: barcodesOf.get(v.variantId) ?? [],
        retailPrice: amountText(priceOf.get(v.variantId), settings.currencyMinorUnits),
      })),
    };
  }

  get(auth: OrgAuthContext, id: string) {
    return this.load(this.uow.db, auth, id);
  }

  /** Lot/expiry/service rules and unit coverage (spec §8.1). */
  private async validateRules(
    tx: Db,
    orgId: string,
    productId: string | null,
    p: Required<Pick<ProductInput, 'productType' | 'trackLots' | 'trackExpiry'>> & ProductInput,
  ) {
    if (p.trackExpiry && !p.trackLots)
      throw AppError.unprocessable(
        'EXPIRY_REQUIRES_LOTS',
        'Expiry tracking requires lot tracking.',
      );
    if (p.productType !== 'STOCK' && (p.trackLots || p.trackExpiry)) {
      throw AppError.unprocessable(
        'SERVICE_CANNOT_TRACK_LOTS',
        'Only stock products can track lots or expiry.',
      );
    }
    if (p.shelfLifeDays && !p.trackExpiry)
      throw AppError.unprocessable(
        'SHELF_LIFE_REQUIRES_EXPIRY',
        'Shelf life applies only to expiry-tracked products.',
      );
    const base = p.baseUnitId;
    const needing = [p.purchaseUnitId, p.saleUnitId].filter(
      (u): u is string => Boolean(u) && u !== base,
    );
    if (needing.length) {
      const conversions = productId ? await this.repository.conversions(tx, orgId, productId) : [];
      const missing = needing.filter((u) => !conversions.some((c) => c.unitId === u));
      if (missing.length) {
        throw AppError.unprocessable(
          'UNIT_CONVERSION_REQUIRED',
          'Purchase and sale units other than the base unit need a unit conversion.',
        );
      }
    }
  }

  private async nextSku(tx: TransactionContext, orgId: string) {
    let sku: string;
    do {
      sku = await this.numbering.next(tx, { orgId, documentType: 'SKU', prefix: 'P', periodKey: '-' });
    } while (await this.repository.lookup(tx, orgId, sku));
    return sku;
  }

  generateCode(auth: OrgAuthContext) {
    return this.uow.run(async (tx) => ({ sku: await this.nextSku(tx, auth.organizationId) }));
  }

  create(
    auth: OrgAuthContext,
    input: ProductInput & {
      name: string;
      productType: ProductType;
      baseUnitId: string;
      defaultVariant?: {
        sku?: string;
        name?: string;
        barcode?: string;
        referenceCost?: string;
        retailPrice?: string;
        mrp?: string;
        priceEffectiveFrom?: string;
      };
    },
  ): Promise<Product> {
    const dv = input.defaultVariant ?? {};
    if ((dv.retailPrice || dv.mrp) && !auth.permissions.has('catalog.price.manage')) {
      return Promise.reject(
        new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: catalog.price.manage',
        ),
      );
    }
    if (dv.referenceCost && !this.costsVisible(auth)) {
      return Promise.reject(
        new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: catalog.cost.read',
        ),
      );
    }
    return this.uow.run(async (tx) => {
      const rules = {
        ...input,
        trackLots: input.trackLots ?? false,
        trackExpiry: input.trackExpiry ?? false,
      };
      await this.validateRules(tx, auth.organizationId, null, rules);
      try {
        const { defaultVariant: _dv, ...fields } = input;
        const product = await this.repository.insertProduct(tx, {
          ...fields,
          orgId: auth.organizationId,
          name: input.name.trim(),
        });
        const variant = await this.repository.insertVariant(tx, {
          orgId: auth.organizationId,
          productId: product.id,
          sku: dv.sku ? normalizeSku(dv.sku) : await this.nextSku(tx, auth.organizationId),
          name: (dv.name ?? input.name).trim(),
          isDefault: true,
          referenceCost: dv.referenceCost ?? null,
          referenceCostChangedAt: dv.referenceCost ? new Date() : null,
        });
        if (dv.barcode) {
          await this.repository.insertBarcode(tx, {
            orgId: auth.organizationId,
            variantId: variant.id,
            barcode: normalizeBarcode(dv.barcode),
          });
        }
        const settings = await this.tenant.get(tx, auth.organizationId);
        const from = dv.priceEffectiveFrom ?? businessToday(settings.timezone);
        if (dv.retailPrice)
          await this.pricing.setPriceInTx(tx, auth, variant.id, {
            priceType: 'RETAIL',
            amount: dv.retailPrice,
            effectiveFrom: from,
            reason: 'Initial price',
          });
        if (dv.mrp)
          await this.pricing.setPriceInTx(tx, auth, variant.id, {
            priceType: 'MRP',
            amount: dv.mrp,
            effectiveFrom: from,
            reason: 'Initial price',
          });
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'product.created',
          entityType: 'product',
          entityId: product.id,
          correlationId: auth.requestId ?? null,
          after: { name: product.name, sku: variant.sku, productType: product.productType },
        });
        return this.load(tx, auth, product.id);
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapCatalogError(error);
      }
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: ProductInput & { version: number },
  ): Promise<Product> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getProduct(tx, auth.organizationId, id, true);
      if (!before) throw AppError.notFound('Product');
      const merged = {
        ...before,
        ...input,
        productType: before.productType as ProductType,
        baseUnitId: before.baseUnitId,
      } as Required<Pick<ProductInput, 'productType' | 'trackLots' | 'trackExpiry'>> & ProductInput;
      await this.validateRules(tx, auth.organizationId, id, merged);
      const { version, ...patch } = input;
      if (patch.name) patch.name = patch.name.trim();
      let row;
      try {
        row = await this.repository.updateProduct(tx, auth.organizationId, id, version, patch);
      } catch (error) {
        mapCatalogError(error);
      }
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'product.updated',
        entityType: 'product',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: before as unknown as Record<string, unknown>,
        after: row as unknown as Record<string, unknown>,
      });
      return this.load(tx, auth, id);
    });
  }

  replaceConversions(
    auth: OrgAuthContext,
    id: string,
    conversions: { unitId: string; factor: string }[],
  ): Promise<Product> {
    return this.uow.run(async (tx) => {
      const product = await this.repository.getProduct(tx, auth.organizationId, id, true);
      if (!product) throw AppError.notFound('Product');
      if (conversions.some((c) => c.unitId === product.baseUnitId)) {
        throw AppError.unprocessable(
          'INVALID_CONVERSION',
          'The base unit cannot have a conversion.',
        );
      }
      if (conversions.some((c) => Number(c.factor) <= 0))
        throw AppError.unprocessable('INVALID_CONVERSION', 'Factors must be greater than zero.');
      if (new Set(conversions.map((c) => c.unitId)).size !== conversions.length) {
        throw AppError.unprocessable('INVALID_CONVERSION', 'Each unit may appear once.');
      }
      try {
        await this.repository.replaceConversions(tx, auth.organizationId, id, conversions);
      } catch (error) {
        mapCatalogError(error);
      }
      await this.validateRules(tx, auth.organizationId, id, {
        ...product,
        productType: product.productType as ProductType,
      } as Required<Pick<ProductInput, 'productType' | 'trackLots' | 'trackExpiry'>> &
        ProductInput);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'product.units_changed',
        entityType: 'product',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: { conversions },
      });
      return this.load(tx, auth, id);
    });
  }

  createVariant(
    auth: OrgAuthContext,
    productId: string,
    input: {
      sku?: string;
      name: string;
      attributes?: Record<string, string>;
      referenceCost?: string;
      barcode?: string;
    },
  ): Promise<Product> {
    if (input.referenceCost && !this.costsVisible(auth)) {
      return Promise.reject(
        new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: catalog.cost.read',
        ),
      );
    }
    return this.uow.run(async (tx) => {
      const product = await this.repository.getProduct(tx, auth.organizationId, productId, true);
      if (!product) throw AppError.notFound('Product');
      try {
        const variant = await this.repository.insertVariant(tx, {
          orgId: auth.organizationId,
          productId,
          sku: input.sku ? normalizeSku(input.sku) : await this.nextSku(tx, auth.organizationId),
          name: input.name.trim(),
          attributes: input.attributes ?? {},
          referenceCost: input.referenceCost ?? null,
        });
        if (input.barcode) {
          await this.repository.insertBarcode(tx, {
            orgId: auth.organizationId,
            variantId: variant.id,
            barcode: normalizeBarcode(input.barcode),
          });
        }
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'product_variant.created',
          entityType: 'product_variant',
          entityId: variant.id,
          correlationId: auth.requestId ?? null,
          after: { productId, sku: variant.sku, name: variant.name },
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapCatalogError(error);
      }
      return this.load(tx, auth, productId);
    });
  }

  updateVariant(
    auth: OrgAuthContext,
    variantId: string,
    input: {
      name?: string;
      attributes?: Record<string, string>;
      referenceCost?: string | null;
      status?: Status;
      version: number;
    },
  ): Promise<Product> {
    if (input.referenceCost !== undefined && !this.costsVisible(auth)) {
      return Promise.reject(
        new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: catalog.cost.read',
        ),
      );
    }
    return this.uow.run(async (tx) => {
      const before = await this.repository.getVariant(tx, auth.organizationId, variantId, true);
      if (!before) throw AppError.notFound('Variant');
      if (input.status === 'INACTIVE' && before.isDefault) {
        throw AppError.unprocessable(
          'DEFAULT_VARIANT_REQUIRED',
          'The default variant cannot be deactivated; deactivate the product instead.',
        );
      }
      const { version, ...patch } = input;
      if (patch.name) patch.name = patch.name.trim();
      const costPatch =
        patch.referenceCost !== undefined && !sameAmount(patch.referenceCost, before.referenceCost)
          ? { referenceCostChangedAt: new Date() }
          : {};
      const row = await this.repository.updateVariant(
        tx,
        auth.organizationId,
        variantId,
        version,
        { ...patch, ...costPatch },
      );
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'product_variant.updated',
        entityType: 'product_variant',
        entityId: variantId,
        correlationId: auth.requestId ?? null,
        before: { name: before.name, status: before.status, referenceCost: before.referenceCost },
        after: { name: row.name, status: row.status, referenceCost: row.referenceCost },
      });
      return this.load(tx, auth, before.productId);
    });
  }

  addBarcode(
    auth: OrgAuthContext,
    variantId: string,
    input: { barcode: string; unitId?: string | null },
  ): Promise<ProductBarcode> {
    return this.uow.run(async (tx) => {
      const variant = await this.repository.getVariant(tx, auth.organizationId, variantId);
      if (!variant) throw AppError.notFound('Variant');
      if (input.unitId) {
        const product = await this.repository.getProduct(
          tx,
          auth.organizationId,
          variant.productId,
        );
        const factor =
          input.unitId === product?.baseUnitId
            ? '1'
            : await this.repository.conversionFactor(
                tx,
                auth.organizationId,
                variant.productId,
                input.unitId,
              );
        if (!factor)
          throw AppError.unprocessable(
            'UNIT_CONVERSION_REQUIRED',
            'Add a unit conversion before assigning a packaging barcode.',
          );
      }
      let row;
      try {
        row = await this.repository.insertBarcode(tx, {
          orgId: auth.organizationId,
          variantId,
          unitId: input.unitId ?? null,
          barcode: normalizeBarcode(input.barcode),
        });
      } catch (error) {
        mapCatalogError(error);
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'barcode.added',
        entityType: 'product_variant',
        entityId: variantId,
        correlationId: auth.requestId ?? null,
        after: { barcode: row.barcode, unitId: row.unitId },
      });
      return { id: row.id, variantId: row.variantId, barcode: row.barcode, unitId: row.unitId };
    });
  }

  removeBarcode(auth: OrgAuthContext, id: string): Promise<void> {
    return this.uow.run(async (tx) => {
      const removed = await this.repository.deleteBarcode(tx, auth.organizationId, id);
      if (!removed) throw AppError.notFound('Barcode');
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'barcode.removed',
        entityType: 'product_variant',
        entityId: removed.variantId,
        correlationId: auth.requestId ?? null,
        before: { barcode: removed.barcode },
      });
    });
  }

  /** Exact barcode then SKU match (indexed); returns today's retail price. */
  async lookup(auth: OrgAuthContext, code: string): Promise<BarcodeLookup> {
    const row = await this.repository.scan(this.uow.db, auth.organizationId, code.trim());
    if (!row) throw AppError.notFound('Barcode or SKU');
    const { precision, ...match } = row;
    return { ...match, retailPrice: amountText(match.retailPrice, precision) };
  }
}
