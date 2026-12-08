import { Injectable } from '@nestjs/common';
import {
  inventoryLots,
  productVariants,
  products,
  stockBalances,
  stockMovements,
  valuationBalances,
  warehouses,
  type Database,
  type TransactionContext,
} from '@erp/db';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  max,
  or,
  sql,
} from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

/** Persistence of the stock ledger and balances. Only InventoryEngine writes through it. */
@Injectable()
export class InventoryRepository {
  async warehouse(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.orgId, orgId), eq(warehouses.id, id)));
    return row ?? null;
  }

  async warehouseCodes(db: Db, orgId: string, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await db
      .select({ id: warehouses.id, code: warehouses.code })
      .from(warehouses)
      .where(and(eq(warehouses.orgId, orgId), inArray(warehouses.id, ids)));
    return new Map(rows.map((r) => [r.id, r.code]));
  }

  // --- Lots -------------------------------------------------------------------------------------
  /** Find-or-create a lot by number (unique per variant). */
  async ensureLot(
    tx: TransactionContext,
    orgId: string,
    values: {
      variantId: string;
      lotNumber: string;
      expiryDate: string | null;
      manufactureDate: string | null;
      receivedDate: string;
    },
  ) {
    await tx
      .insert(inventoryLots)
      .values({ orgId, ...values })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(inventoryLots)
      .where(
        and(
          eq(inventoryLots.orgId, orgId),
          eq(inventoryLots.variantId, values.variantId),
          eq(inventoryLots.lotNumber, values.lotNumber),
        ),
      );
    return row!;
  }

  async lotsByIds(db: Db, orgId: string, ids: string[]) {
    if (!ids.length) return new Map<string, typeof inventoryLots.$inferSelect>();
    const rows = await db
      .select()
      .from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, ids)));
    return new Map(rows.map((r) => [r.id, r]));
  }

  async findLot(db: Db, orgId: string, variantId: string, lotNumber: string) {
    const [row] = await db
      .select()
      .from(inventoryLots)
      .where(
        and(
          eq(inventoryLots.orgId, orgId),
          eq(inventoryLots.variantId, variantId),
          eq(inventoryLots.lotNumber, lotNumber),
        ),
      );
    return row ?? null;
  }

  // --- Balances (locked) --------------------------------------------------------------------------
  /** Creates the valuation row if missing, then locks it (spec §7: upsert before lock). */
  async lockValuation(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
  ) {
    await tx
      .insert(valuationBalances)
      .values({ orgId, warehouseId, variantId })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(valuationBalances)
      .where(
        and(
          eq(valuationBalances.orgId, orgId),
          eq(valuationBalances.warehouseId, warehouseId),
          eq(valuationBalances.variantId, variantId),
        ),
      )
      .for('update');
    return row!;
  }

  async lockStock(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
    lotId: string | null,
  ) {
    await tx
      .insert(stockBalances)
      .values({ orgId, warehouseId, variantId, lotId })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(stockBalances)
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          eq(stockBalances.warehouseId, warehouseId),
          eq(stockBalances.variantId, variantId),
          lotId ? eq(stockBalances.lotId, lotId) : isNull(stockBalances.lotId),
        ),
      )
      .for('update');
    return row!;
  }

  /** All positive stock rows of a warehouse/variant with lot facts, locked in lot-id order. */
  async lockAllStock(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
  ) {
    return tx
      .select({
        id: stockBalances.id,
        lotId: stockBalances.lotId,
        quantity: stockBalances.quantity,
        expiryDate: inventoryLots.expiryDate,
        receivedDate: inventoryLots.receivedDate,
        lotStatus: inventoryLots.status,
      })
      .from(stockBalances)
      .leftJoin(
        inventoryLots,
        and(
          eq(inventoryLots.orgId, stockBalances.orgId),
          eq(inventoryLots.id, stockBalances.lotId),
        ),
      )
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          eq(stockBalances.warehouseId, warehouseId),
          eq(stockBalances.variantId, variantId),
          gt(stockBalances.quantity, '0'),
        ),
      )
      .orderBy(asc(stockBalances.lotId))
      .for('update', { of: stockBalances });
  }

  async setValuation(tx: TransactionContext, id: string, quantity: string, value: string) {
    await tx
      .update(valuationBalances)
      .set({ quantity, value, updatedAt: new Date() })
      .where(eq(valuationBalances.id, id));
  }

  async setStock(tx: TransactionContext, id: string, quantity: string) {
    await tx
      .update(stockBalances)
      .set({ quantity, updatedAt: new Date() })
      .where(eq(stockBalances.id, id));
  }

  async lastMovementCost(tx: TransactionContext, orgId: string, warehouseId: string, variantId: string) {
    const [row] = await tx.select({ cost: stockMovements.unitCost }).from(stockMovements)
      .where(and(eq(stockMovements.orgId, orgId), eq(stockMovements.warehouseId, warehouseId), eq(stockMovements.variantId, variantId)))
      .orderBy(desc(stockMovements.businessDate), desc(stockMovements.createdAt), desc(stockMovements.id)).limit(1);
    return row?.cost ?? null;
  }

  async latestMovementDate(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ d: max(stockMovements.businessDate) })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.orgId, orgId),
          eq(stockMovements.warehouseId, warehouseId),
          eq(stockMovements.variantId, variantId),
        ),
      );
    return row?.d ?? null;
  }

  async insertMovement(tx: TransactionContext, values: typeof stockMovements.$inferInsert) {
    const [row] = await tx.insert(stockMovements).values(values).returning();
    return row!;
  }

  /** Latest movement per warehouse/variant pair since a timestamp (count staleness check). */
  async movedSince(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantIds: string[],
    since: Date,
  ) {
    if (!variantIds.length) return [];
    return tx
      .selectDistinct({ variantId: stockMovements.variantId })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.orgId, orgId),
          eq(stockMovements.warehouseId, warehouseId),
          inArray(stockMovements.variantId, variantIds),
          gt(stockMovements.createdAt, since),
        ),
      );
  }

  /** Current per-lot stock of a warehouse (count snapshot). */
  stockInWarehouse(db: Db, orgId: string, warehouseId: string, variantIds?: string[]) {
    return db
      .select({
        variantId: stockBalances.variantId,
        lotId: stockBalances.lotId,
        quantity: stockBalances.quantity,
      })
      .from(stockBalances)
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          eq(stockBalances.warehouseId, warehouseId),
          variantIds?.length
            ? inArray(stockBalances.variantId, variantIds)
            : gt(stockBalances.quantity, '0'),
        ),
      );
  }

  // --- Queries --------------------------------------------------------------------------------------
  async listItems(
    db: Db,
    orgId: string,
    filters: { warehouseId?: string; q?: string; branchId?: string | null },
    page: PageRequest,
  ) {
    const where = and(
      eq(valuationBalances.orgId, orgId),
      filters.warehouseId ? eq(valuationBalances.warehouseId, filters.warehouseId) : undefined,
      filters.branchId ? eq(warehouses.branchId, filters.branchId) : undefined,
      filters.q
        ? or(
            ilike(products.name, likePattern(filters.q, 'contains')),
            ilike(productVariants.sku, likePattern(filters.q.toUpperCase(), 'prefix')),
          )
        : undefined,
    );
    const base = db
      .select({
        warehouseId: valuationBalances.warehouseId,
        warehouseCode: warehouses.code,
        variantId: valuationBalances.variantId,
        sku: productVariants.sku,
        variantName: productVariants.name,
        productName: products.name,
        trackLots: products.trackLots,
        reorderLevel: products.reorderLevel,
        quantity: valuationBalances.quantity,
        value: valuationBalances.value,
      })
      .from(valuationBalances)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, valuationBalances.orgId),
          eq(warehouses.id, valuationBalances.warehouseId),
        ),
      )
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, valuationBalances.orgId),
          eq(productVariants.id, valuationBalances.variantId),
        ),
      )
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      );
    const rows = await base
      .where(where)
      .orderBy(asc(products.name), asc(productVariants.sku), asc(warehouses.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(valuationBalances)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, valuationBalances.orgId),
          eq(warehouses.id, valuationBalances.warehouseId),
        ),
      )
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, valuationBalances.orgId),
          eq(productVariants.id, valuationBalances.variantId),
        ),
      )
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async lotsFor(db: Db, orgId: string, pairs: { warehouseId: string; variantId: string }[]) {
    if (!pairs.length) return [];
    return db
      .select({
        warehouseId: stockBalances.warehouseId,
        variantId: stockBalances.variantId,
        lotId: inventoryLots.id,
        lotNumber: inventoryLots.lotNumber,
        expiryDate: inventoryLots.expiryDate,
        status: inventoryLots.status,
        quantity: stockBalances.quantity,
      })
      .from(stockBalances)
      .innerJoin(
        inventoryLots,
        and(
          eq(inventoryLots.orgId, stockBalances.orgId),
          eq(inventoryLots.id, stockBalances.lotId),
        ),
      )
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          or(
            ...pairs.map((p) =>
              and(
                eq(stockBalances.warehouseId, p.warehouseId),
                eq(stockBalances.variantId, p.variantId),
              ),
            ),
          ),
          gt(stockBalances.quantity, '0'),
        ),
      )
      .orderBy(sql`${inventoryLots.expiryDate} asc nulls last`, asc(inventoryLots.receivedDate));
  }

  async listMovements(
    db: Db,
    orgId: string,
    f: {
      warehouseId?: string;
      variantId?: string;
      movementType?: string;
      fromDate?: string;
      toDate?: string;
      branchId?: string | null;
    },
    page: PageRequest,
  ) {
    const where = and(
      eq(stockMovements.orgId, orgId),
      f.warehouseId ? eq(stockMovements.warehouseId, f.warehouseId) : undefined,
      f.variantId ? eq(stockMovements.variantId, f.variantId) : undefined,
      f.movementType ? eq(stockMovements.movementType, f.movementType) : undefined,
      f.fromDate ? gte(stockMovements.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(stockMovements.businessDate, f.toDate) : undefined,
      f.branchId ? eq(warehouses.branchId, f.branchId) : undefined,
    );
    const rows = await db
      .select({
        movement: stockMovements,
        warehouseCode: warehouses.code,
        sku: productVariants.sku,
        productName: products.name,
        lotNumber: inventoryLots.lotNumber,
      })
      .from(stockMovements)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, stockMovements.orgId),
          eq(warehouses.id, stockMovements.warehouseId),
        ),
      )
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, stockMovements.orgId),
          eq(productVariants.id, stockMovements.variantId),
        ),
      )
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .leftJoin(
        inventoryLots,
        and(
          eq(inventoryLots.orgId, stockMovements.orgId),
          eq(inventoryLots.id, stockMovements.lotId),
        ),
      )
      .where(where)
      .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(stockMovements)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, stockMovements.orgId),
          eq(warehouses.id, stockMovements.warehouseId),
        ),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  expiringLots(
    db: Db,
    orgId: string,
    before: string,
    warehouseId?: string,
    branchId?: string | null,
  ) {
    return db
      .select({
        lotId: inventoryLots.id,
        lotNumber: inventoryLots.lotNumber,
        expiryDate: inventoryLots.expiryDate,
        status: inventoryLots.status,
        warehouseId: stockBalances.warehouseId,
        warehouseCode: warehouses.code,
        variantId: stockBalances.variantId,
        sku: productVariants.sku,
        productName: products.name,
        quantity: stockBalances.quantity,
      })
      .from(stockBalances)
      .innerJoin(
        inventoryLots,
        and(
          eq(inventoryLots.orgId, stockBalances.orgId),
          eq(inventoryLots.id, stockBalances.lotId),
        ),
      )
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, stockBalances.orgId),
          eq(warehouses.id, stockBalances.warehouseId),
        ),
      )
      .innerJoin(
        productVariants,
        and(
          eq(productVariants.orgId, stockBalances.orgId),
          eq(productVariants.id, stockBalances.variantId),
        ),
      )
      .innerJoin(
        products,
        and(eq(products.orgId, productVariants.orgId), eq(products.id, productVariants.productId)),
      )
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          gt(stockBalances.quantity, '0'),
          lte(inventoryLots.expiryDate, before),
          warehouseId ? eq(stockBalances.warehouseId, warehouseId) : undefined,
          branchId ? eq(warehouses.branchId, branchId) : undefined,
        ),
      )
      .orderBy(asc(inventoryLots.expiryDate), asc(products.name))
      .limit(1000);
  }

  /** Sellable on-hand per variant: ACTIVE, unexpired lots (or untracked stock) as of `date`. */
  async sellable(db: Db, orgId: string, warehouseId: string, variantIds: string[], date: string) {
    if (!variantIds.length) return new Map<string, string>();
    const rows = await db
      .select({
        variantId: stockBalances.variantId,
        quantity: sql<string>`coalesce(sum(${stockBalances.quantity}), 0)`,
      })
      .from(stockBalances)
      .leftJoin(
        inventoryLots,
        and(
          eq(inventoryLots.orgId, stockBalances.orgId),
          eq(inventoryLots.id, stockBalances.lotId),
        ),
      )
      .where(
        and(
          eq(stockBalances.orgId, orgId),
          eq(stockBalances.warehouseId, warehouseId),
          inArray(stockBalances.variantId, variantIds),
          or(
            isNull(stockBalances.lotId),
            and(
              eq(inventoryLots.status, 'ACTIVE'),
              or(isNull(inventoryLots.expiryDate), gte(inventoryLots.expiryDate, date)),
            ),
          ),
        ),
      )
      .groupBy(stockBalances.variantId);
    return new Map(rows.map((r) => [r.variantId, r.quantity]));
  }

  async totalValueAsOf(db: Db, orgId: string, asOf: string): Promise<string> {
    const [row] = await db
      .select({ value: sql<string>`coalesce(sum(${stockMovements.value}), 0)::text` })
      .from(stockMovements)
      .where(and(eq(stockMovements.orgId, orgId), lte(stockMovements.businessDate, asOf)));
    return row?.value ?? '0';
  }

  async totalValue(db: Database | TransactionContext, orgId: string): Promise<string> {
    const [row] = await db
      .select({ value: sql<string>`coalesce(sum(${valuationBalances.value}), 0)::text` })
      .from(valuationBalances)
      .where(eq(valuationBalances.orgId, orgId));
    return row?.value ?? '0';
  }
}
