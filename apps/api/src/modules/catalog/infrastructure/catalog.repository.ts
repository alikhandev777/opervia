import { Injectable } from '@nestjs/common';
import type { BarcodeLookup } from '@erp/contracts';
import {
  brands,
  categories,
  priceListItems,
  priceLists,
  productBarcodes,
  productImages,
  productPrices,
  productUnitConversions,
  productVariants,
  products,
  units,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';
export type MasterKind = 'category' | 'brand' | 'unit';

const MASTER = { category: categories, brand: brands, unit: units } as const;

/** All catalog SQL (spec §5: repositories own SQL). Every query is organization-qualified. */
@Injectable()
export class CatalogRepository {
  // --- Masters --------------------------------------------------------------------------------
  async listMasters(
    db: Db,
    kind: MasterKind,
    orgId: string,
    status: Status | undefined,
    page: PageRequest,
  ) {
    const table = MASTER[kind];
    const where = and(eq(table.orgId, orgId), status ? eq(table.status, status) : undefined);
    const rows = await db
      .select()
      .from(table)
      .where(where)
      .orderBy(asc(table.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(table).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getMaster(db: Db, kind: MasterKind, orgId: string, id: string) {
    const table = MASTER[kind];
    const [row] = await db
      .select()
      .from(table)
      .where(and(eq(table.orgId, orgId), eq(table.id, id)));
    return row ?? null;
  }

  async insertMaster(tx: TransactionContext, kind: MasterKind, values: Record<string, unknown>) {
    const table = MASTER[kind];
    const [row] = await tx
      .insert(table)
      .values(values as never)
      .returning();
    return row!;
  }

  async updateMaster(
    tx: TransactionContext,
    kind: MasterKind,
    orgId: string,
    id: string,
    version: number,
    patch: Record<string, unknown>,
  ) {
    const table = MASTER[kind];
    const [row] = await tx
      .update(table)
      .set({ ...patch, updatedAt: new Date(), version: sql`${table.version} + 1` } as never)
      .where(and(eq(table.orgId, orgId), eq(table.id, id), eq(table.version, version)))
      .returning();
    return row ?? null;
  }

  async categoryAncestors(db: Db, orgId: string, id: string): Promise<string[]> {
    const result = await db.execute<{ id: string }>(sql`
      with recursive chain(id, parent_id, depth) as (
        select id, parent_id, 0 from categories where org_id = ${orgId} and id = ${id}
        union all
        select c.id, c.parent_id, ch.depth + 1 from categories c join chain ch on c.id = ch.parent_id
        where c.org_id = ${orgId} and ch.depth < 32
      ) select id from chain where depth > 0`);
    return result.rows.map((r) => r.id);
  }

  // --- Products ------------------------------------------------------------------------------
  async listProducts(
    db: Db,
    orgId: string,
    filters: {
      status?: Status;
      q?: string;
      categoryId?: string;
      brandId?: string;
      barcode?: string;
      description?: string;
      retailPrice?: string;
    },
    today: string,
    page: PageRequest,
    minorUnits: number,
  ) {
    const q = filters.q?.trim();
    const barcode = filters.barcode?.trim();
    const description = filters.description?.trim();
    const retailPrice = filters.retailPrice;
    // All predicates must match the SAME variant before product pagination.
    const barcodeText = (value: string) => sql`exists (select 1 from product_barcodes b
      where b.org_id = v.org_id and b.variant_id = v.id and b.barcode ilike ${likePattern(value, 'contains')})`;
    const exactBarcode = (value: string) => sql`exists (select 1 from product_barcodes b
      where b.org_id = v.org_id and b.variant_id = v.id and b.barcode = ${value})`;
    const textMatch = (
      value: string,
    ) => sql`(${products.name} ilike ${likePattern(value, 'contains')}
      or ${products.description} ilike ${likePattern(value, 'contains')}
      or ${products.alternateName} ilike ${likePattern(value, 'contains')}
      or v.name ilike ${likePattern(value, 'contains')})`;
    const priceMatch = (value: string) => sql`exists (select 1 from product_prices pp
      where pp.org_id = v.org_id and pp.variant_id = v.id and pp.price_type = 'RETAIL'
        and pp.effective_from <= ${today} and (pp.effective_to is null or pp.effective_to >= ${today})
        and round(pp.amount, ${minorUnits}::int) = ${value}::numeric)`;
    const queryPrice =
      q && /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/.test(q) ? priceMatch(q) : sql`false`;
    const columnMatch = sql`(${barcode ? sql`(${barcodeText(barcode)} or v.sku ilike ${likePattern(barcode, 'contains')})` : sql`true`})
      and (${description ? textMatch(description) : sql`true`})
      and (${retailPrice ? priceMatch(retailPrice) : sql`true`})`;
    const generalMatch = q
      ? sql`(${barcodeText(q)} or v.sku ilike ${likePattern(q, 'contains')}
      or ${textMatch(q)} or ${queryPrice})`
      : sql`true`;
    const variantMatch = (condition: ReturnType<typeof sql>) => sql`exists (
      select 1 from product_variants v
      where v.org_id = ${orgId} and v.product_id = ${products.id}
        and (${filters.status === 'ACTIVE' ? sql`v.status = 'ACTIVE'` : sql`true`})
        and (${columnMatch}) and (${generalMatch}) and (${condition})
    )`;
    const where = and(
      eq(products.orgId, orgId),
      filters.status ? eq(products.status, filters.status) : undefined,
      filters.categoryId ? eq(products.categoryId, filters.categoryId) : undefined,
      filters.brandId ? eq(products.brandId, filters.brandId) : undefined,
      q || barcode || description || retailPrice ? variantMatch(sql`true`) : undefined,
    );
    const ranked = q || barcode;
    const relevance = ranked
      ? sql`case
      when ${variantMatch(exactBarcode(ranked))} then 0
      when ${variantMatch(sql`lower(v.sku) = lower(${ranked})`)} then 1
      when lower(${products.name}) = lower(${ranked}) then 2
      when ${variantMatch(sql`v.sku ilike ${likePattern(ranked, 'prefix')} or ${products.name} ilike ${likePattern(ranked, 'prefix')}`)} then 3
      when ${variantMatch(sql`${barcodeText(ranked)} or v.sku ilike ${likePattern(ranked, 'contains')}`)} then 4
      when ${variantMatch(textMatch(ranked))} then 5
      else 6 end`
      : sql`0 + 0`;
    const rows = await db
      .select({
        product: products,
        defaultSku: sql<
          string | null
        >`(select v.sku from product_variants v where v.org_id = "products"."org_id" and v.product_id = "products"."id" and v.is_default)`,
        variantCount: sql<number>`(select count(*)::int from product_variants v where v.org_id = "products"."org_id" and v.product_id = "products"."id")`,
        retailPrice: sql<
          string | null
        >`(select p.amount::text from product_variants v join product_prices p on p.org_id = v.org_id and p.variant_id = v.id
            where v.org_id = "products"."org_id" and v.product_id = "products"."id" and v.is_default and p.price_type = 'RETAIL'
            and p.effective_from <= ${today} and (p.effective_to is null or p.effective_to >= ${today}) limit 1)`,
        primaryImageId: sql<
          string | null
        >`(select i.id from product_images i where i.org_id = "products"."org_id" and i.product_id = "products"."id"
            and i.status = 'ACTIVE' order by i.is_primary desc, i.sort_order, i.created_at limit 1)`,
      })
      .from(products)
      .where(where)
      .orderBy(relevance, asc(products.name), asc(products.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(products).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getProduct(db: Db, orgId: string, id: string, lock = false) {
    const query = db
      .select()
      .from(products)
      .where(and(eq(products.orgId, orgId), eq(products.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  async insertProduct(tx: TransactionContext, values: typeof products.$inferInsert) {
    const [row] = await tx.insert(products).values(values).returning();
    return row!;
  }

  async updateProduct(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof products.$inferInsert>,
  ) {
    const [row] = await tx
      .update(products)
      .set({ ...patch, updatedAt: new Date(), version: sql`${products.version} + 1` })
      .where(and(eq(products.orgId, orgId), eq(products.id, id), eq(products.version, version)))
      .returning();
    return row ?? null;
  }

  variants(db: Db, orgId: string, productId: string) {
    return db
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.orgId, orgId), eq(productVariants.productId, productId)))
      .orderBy(desc(productVariants.isDefault), asc(productVariants.sku));
  }

  async getVariant(db: Db, orgId: string, id: string, lock = false) {
    const query = db
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.orgId, orgId), eq(productVariants.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  async insertVariant(tx: TransactionContext, values: typeof productVariants.$inferInsert) {
    const [row] = await tx.insert(productVariants).values(values).returning();
    return row!;
  }

  async updateVariant(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof productVariants.$inferInsert>,
  ) {
    const [row] = await tx
      .update(productVariants)
      .set({ ...patch, updatedAt: new Date(), version: sql`${productVariants.version} + 1` })
      .where(
        and(
          eq(productVariants.orgId, orgId),
          eq(productVariants.id, id),
          eq(productVariants.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }

  barcodesFor(db: Db, orgId: string, variantIds: string[]) {
    if (!variantIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(productBarcodes)
      .where(and(eq(productBarcodes.orgId, orgId), inArray(productBarcodes.variantId, variantIds)))
      .orderBy(asc(productBarcodes.createdAt));
  }

  async insertBarcode(tx: TransactionContext, values: typeof productBarcodes.$inferInsert) {
    const [row] = await tx.insert(productBarcodes).values(values).returning();
    return row!;
  }

  async deleteBarcode(tx: TransactionContext, orgId: string, id: string) {
    const rows = await tx
      .delete(productBarcodes)
      .where(and(eq(productBarcodes.orgId, orgId), eq(productBarcodes.id, id)))
      .returning({
        id: productBarcodes.id,
        variantId: productBarcodes.variantId,
        barcode: productBarcodes.barcode,
      });
    return rows[0] ?? null;
  }

  conversions(db: Db, orgId: string, productId: string) {
    return db
      .select({
        unitId: productUnitConversions.unitId,
        unitCode: units.code,
        factor: productUnitConversions.factor,
      })
      .from(productUnitConversions)
      .innerJoin(
        units,
        and(
          eq(units.orgId, productUnitConversions.orgId),
          eq(units.id, productUnitConversions.unitId),
        ),
      )
      .where(
        and(
          eq(productUnitConversions.orgId, orgId),
          eq(productUnitConversions.productId, productId),
        ),
      )
      .orderBy(asc(units.code));
  }

  async replaceConversions(
    tx: TransactionContext,
    orgId: string,
    productId: string,
    rows: { unitId: string; factor: string }[],
  ) {
    await tx
      .delete(productUnitConversions)
      .where(
        and(
          eq(productUnitConversions.orgId, orgId),
          eq(productUnitConversions.productId, productId),
        ),
      );
    if (rows.length) {
      await tx
        .insert(productUnitConversions)
        .values(rows.map((r) => ({ orgId, productId, unitId: r.unitId, factor: r.factor })));
    }
  }

  // --- Lookup ------------------------------------------------------------------------------
  async scan(db: Db, orgId: string, code: string) {
    // Resolve the unit, organization-local price date and price in one database snapshot.
    const result = await db.execute<
      BarcodeLookup & Record<string, unknown> & { precision: number }
    >(sql`
      with candidate as (
        select variant_id, unit_id, 0 as priority from product_barcodes where org_id=${orgId} and barcode=${code}
        union all
        select id, null::uuid, 1 from product_variants where org_id=${orgId} and sku=${code.toUpperCase()}
        order by priority limit 1
      )
      select ${code}::text as code, case when c.priority=0 then 'BARCODE' else 'SKU' end as "matchedBy",
        p.id as "productId", p.name as "productName", p.product_type as "productType",
        p.track_lots as "trackLots", p.track_expiry as "trackExpiry", p.sale_tax_group_id as "saleTaxGroupId",
        v.id as "variantId", v.sku, v.name as "variantName", c.unit_id as "unitId",
        trim_scale(case when c.unit_id=p.base_unit_id then 1 else coalesce(u.factor,1) end)::text as "unitFactor",
        price.amount::text as "retailPrice", s.currency_minor_units as precision
      from candidate c join product_variants v on v.id=c.variant_id and v.org_id=${orgId}
      join products p on p.org_id=v.org_id and p.id=v.product_id
      join organizations o on o.id=p.org_id join organization_settings s on s.org_id=o.id
      left join product_unit_conversions u on u.org_id=p.org_id and u.product_id=p.id and u.unit_id=c.unit_id
      left join product_prices price on price.org_id=v.org_id and price.variant_id=v.id and price.price_type='RETAIL'
        and (current_timestamp at time zone o.timezone)::date between price.effective_from and coalesce(price.effective_to,'infinity'::date)
      where p.status = 'ACTIVE' and v.status = 'ACTIVE'
    `);
    return result.rows[0];
  }

  async lookup(db: Db, orgId: string, code: string) {
    const byBarcode = await db
      .select({ variant: productVariants, product: products, unitId: productBarcodes.unitId })
      .from(productBarcodes)
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, productBarcodes.orgId),
          eq(productVariants.id, productBarcodes.variantId),
        ),
      )
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(and(eq(productBarcodes.orgId, orgId), eq(productBarcodes.barcode, code)));
    if (byBarcode[0]) return { ...byBarcode[0], matchedBy: 'BARCODE' as const };
    const bySku = await db
      .select({ variant: productVariants, product: products })
      .from(productVariants)
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(and(eq(productVariants.orgId, orgId), eq(productVariants.sku, code.toUpperCase())));
    return bySku[0] ? { ...bySku[0], unitId: null, matchedBy: 'SKU' as const } : null;
  }

  async conversionFactor(
    db: Db,
    orgId: string,
    productId: string,
    unitId: string,
  ): Promise<string | null> {
    const [row] = await db
      .select({ factor: productUnitConversions.factor })
      .from(productUnitConversions)
      .where(
        and(
          eq(productUnitConversions.orgId, orgId),
          eq(productUnitConversions.productId, productId),
          eq(productUnitConversions.unitId, unitId),
        ),
      );
    return row?.factor ?? null;
  }

  // --- Prices -------------------------------------------------------------------------------
  /** Prices effective on `date` for the given variants. */
  currentPrices(db: Db, orgId: string, variantIds: string[], date: string) {
    if (!variantIds.length) return Promise.resolve([]);
    return db
      .select({
        variantId: productPrices.variantId,
        priceType: productPrices.priceType,
        amount: productPrices.amount,
      })
      .from(productPrices)
      .where(
        and(
          eq(productPrices.orgId, orgId),
          inArray(productPrices.variantId, variantIds),
          lte(productPrices.effectiveFrom, date),
          or(isNull(productPrices.effectiveTo), gte(productPrices.effectiveTo, date)),
        ),
      );
  }

  priceHistory(db: Db, orgId: string, variantId: string) {
    return db
      .select()
      .from(productPrices)
      .where(and(eq(productPrices.orgId, orgId), eq(productPrices.variantId, variantId)))
      .orderBy(desc(productPrices.effectiveFrom), asc(productPrices.priceType));
  }

  /** The open-ended (current or future) record of a price type, locked. */
  async openPrice(tx: TransactionContext, orgId: string, variantId: string, priceType: string) {
    const [row] = await tx
      .select()
      .from(productPrices)
      .where(
        and(
          eq(productPrices.orgId, orgId),
          eq(productPrices.variantId, variantId),
          eq(productPrices.priceType, priceType),
          isNull(productPrices.effectiveTo),
        ),
      )
      .for('update');
    return row ?? null;
  }

  async closePrice(tx: TransactionContext, id: string, effectiveTo: string) {
    await tx.update(productPrices).set({ effectiveTo }).where(eq(productPrices.id, id));
  }

  async insertPrice(tx: TransactionContext, values: typeof productPrices.$inferInsert) {
    const [row] = await tx.insert(productPrices).values(values).returning();
    return row!;
  }

  // --- Price lists --------------------------------------------------------------------------
  async listPriceLists(db: Db, orgId: string, status: Status | undefined, page: PageRequest) {
    const where = and(
      eq(priceLists.orgId, orgId),
      status ? eq(priceLists.status, status) : undefined,
    );
    const rows = await db
      .select()
      .from(priceLists)
      .where(where)
      .orderBy(asc(priceLists.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(priceLists).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getPriceList(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(priceLists)
      .where(and(eq(priceLists.orgId, orgId), eq(priceLists.id, id)));
    return row ?? null;
  }

  async insertPriceList(tx: TransactionContext, values: typeof priceLists.$inferInsert) {
    const [row] = await tx.insert(priceLists).values(values).returning();
    return row!;
  }

  async listPriceListItems(db: Db, orgId: string, priceListId: string, page: PageRequest) {
    const where = and(eq(priceListItems.orgId, orgId), eq(priceListItems.priceListId, priceListId));
    const rows = await db
      .select({ item: priceListItems, sku: productVariants.sku, variantName: productVariants.name })
      .from(priceListItems)
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, priceListItems.orgId),
          eq(productVariants.id, priceListItems.variantId),
        ),
      )
      .where(where)
      .orderBy(asc(productVariants.sku), desc(priceListItems.effectiveFrom))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(priceListItems).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async openPriceListItem(
    tx: TransactionContext,
    orgId: string,
    priceListId: string,
    variantId: string,
  ) {
    const [row] = await tx
      .select()
      .from(priceListItems)
      .where(
        and(
          eq(priceListItems.orgId, orgId),
          eq(priceListItems.priceListId, priceListId),
          eq(priceListItems.variantId, variantId),
          isNull(priceListItems.effectiveTo),
        ),
      )
      .for('update');
    return row ?? null;
  }

  async closePriceListItem(tx: TransactionContext, id: string, effectiveTo: string) {
    await tx.update(priceListItems).set({ effectiveTo }).where(eq(priceListItems.id, id));
  }

  async insertPriceListItem(tx: TransactionContext, values: typeof priceListItems.$inferInsert) {
    const [row] = await tx.insert(priceListItems).values(values).returning();
    return row!;
  }

  // --- Images -------------------------------------------------------------------------------
  images(db: Db, orgId: string, productId: string) {
    return db
      .select()
      .from(productImages)
      .where(
        and(
          eq(productImages.orgId, orgId),
          eq(productImages.productId, productId),
          eq(productImages.status, 'ACTIVE'),
        ),
      )
      .orderBy(
        desc(productImages.isPrimary),
        asc(productImages.sortOrder),
        asc(productImages.createdAt),
      );
  }

  async getImage(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(productImages)
      .where(
        and(
          eq(productImages.orgId, orgId),
          eq(productImages.id, id),
          eq(productImages.status, 'ACTIVE'),
        ),
      );
    return row ?? null;
  }

  async clearPrimary(tx: TransactionContext, orgId: string, productId: string) {
    await tx
      .update(productImages)
      .set({ isPrimary: false })
      .where(
        and(
          eq(productImages.orgId, orgId),
          eq(productImages.productId, productId),
          eq(productImages.isPrimary, true),
        ),
      );
  }

  async insertImage(tx: TransactionContext, values: typeof productImages.$inferInsert) {
    const [row] = await tx.insert(productImages).values(values).returning();
    return row!;
  }

  async updateImage(
    tx: TransactionContext,
    orgId: string,
    id: string,
    patch: Partial<typeof productImages.$inferInsert>,
  ) {
    const [row] = await tx
      .update(productImages)
      .set(patch)
      .where(
        and(
          eq(productImages.orgId, orgId),
          eq(productImages.id, id),
          eq(productImages.status, 'ACTIVE'),
        ),
      )
      .returning();
    return row ?? null;
  }

  // --- Tax integration (read-only, for the tax module) ----------------------------------------
  async variantTaxContext(db: Db, orgId: string, variantIds: string[], date: string) {
    if (!variantIds.length) return [];
    const rows = await db
      .select({
        variantId: productVariants.id,
        saleTaxGroupId: products.saleTaxGroupId,
        purchaseTaxGroupId: products.purchaseTaxGroupId,
      })
      .from(productVariants)
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(and(eq(productVariants.orgId, orgId), inArray(productVariants.id, variantIds)));
    const prices = await this.currentPrices(db, orgId, variantIds, date);
    return rows.map((r) => ({
      ...r,
      taxReferenceRetail:
        prices.find((p) => p.variantId === r.variantId && p.priceType === 'TAX_REFERENCE_RETAIL')
          ?.amount ?? null,
      referenceCost:
        prices.find((p) => p.variantId === r.variantId && p.priceType === 'REFERENCE_COST')
          ?.amount ?? null,
    }));
  }

  // --- Stock/purchasing integration (read-only + last purchase cost) ---------------------------
  /** Product facts the inventory and purchasing engines need per variant. */
  async stockItemInfo(db: Db, orgId: string, variantIds: string[]) {
    if (!variantIds.length) return [];
    return db
      .select({
        variantId: productVariants.id,
        sku: productVariants.sku,
        variantName: productVariants.name,
        variantStatus: productVariants.status,
        productId: products.id,
        productName: products.name,
        productType: products.productType,
        productStatus: products.status,
        trackLots: products.trackLots,
        trackExpiry: products.trackExpiry,
        baseUnitId: products.baseUnitId,
        purchaseUnitId: products.purchaseUnitId,
        purchaseTaxGroupId: products.purchaseTaxGroupId,
        saleUnitId: products.saleUnitId,
        saleTaxGroupId: products.saleTaxGroupId,
        reorderLevel: products.reorderLevel,
      })
      .from(productVariants)
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(and(eq(productVariants.orgId, orgId), inArray(productVariants.id, variantIds)));
  }

  /** Base units per `unitId` for a product ('1' for the base unit, null when no conversion). */
  async unitFactor(
    db: Db,
    orgId: string,
    productId: string,
    baseUnitId: string,
    unitId: string,
  ): Promise<string | null> {
    if (unitId === baseUnitId) return '1';
    return this.conversionFactor(db, orgId, productId, unitId);
  }

  /** Scoped quantity rules for sale units and their base units. */
  async saleUnits(db: Db, orgId: string, unitIds: string[]) {
    if (!unitIds.length)
      return new Map<string, { code: string; decimals: number; status: string }>();
    const rows = await db
      .select({ id: units.id, code: units.code, decimals: units.decimals, status: units.status })
      .from(units)
      .where(and(eq(units.orgId, orgId), inArray(units.id, unitIds)));
    return new Map(rows.map(({ id, ...unit }) => [id, unit]));
  }

  async unitCodes(db: Db, orgId: string, unitIds: string[]) {
    if (!unitIds.length) return new Map<string, string>();
    const rows = await db
      .select({ id: units.id, code: units.code })
      .from(units)
      .where(and(eq(units.orgId, orgId), inArray(units.id, unitIds)));
    return new Map(rows.map((r) => [r.id, r.code]));
  }

  async setLastPurchaseCost(
    tx: TransactionContext,
    orgId: string,
    variantId: string,
    unitCost: string,
  ) {
    await tx
      .update(productVariants)
      .set({ lastPurchaseCost: unitCost, updatedAt: new Date() })
      .where(and(eq(productVariants.orgId, orgId), eq(productVariants.id, variantId)));
  }

  /** Price-list prices effective on `date` (per base unit). */
  async priceListPrices(
    db: Db,
    orgId: string,
    priceListId: string,
    variantIds: string[],
    date: string,
  ) {
    if (!variantIds.length) return new Map<string, string>();
    const rows = await db
      .select({ variantId: priceListItems.variantId, price: priceListItems.price })
      .from(priceListItems)
      .where(
        and(
          eq(priceListItems.orgId, orgId),
          eq(priceListItems.priceListId, priceListId),
          inArray(priceListItems.variantId, variantIds),
          lte(priceListItems.effectiveFrom, date),
          or(isNull(priceListItems.effectiveTo), gte(priceListItems.effectiveTo, date)),
        ),
      );
    return new Map(rows.map((r) => [r.variantId, r.price]));
  }
}
