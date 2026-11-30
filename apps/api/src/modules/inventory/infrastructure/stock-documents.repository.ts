import { Injectable } from '@nestjs/common';
import {
  stockAdjustmentLines,
  stockAdjustments,
  stockCountLines,
  stockCounts,
  stockTransferAllocations,
  stockTransferLines,
  stockTransfers,
  warehouses,
  type Database,
  type TransactionContext,
} from '@erp/db';
import {
  and,
  type AnyColumn,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  or,
  sql,
} from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;
const bump = (version: AnyColumn) => sql`${version} + 1`;

@Injectable()
export class StockDocumentsRepository {
  // --- Adjustments ------------------------------------------------------------------------------
  async listAdjustments(
    db: Db,
    orgId: string,
    f: { status?: string; kind?: string; warehouseId?: string; branchId?: string | null },
    page: PageRequest,
  ) {
    const where = and(
      eq(stockAdjustments.orgId, orgId),
      f.status ? eq(stockAdjustments.status, f.status) : undefined,
      f.kind ? eq(stockAdjustments.kind, f.kind) : undefined,
      f.warehouseId ? eq(stockAdjustments.warehouseId, f.warehouseId) : undefined,
      f.branchId ? eq(warehouses.branchId, f.branchId) : undefined,
    );
    const lineCount = sql<number>`(select count(*)::int from stock_adjustment_lines l where l.org_id = "stock_adjustments"."org_id" and l.adjustment_id = "stock_adjustments"."id")`;
    const rows = await db
      .select({ doc: stockAdjustments, lineCount })
      .from(stockAdjustments)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, stockAdjustments.orgId),
          eq(warehouses.id, stockAdjustments.warehouseId),
        ),
      )
      .where(where)
      .orderBy(desc(stockAdjustments.createdAt), desc(stockAdjustments.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(stockAdjustments)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, stockAdjustments.orgId),
          eq(warehouses.id, stockAdjustments.warehouseId),
        ),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getAdjustment(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(stockAdjustments)
      .where(and(eq(stockAdjustments.orgId, orgId), eq(stockAdjustments.id, id)));
    const [doc] = await (lock ? q.for('update') : q);
    if (!doc) return null;
    const lines = await db
      .select()
      .from(stockAdjustmentLines)
      .where(and(eq(stockAdjustmentLines.orgId, orgId), eq(stockAdjustmentLines.adjustmentId, id)))
      .orderBy(asc(stockAdjustmentLines.lineNo));
    return { doc, lines };
  }

  async insertAdjustment(
    tx: TransactionContext,
    doc: typeof stockAdjustments.$inferInsert,
    lines: Omit<typeof stockAdjustmentLines.$inferInsert, 'orgId' | 'adjustmentId' | 'lineNo'>[],
  ) {
    const [row] = await tx.insert(stockAdjustments).values(doc).returning();
    await this.replaceAdjustmentLines(tx, row!.orgId, row!.id, lines);
    return row!;
  }

  async replaceAdjustmentLines(
    tx: TransactionContext,
    orgId: string,
    adjustmentId: string,
    lines: Omit<typeof stockAdjustmentLines.$inferInsert, 'orgId' | 'adjustmentId' | 'lineNo'>[],
  ) {
    await tx
      .delete(stockAdjustmentLines)
      .where(
        and(
          eq(stockAdjustmentLines.orgId, orgId),
          eq(stockAdjustmentLines.adjustmentId, adjustmentId),
        ),
      );
    if (lines.length) {
      await tx
        .insert(stockAdjustmentLines)
        .values(lines.map((l, i) => ({ ...l, orgId, adjustmentId, lineNo: i + 1 })));
    }
  }

  async updateAdjustment(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof stockAdjustments.$inferInsert>,
  ) {
    const [row] = await tx
      .update(stockAdjustments)
      .set({ ...patch, updatedAt: new Date(), version: bump(stockAdjustments.version) })
      .where(
        and(
          eq(stockAdjustments.orgId, orgId),
          eq(stockAdjustments.id, id),
          eq(stockAdjustments.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }

  async setAdjustmentLinePosting(
    tx: TransactionContext,
    lineId: string,
    values: { lotId: string | null; postedValue: string },
  ) {
    await tx.update(stockAdjustmentLines).set(values).where(eq(stockAdjustmentLines.id, lineId));
  }

  // --- Transfers ----------------------------------------------------------------------------------
  async listTransfers(
    db: Db,
    orgId: string,
    f: { status?: string; warehouseId?: string; branchId?: string | null },
    page: PageRequest,
  ) {
    const branchWarehouses = f.branchId
      ? sql`(${stockTransfers.fromWarehouseId} in (select id from warehouses where org_id = ${orgId} and branch_id = ${f.branchId})
           or ${stockTransfers.toWarehouseId} in (select id from warehouses where org_id = ${orgId} and branch_id = ${f.branchId}))`
      : undefined;
    const where = and(
      eq(stockTransfers.orgId, orgId),
      f.status ? eq(stockTransfers.status, f.status) : undefined,
      f.warehouseId
        ? or(
            eq(stockTransfers.fromWarehouseId, f.warehouseId),
            eq(stockTransfers.toWarehouseId, f.warehouseId),
          )
        : undefined,
      branchWarehouses,
    );
    const lineCount = sql<number>`(select count(*)::int from stock_transfer_lines l where l.org_id = "stock_transfers"."org_id" and l.transfer_id = "stock_transfers"."id")`;
    const rows = await db
      .select({ doc: stockTransfers, lineCount })
      .from(stockTransfers)
      .where(where)
      .orderBy(desc(stockTransfers.createdAt), desc(stockTransfers.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(stockTransfers).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getTransfer(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(stockTransfers)
      .where(and(eq(stockTransfers.orgId, orgId), eq(stockTransfers.id, id)));
    const [doc] = await (lock ? q.for('update') : q);
    if (!doc) return null;
    const lines = await db
      .select()
      .from(stockTransferLines)
      .where(and(eq(stockTransferLines.orgId, orgId), eq(stockTransferLines.transferId, id)))
      .orderBy(asc(stockTransferLines.lineNo));
    const allocations = lines.length
      ? await db
          .select()
          .from(stockTransferAllocations)
          .where(
            and(
              eq(stockTransferAllocations.orgId, orgId),
              inArray(
                stockTransferAllocations.transferLineId,
                lines.map((l) => l.id),
              ),
            ),
          )
          .orderBy(
            asc(stockTransferAllocations.transferLineId),
            asc(stockTransferAllocations.allocationIndex),
          )
      : [];
    return { doc, lines, allocations };
  }

  async insertTransfer(
    tx: TransactionContext,
    doc: typeof stockTransfers.$inferInsert,
    lines: Omit<typeof stockTransferLines.$inferInsert, 'orgId' | 'transferId' | 'lineNo'>[],
  ) {
    const [row] = await tx.insert(stockTransfers).values(doc).returning();
    await this.replaceTransferLines(tx, row!.orgId, row!.id, lines);
    return row!;
  }

  async replaceTransferLines(
    tx: TransactionContext,
    orgId: string,
    transferId: string,
    lines: Omit<typeof stockTransferLines.$inferInsert, 'orgId' | 'transferId' | 'lineNo'>[],
  ) {
    await tx
      .delete(stockTransferLines)
      .where(
        and(eq(stockTransferLines.orgId, orgId), eq(stockTransferLines.transferId, transferId)),
      );
    if (lines.length) {
      await tx
        .insert(stockTransferLines)
        .values(lines.map((l, i) => ({ ...l, orgId, transferId, lineNo: i + 1 })));
    }
  }

  async updateTransfer(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof stockTransfers.$inferInsert>,
  ) {
    const [row] = await tx
      .update(stockTransfers)
      .set({ ...patch, updatedAt: new Date(), version: bump(stockTransfers.version) })
      .where(
        and(
          eq(stockTransfers.orgId, orgId),
          eq(stockTransfers.id, id),
          eq(stockTransfers.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }

  async insertTransferAllocations(
    tx: TransactionContext,
    rows: (typeof stockTransferAllocations.$inferInsert)[],
  ) {
    if (rows.length) await tx.insert(stockTransferAllocations).values(rows);
  }

  // --- Counts ------------------------------------------------------------------------------------
  async listCounts(
    db: Db,
    orgId: string,
    f: { status?: string; warehouseId?: string; branchId?: string | null },
    page: PageRequest,
  ) {
    const where = and(
      eq(stockCounts.orgId, orgId),
      f.status ? eq(stockCounts.status, f.status) : undefined,
      f.warehouseId ? eq(stockCounts.warehouseId, f.warehouseId) : undefined,
      f.branchId ? eq(warehouses.branchId, f.branchId) : undefined,
    );
    const lineCount = sql<number>`(select count(*)::int from stock_count_lines l where l.org_id = "stock_counts"."org_id" and l.count_id = "stock_counts"."id")`;
    const countedLines = sql<number>`(select count(*)::int from stock_count_lines l where l.org_id = "stock_counts"."org_id" and l.count_id = "stock_counts"."id" and l.counted_quantity is not null)`;
    const rows = await db
      .select({ doc: stockCounts, lineCount, countedLines })
      .from(stockCounts)
      .innerJoin(
        warehouses,
        and(eq(warehouses.orgId, stockCounts.orgId), eq(warehouses.id, stockCounts.warehouseId)),
      )
      .where(where)
      .orderBy(desc(stockCounts.createdAt), desc(stockCounts.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(stockCounts)
      .innerJoin(
        warehouses,
        and(eq(warehouses.orgId, stockCounts.orgId), eq(warehouses.id, stockCounts.warehouseId)),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getCount(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(stockCounts)
      .where(and(eq(stockCounts.orgId, orgId), eq(stockCounts.id, id)));
    const [doc] = await (lock ? q.for('update') : q);
    if (!doc) return null;
    const lines = await db
      .select()
      .from(stockCountLines)
      .where(and(eq(stockCountLines.orgId, orgId), eq(stockCountLines.countId, id)))
      .orderBy(asc(stockCountLines.variantId), asc(stockCountLines.lotId));
    return { doc, lines };
  }

  async insertCount(tx: TransactionContext, doc: typeof stockCounts.$inferInsert) {
    const [row] = await tx.insert(stockCounts).values(doc).returning();
    return row!;
  }

  async upsertCountLines(
    tx: TransactionContext,
    orgId: string,
    countId: string,
    lines: { variantId: string; lotId: string | null; expectedQuantity: string }[],
  ) {
    if (!lines.length) return;
    await tx
      .insert(stockCountLines)
      .values(lines.map((l) => ({ ...l, orgId, countId })))
      .onConflictDoUpdate({
        target: [stockCountLines.countId, stockCountLines.variantId, stockCountLines.lotId],
        set: { expectedQuantity: sql`excluded.expected_quantity` },
      });
  }

  async setCounted(
    tx: TransactionContext,
    orgId: string,
    countId: string,
    lineId: string,
    countedQuantity: string | null,
  ) {
    const [row] = await tx
      .update(stockCountLines)
      .set({ countedQuantity })
      .where(
        and(
          eq(stockCountLines.orgId, orgId),
          eq(stockCountLines.countId, countId),
          eq(stockCountLines.id, lineId),
        ),
      )
      .returning({ id: stockCountLines.id });
    return Boolean(row);
  }

  async countedLineCount(db: Db, orgId: string, countId: string) {
    const [row] = await db
      .select({ n: count() })
      .from(stockCountLines)
      .where(
        and(
          eq(stockCountLines.orgId, orgId),
          eq(stockCountLines.countId, countId),
          isNotNull(stockCountLines.countedQuantity),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async updateCount(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof stockCounts.$inferInsert>,
  ) {
    const [row] = await tx
      .update(stockCounts)
      .set({ ...patch, updatedAt: new Date(), version: bump(stockCounts.version) })
      .where(
        and(eq(stockCounts.orgId, orgId), eq(stockCounts.id, id), eq(stockCounts.version, version)),
      )
      .returning();
    return row ?? null;
  }
}
