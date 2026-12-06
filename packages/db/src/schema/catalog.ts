import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { users } from './identity.ts';
import { organizations } from './organization.ts';
import { vendorProfiles } from './parties.ts';
import { taxGroups } from './tax.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const amount = (name: string) => numeric(name, { precision: 20, scale: 6 });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());
const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' });
const common = () => ({
  status: text('status').notNull().default('ACTIVE'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});
const CODE = `'^[A-Z0-9][A-Z0-9_.-]{0,31}$'`;

export const categories = pgTable(
  'categories',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id'),
    ...common(),
  },
  (t) => [
    unique('categories_org_id_uq').on(t.orgId, t.id),
    unique('categories_org_code_uq').on(t.orgId, t.code),
    foreignKey({
      name: 'categories_parent_fk',
      columns: [t.orgId, t.parentId],
      foreignColumns: [t.orgId, t.id],
    }).onDelete('restrict'),
    check('categories_code_chk', sql.raw(`code ~ ${CODE}`)),
    check('categories_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('categories_parent_chk', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  ],
);

export const brands = pgTable(
  'brands',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    ...common(),
  },
  (t) => [
    unique('brands_org_id_uq').on(t.orgId, t.id),
    unique('brands_org_code_uq').on(t.orgId, t.code),
    check('brands_code_chk', sql.raw(`code ~ ${CODE}`)),
    check('brands_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

/** Units of measure. `decimals` = allowed fraction digits for quantities (0 = whole units). */
export const units = pgTable(
  'units',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    decimals: integer('decimals').notNull().default(0),
    ...common(),
  },
  (t) => [
    unique('units_org_id_uq').on(t.orgId, t.id),
    unique('units_org_code_uq').on(t.orgId, t.code),
    check('units_code_chk', sql.raw(`code ~ ${CODE}`)),
    check('units_decimals_chk', sql`${t.decimals} between 0 and 6`),
    check('units_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

/**
 * Product master (spec §8.1). Every stock movement references a variant, so each product always
 * has at least one variant (a simple product gets one default variant). Lot/expiry tracking flags
 * are independent; expiry requires lots; services never track lots or stock.
 */
export const products = pgTable(
  'products',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    alternateName: text('alternate_name'),
    hsCode: text('hs_code'),
    vendorId: uuid('vendor_id'),
    description: text('description'),
    productType: text('product_type').notNull().default('STOCK'),
    categoryId: uuid('category_id'),
    brandId: uuid('brand_id'),
    baseUnitId: uuid('base_unit_id').notNull(),
    purchaseUnitId: uuid('purchase_unit_id'),
    saleUnitId: uuid('sale_unit_id'),
    saleTaxGroupId: uuid('sale_tax_group_id'),
    purchaseTaxGroupId: uuid('purchase_tax_group_id'),
    /** Purchase-tax base: COST = the line's cost (transaction net); SALE_PRICE = qty × current sales price. */
    taxBasis: text('tax_basis').notNull().default('COST'),
    trackLots: boolean('track_lots').notNull().default(false),
    trackExpiry: boolean('track_expiry').notNull().default(false),
    shelfLifeDays: integer('shelf_life_days'),
    reorderLevel: amount('reorder_level'),
    reorderQuantity: amount('reorder_quantity'),
    minStock: amount('min_stock'),
    commissionEligible: boolean('commission_eligible').notNull().default(true),
    ...common(),
  },
  (t) => [
    foreignKey({
      name: 'products_vendor_fk',
      columns: [t.orgId, t.vendorId],
      foreignColumns: [vendorProfiles.orgId, vendorProfiles.partyId],
    }).onDelete('restrict'),
    check('products_hs_code_chk', sql`${t.hsCode} is null or length(btrim(${t.hsCode})) between 1 and 32`),
    check('products_tax_basis_chk', sql`${t.taxBasis} in ('COST', 'SALE_PRICE')`),
    unique('products_org_id_uq').on(t.orgId, t.id),
    index('products_org_name_idx').on(t.orgId, t.name),
    foreignKey({
      name: 'products_category_fk',
      columns: [t.orgId, t.categoryId],
      foreignColumns: [categories.orgId, categories.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_brand_fk',
      columns: [t.orgId, t.brandId],
      foreignColumns: [brands.orgId, brands.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_base_unit_fk',
      columns: [t.orgId, t.baseUnitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_purchase_unit_fk',
      columns: [t.orgId, t.purchaseUnitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_sale_unit_fk',
      columns: [t.orgId, t.saleUnitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_sale_tax_fk',
      columns: [t.orgId, t.saleTaxGroupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'products_purchase_tax_fk',
      columns: [t.orgId, t.purchaseTaxGroupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('restrict'),
    check('products_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('products_type_chk', sql`${t.productType} in ('STOCK', 'SERVICE', 'NON_STOCK')`),
    check('products_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('products_expiry_needs_lots_chk', sql`not ${t.trackExpiry} or ${t.trackLots}`),
    check(
      'products_service_no_lots_chk',
      sql`${t.productType} = 'STOCK' or (not ${t.trackLots} and not ${t.trackExpiry})`,
    ),
    check('products_shelf_life_chk', sql`${t.shelfLifeDays} is null or ${t.shelfLifeDays} > 0`),
    check(
      'products_quantities_chk',
      sql`coalesce(${t.reorderLevel}, 0) >= 0 and coalesce(${t.reorderQuantity}, 0) >= 0 and coalesce(${t.minStock}, 0) >= 0`,
    ),
  ],
);

/**
 * Sellable/stockable variant. SKU unique per organization. Costs are restricted fields
 * (catalog.cost.read). `last_purchase_cost` is written by purchasing; `reference_cost` is the
 * configured estimate. Neither is the authoritative weighted-average inventory cost.
 */
export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    orgId: orgRef(),
    productId: uuid('product_id').notNull(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    attributes: jsonb('attributes').$type<Record<string, string>>().notNull().default({}),
    isDefault: boolean('is_default').notNull().default(false),
    referenceCost: amount('reference_cost'),
    lastPurchaseCost: amount('last_purchase_cost'),
    /** When reference_cost last changed (set by the product editor and the price sheet). */
    referenceCostChangedAt: ts('reference_cost_changed_at'),
    ...common(),
  },
  (t) => [
    unique('product_variants_org_id_uq').on(t.orgId, t.id),
    unique('product_variants_org_sku_uq').on(t.orgId, t.sku),
    uniqueIndex('product_variants_one_default_uq')
      .on(t.productId)
      .where(sql`${t.isDefault}`),
    foreignKey({
      name: 'product_variants_product_fk',
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete('restrict'),
    check('product_variants_sku_chk', sql`${t.sku} ~ '^[A-Z0-9][A-Z0-9_./-]{0,47}$'`),
    check('product_variants_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('product_variants_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check(
      'product_variants_costs_chk',
      sql`coalesce(${t.referenceCost}, 0) >= 0 and coalesce(${t.lastPurchaseCost}, 0) >= 0`,
    ),
  ],
);

/** Packaging/alternate units: 1 unit = factor × base unit (e.g. BOX = 12 PCS). */
export const productUnitConversions = pgTable(
  'product_unit_conversions',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    productId: uuid('product_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    factor: amount('factor').notNull(),
  },
  (t) => [
    unique('product_unit_conversions_uq').on(t.orgId, t.productId, t.unitId),
    foreignKey({
      name: 'product_unit_conversions_product_fk',
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'product_unit_conversions_unit_fk',
      columns: [t.orgId, t.unitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    check('product_unit_conversions_factor_chk', sql`${t.factor} > 0`),
  ],
);

/** Barcodes identify a variant and optionally a packaging unit; unique per organization. */
export const productBarcodes = pgTable(
  'product_barcodes',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    unitId: uuid('unit_id'),
    barcode: text('barcode').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('product_barcodes_org_code_uq').on(t.orgId, t.barcode),
    index('product_barcodes_variant_idx').on(t.orgId, t.variantId),
    foreignKey({
      name: 'product_barcodes_variant_fk',
      columns: [t.orgId, t.variantId],
      foreignColumns: [productVariants.orgId, productVariants.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'product_barcodes_unit_fk',
      columns: [t.orgId, t.unitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    check('product_barcodes_code_chk', sql`${t.barcode} ~ '^[A-Za-z0-9-]{4,64}$'`),
  ],
);

/** Image metadata. Bytes live in object storage; only the key is stored here (spec §8.1). */
export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    productId: uuid('product_id').notNull(),
    variantId: uuid('variant_id'),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    altText: text('alt_text'),
    isPrimary: boolean('is_primary').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    status: text('status').notNull().default('ACTIVE'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('product_images_org_id_uq').on(t.orgId, t.id),
    unique('product_images_storage_key_uq').on(t.storageKey),
    uniqueIndex('product_images_one_primary_uq')
      .on(t.productId)
      .where(sql`${t.isPrimary} and ${t.status} = 'ACTIVE'`),
    foreignKey({
      name: 'product_images_product_fk',
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'product_images_variant_fk',
      columns: [t.orgId, t.variantId],
      foreignColumns: [productVariants.orgId, productVariants.id],
    }).onDelete('restrict'),
    check(
      'product_images_type_chk',
      sql`${t.contentType} in ('image/png', 'image/jpeg', 'image/webp')`,
    ),
    check('product_images_size_chk', sql`${t.byteSize} > 0 and ${t.byteSize} <= 5242880`),
    check('product_images_status_chk', sql`${t.status} in ('ACTIVE', 'REMOVED')`),
  ],
);

/**
 * Effective-dated variant prices (spec §8.1). Types: RETAIL (default selling price), MIN_SALE,
 * MRP (printed maximum retail price, display), TAX_REFERENCE_RETAIL (tax-exclusive reference
 * retail value for REFERENCE_RETAIL taxes), REFERENCE_COST (for REFERENCE_COST taxes).
 * No overlapping periods per variant/type (exclusion constraint in migration).
 */
export const productPrices = pgTable(
  'product_prices',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    priceType: text('price_type').notNull(),
    amount: amount('amount').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    reason: text('reason'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('product_prices_lookup_idx').on(t.orgId, t.variantId, t.priceType, t.effectiveFrom),
    foreignKey({
      name: 'product_prices_variant_fk',
      columns: [t.orgId, t.variantId],
      foreignColumns: [productVariants.orgId, productVariants.id],
    }).onDelete('restrict'),
    check(
      'product_prices_type_chk',
      sql`${t.priceType} in ('RETAIL', 'MIN_SALE', 'MRP', 'TAX_REFERENCE_RETAIL', 'REFERENCE_COST')`,
    ),
    check('product_prices_amount_chk', sql`${t.amount} >= 0`),
    check(
      'product_prices_dates_chk',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
  ],
);

export const priceLists = pgTable(
  'price_lists',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    ...common(),
  },
  (t) => [
    unique('price_lists_org_id_uq').on(t.orgId, t.id),
    unique('price_lists_org_code_uq').on(t.orgId, t.code),
    check('price_lists_code_chk', sql.raw(`code ~ ${CODE}`)),
    check('price_lists_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

export const priceListItems = pgTable(
  'price_list_items',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    priceListId: uuid('price_list_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    price: amount('price').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('price_list_items_lookup_idx').on(t.orgId, t.priceListId, t.variantId, t.effectiveFrom),
    foreignKey({
      name: 'price_list_items_list_fk',
      columns: [t.orgId, t.priceListId],
      foreignColumns: [priceLists.orgId, priceLists.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'price_list_items_variant_fk',
      columns: [t.orgId, t.variantId],
      foreignColumns: [productVariants.orgId, productVariants.id],
    }).onDelete('restrict'),
    check('price_list_items_price_chk', sql`${t.price} >= 0`),
    check(
      'price_list_items_dates_chk',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
  ],
);

export type ProductRow = typeof products.$inferSelect;
export type ProductVariantRow = typeof productVariants.$inferSelect;
export type ProductImageRow = typeof productImages.$inferSelect;
export type CategoryRow = typeof categories.$inferSelect;
export type BrandRow = typeof brands.$inferSelect;
export type UnitRow = typeof units.$inferSelect;

export const catalogDiscounts = pgTable(
  'catalog_discounts',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    version: integer('version').notNull().default(1),
    deletedAt: ts('deleted_at'),
    selectedBrandIds: uuid('selected_brand_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    selectedProductIds: uuid('selected_product_ids').array(),
    categoryId: uuid('category_id'),
    discountType: text('discount_type').$type<'FIXED' | 'PERCENTAGE'>().notNull(),
    value: amount('value').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'catalog_discounts_category_fk',
      columns: [t.orgId, t.categoryId],
      foreignColumns: [categories.orgId, categories.id],
    }).onDelete('restrict'),
    unique('catalog_discounts_org_period_uq').on(t.orgId, t.id, t.startDate, t.endDate),
    unique('catalog_discounts_org_id_uq').on(t.orgId, t.id),
    check('catalog_discounts_dates_chk', sql`${t.startDate} <= ${t.endDate}`),
    check('catalog_discounts_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check(
      'catalog_discounts_value_chk',
      sql`${t.value} > 0 and
    (${t.discountType} = 'FIXED' or (${t.discountType} = 'PERCENTAGE' and ${t.value} <= 100))`,
    ),
  ],
);

// The migration adds a GiST exclusion constraint on each product's inclusive date range.
export const catalogDiscountProducts = pgTable(
  'catalog_discount_products',
  {
    orgId: uuid('org_id').notNull(),
    discountId: uuid('discount_id').notNull(),
    productId: uuid('product_id').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
  },
  (t) => [
    unique('catalog_discount_products_uq').on(t.orgId, t.discountId, t.productId),
    foreignKey({
      name: 'catalog_discount_products_schedule_fk',
      columns: [t.orgId, t.discountId, t.startDate, t.endDate],
      foreignColumns: [
        catalogDiscounts.orgId,
        catalogDiscounts.id,
        catalogDiscounts.startDate,
        catalogDiscounts.endDate,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_discount_products_product_fk',
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete('restrict'),
  ],
);
