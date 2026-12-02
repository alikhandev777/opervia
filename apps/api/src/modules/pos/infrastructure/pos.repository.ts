import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  branches,
  cashDrawerEvents,
  posHeldCarts,
  posShifts,
  registers,
  salesInvoices,
  salesTenders,
  users,
  warehouses,
  type Database,
  type TransactionContext,
} from '@erp/db';
import type { ListPosShiftsParams } from '@erp/contracts';
import { and, count, desc, eq, lte, sql } from 'drizzle-orm';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

/** Opaque optimistic revision derived from persisted draft content, not a client clock. */
export function heldCartRevision(row: typeof posHeldCarts.$inferSelect): string {
  return createHash('sha256')
    .update(JSON.stringify([row.id, row.label, row.cart]))
    .digest('hex');
}

/** All POS-owned queries are tenant-qualified; the register join also enforces branch scope. */
@Injectable()
export class PosRepository {
  private shiftScope(auth: OrgAuthContext) {
    return and(
      eq(posShifts.orgId, auth.organizationId),
      auth.branchId ? eq(posShifts.branchId, auth.branchId) : undefined,
      auth.permissions.has('pos.shift.read_all')
        ? undefined
        : eq(posShifts.cashierUserId, auth.userId),
    );
  }

  async register(
    tx: TransactionContext,
    auth: OrgAuthContext,
    id: string,
    lock: 'share' | 'update' = 'share',
  ) {
    // Read-only location projection; the organization module owns location mutations.
    const query = tx
      .select({
        register: registers,
        warehouseStatus: warehouses.status,
        branchStatus: branches.status,
      })
      .from(registers)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, registers.orgId),
          eq(warehouses.id, registers.warehouseId),
          eq(warehouses.branchId, registers.branchId),
        ),
      )
      .innerJoin(
        branches,
        and(eq(branches.orgId, registers.orgId), eq(branches.id, registers.branchId)),
      )
      .where(
        and(
          eq(registers.orgId, auth.organizationId),
          eq(registers.id, id),
          auth.branchId ? eq(registers.branchId, auth.branchId) : undefined,
        ),
      );
    const [row] = await (lock === 'update'
      ? query.for('update', { of: registers })
      : query.for('share'));
    return row ?? null;
  }

  async warehouse(db: Db, auth: OrgAuthContext, id: string, lock = false) {
    const query = db
      .select({ warehouse: warehouses, branchStatus: branches.status })
      .from(warehouses)
      .innerJoin(
        branches,
        and(eq(branches.orgId, warehouses.orgId), eq(branches.id, warehouses.branchId)),
      )
      .where(
        and(
          eq(warehouses.orgId, auth.organizationId),
          eq(warehouses.id, id),
          auth.branchId ? eq(warehouses.branchId, auth.branchId) : undefined,
        ),
      );
    const [row] = await (lock ? query.for('share') : query);
    return row ?? null;
  }

  async terminalRegisters(tx: TransactionContext, auth: OrgAuthContext) {
    return tx
      .select({ id: registers.id })
      .from(registers)
      .innerJoin(
        branches,
        and(eq(branches.orgId, registers.orgId), eq(branches.id, registers.branchId)),
      )
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.orgId, registers.orgId),
          eq(warehouses.id, registers.warehouseId),
          eq(warehouses.branchId, registers.branchId),
        ),
      )
      .where(
        and(
          eq(registers.orgId, auth.organizationId),
          auth.branchId ? eq(registers.branchId, auth.branchId) : undefined,
          eq(registers.status, 'ACTIVE'),
          eq(branches.status, 'ACTIVE'),
          eq(warehouses.status, 'ACTIVE'),
        ),
      )
      .limit(2);
  }

  async ownOpenShifts(tx: TransactionContext, auth: OrgAuthContext) {
    return tx
      .select()
      .from(posShifts)
      .where(
        and(
          eq(posShifts.orgId, auth.organizationId),
          eq(posShifts.cashierUserId, auth.userId),
          auth.branchId ? eq(posShifts.branchId, auth.branchId) : undefined,
          eq(posShifts.status, 'OPEN'),
        ),
      )
      .limit(2);
  }

  /** Register-wide history, never returned to the terminal. Caller must hold its scoped register lock. */
  async latestRegisterShift(tx: TransactionContext, orgId: string, registerId: string) {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.registerId, registerId)))
      .orderBy(desc(posShifts.openedAt), desc(posShifts.id))
      .limit(1);
    return row ?? null;
  }

  async shift(db: Db, auth: OrgAuthContext, id: string, lock?: 'share' | 'update') {
    const query = db
      .select({ shift: posShifts, registerCode: registers.code, cashierName: users.displayName })
      .from(posShifts)
      .innerJoin(
        registers,
        and(eq(registers.orgId, posShifts.orgId), eq(registers.id, posShifts.registerId)),
      )
      .innerJoin(users, eq(users.id, posShifts.cashierUserId))
      .where(and(this.shiftScope(auth), eq(posShifts.id, id)));
    const [row] = await (lock ? query.for(lock, { of: posShifts }) : query);
    return row ?? null;
  }

  async list(db: Db, auth: OrgAuthContext, filters: ListPosShiftsParams, page: PageRequest) {
    const where = and(
      this.shiftScope(auth),
      filters.registerId ? eq(posShifts.registerId, filters.registerId) : undefined,
      filters.status ? eq(posShifts.status, filters.status) : undefined,
    );
    const rows = await db
      .select({ shift: posShifts, registerCode: registers.code, cashierName: users.displayName })
      .from(posShifts)
      .innerJoin(
        registers,
        and(eq(registers.orgId, posShifts.orgId), eq(registers.id, posShifts.registerId)),
      )
      .innerJoin(users, eq(users.id, posShifts.cashierUserId))
      .where(where)
      .orderBy(desc(posShifts.openedAt), desc(posShifts.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(posShifts).where(where);
    return { rows, total: total?.n ?? 0 };
  }

  async totals(db: Db, orgId: string, shiftId: string) {
    const [sales] = await db
      .select({
        salesCount: count(),
        salesGross: sql<string>`coalesce(sum(${salesInvoices.grossTotal}), 0)`,
        credit: sql<string>`coalesce(sum(${salesInvoices.creditAmount}), 0)`,
      })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.orgId, orgId), eq(salesInvoices.shiftId, shiftId)));
    const tenders = await db
      .select({
        method: salesTenders.method,
        type: salesTenders.documentType,
        amount: sql<string>`sum(${salesTenders.amount})`,
      })
      .from(salesTenders)
      .where(and(eq(salesTenders.orgId, orgId), eq(salesTenders.shiftId, shiftId)))
      .groupBy(salesTenders.method, salesTenders.documentType);
    const events = await db
      .select()
      .from(cashDrawerEvents)
      .where(and(eq(cashDrawerEvents.orgId, orgId), eq(cashDrawerEvents.shiftId, shiftId)))
      .orderBy(cashDrawerEvents.createdAt, cashDrawerEvents.id);
    return { sales, tenders, events };
  }

  async openShiftsUpTo(db: Db, orgId: string, date: string) {
    const [row] = await db
      .select({ n: count() })
      .from(posShifts)
      .where(
        and(
          eq(posShifts.orgId, orgId),
          eq(posShifts.status, 'OPEN'),
          lte(posShifts.businessDate, date),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async insertShift(tx: TransactionContext, values: typeof posShifts.$inferInsert) {
    const [row] = await tx.insert(posShifts).values(values).returning();
    return row!;
  }

  async closeShift(
    tx: TransactionContext,
    orgId: string,
    id: string,
    values: Pick<
      typeof posShifts.$inferInsert,
      | 'closedAt'
      | 'closedBy'
      | 'countedCash'
      | 'expectedCash'
      | 'variance'
      | 'notes'
      | 'closingJournalEntryId'
      | 'version'
    >,
  ) {
    await tx
      .update(posShifts)
      .set({ ...values, status: 'CLOSED' })
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.id, id)));
  }

  async cashEventExists(tx: TransactionContext, orgId: string, id: string) {
    const [row] = await tx
      .select({ id: cashDrawerEvents.id })
      .from(cashDrawerEvents)
      .where(and(eq(cashDrawerEvents.orgId, orgId), eq(cashDrawerEvents.id, id)));
    return Boolean(row);
  }

  async insertCashEvent(tx: TransactionContext, values: typeof cashDrawerEvents.$inferInsert) {
    await tx.insert(cashDrawerEvents).values(values);
  }

  async bumpVersion(tx: TransactionContext, orgId: string, id: string) {
    await tx
      .update(posShifts)
      .set({ version: sql`${posShifts.version} + 1` })
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.id, id)));
  }

  async heldCarts(db: Db, auth: OrgAuthContext, registerId?: string, warehouseId?: string) {
    return db
      .select({ cart: posHeldCarts })
      .from(posHeldCarts)
      .leftJoin(
        registers,
        and(eq(registers.orgId, posHeldCarts.orgId), eq(registers.id, posHeldCarts.registerId)),
      )
      .leftJoin(
        warehouses,
        and(eq(warehouses.orgId, posHeldCarts.orgId), eq(warehouses.id, posHeldCarts.warehouseId)),
      )
      .where(
        and(
          eq(posHeldCarts.orgId, auth.organizationId),
          registerId
            ? eq(posHeldCarts.registerId, registerId)
            : sql`coalesce(${posHeldCarts.warehouseId}, ${registers.warehouseId}) = ${warehouseId!}`,
          auth.branchId
            ? sql`coalesce(${registers.branchId}, ${warehouses.branchId}) = ${auth.branchId}`
            : undefined,
          auth.permissions.has('pos.shift.read_all')
            ? undefined
            : eq(posHeldCarts.createdBy, auth.userId),
        ),
      )
      .orderBy(desc(posHeldCarts.createdAt), desc(posHeldCarts.id));
  }

  async insertHeldCart(tx: TransactionContext, values: typeof posHeldCarts.$inferInsert) {
    const [row] = await tx.insert(posHeldCarts).values(values).returning();
    return row!;
  }

  async lockHeldCart(tx: TransactionContext, auth: OrgAuthContext, id: string) {
    const [row] = await tx
      .select({
        cart: posHeldCarts,
        branchId: sql<string>`coalesce(${registers.branchId}, ${warehouses.branchId})`,
        warehouseId: sql<string>`coalesce(${posHeldCarts.warehouseId}, ${registers.warehouseId})`,
      })
      .from(posHeldCarts)
      .leftJoin(
        registers,
        and(eq(registers.orgId, posHeldCarts.orgId), eq(registers.id, posHeldCarts.registerId)),
      )
      .leftJoin(
        warehouses,
        and(eq(warehouses.orgId, posHeldCarts.orgId), eq(warehouses.id, posHeldCarts.warehouseId)),
      )
      .where(
        and(
          eq(posHeldCarts.orgId, auth.organizationId),
          eq(posHeldCarts.id, id),
          auth.branchId
            ? sql`coalesce(${registers.branchId}, ${warehouses.branchId}) = ${auth.branchId}`
            : undefined,
          auth.permissions.has('pos.shift.read_all')
            ? undefined
            : eq(posHeldCarts.createdBy, auth.userId),
        ),
      )
      .for('update', { of: posHeldCarts });
    return row ?? null;
  }

  async updateHeldCart(
    tx: TransactionContext,
    orgId: string,
    id: string,
    label: string,
    cart: unknown,
  ) {
    const [row] = await tx
      .update(posHeldCarts)
      .set({ label, cart })
      .where(and(eq(posHeldCarts.orgId, orgId), eq(posHeldCarts.id, id)))
      .returning();
    return row!;
  }

  async deleteHeldCart(tx: TransactionContext, auth: OrgAuthContext, id: string) {
    const row = await this.lockHeldCart(tx, auth, id);
    if (!row) return null;
    await tx
      .delete(posHeldCarts)
      .where(and(eq(posHeldCarts.orgId, auth.organizationId), eq(posHeldCarts.id, id)));
    return row;
  }
}
