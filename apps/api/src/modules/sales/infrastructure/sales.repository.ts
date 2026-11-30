import { Injectable } from '@nestjs/common';
import { ExactDecimal } from '@erp/domain';
import {
  branches,
  cashDrawerEvents,
  inventoryLots,
  organizationMemberships,
  organizations,
  parties,
  posShifts,
  salesInvoiceLines,
  salesInvoices,
  salesReturnLines,
  salesReturns,
  salesTenders,
  units,
  users,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface SalesFilters {
  q?: string;
  customerId?: string;
  shiftId?: string;
  salespersonUserId?: string;
  channel?: 'POS' | 'BACK_OFFICE';
  variantId?: string;
  tenderMethod?: 'CASH' | 'CARD' | 'BANK' | 'WALLET' | 'CREDIT';
  fromDate?: string;
  toDate?: string;
  branchId?: string | null;
}

/** Persistence of posted sales documents and their tenders. */
@Injectable()
export class SalesRepository {
  async insertInvoice(
    tx: TransactionContext,
    header: typeof salesInvoices.$inferInsert,
    lines: (typeof salesInvoiceLines.$inferInsert)[],
    tenders: (typeof salesTenders.$inferInsert)[],
  ) {
    await tx.insert(salesInvoices).values(header);
    await tx.insert(salesInvoiceLines).values(lines);
    if (tenders.length) await tx.insert(salesTenders).values(tenders);
  }

  async invoiceExists(tx: TransactionContext, orgId: string, id: string) {
    const [row] = await tx
      .select({ id: salesInvoices.id })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.orgId, orgId), eq(salesInvoices.id, id)));
    return Boolean(row);
  }

  async lots(db: Db, orgId: string, ids: string[]) {
    if (!ids.length) return [];
    return db
      .select()
      .from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, ids)));
  }

  async getInvoice(db: Db, orgId: string, id: string, branchId: string | null) {
    const [row] = await db
      .select({
        invoice: salesInvoices,
        customerName: parties.name,
        isWalkIn: parties.isWalkIn,
        salespersonName: users.displayName,
        exchangeReturnNumber: sql<
          string | null
        >`(select sr.document_number from sales_returns sr where sr.org_id = "sales_invoices"."org_id" and sr.id = "sales_invoices"."exchange_return_id")`,
        voided: sql<boolean>`exists (select 1 from sales_returns sr where sr.org_id = "sales_invoices"."org_id" and sr.invoice_id = "sales_invoices"."id" and sr.kind = 'VOID')`,
      })
      .from(salesInvoices)
      .innerJoin(
        parties,
        and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)),
      )
      .leftJoin(users, eq(users.id, salesInvoices.salespersonUserId))
      .where(
        and(
          eq(salesInvoices.orgId, orgId),
          eq(salesInvoices.id, id),
          branchId ? eq(salesInvoices.branchId, branchId) : undefined,
        ),
      );
    if (!row) return null;
    const lines = await db
      .select({ line: salesInvoiceLines, unitCode: units.code, unitDecimals: units.decimals })
      .from(salesInvoiceLines)
      .innerJoin(
        units,
        and(eq(units.orgId, salesInvoiceLines.orgId), eq(units.id, salesInvoiceLines.unitId)),
      )
      .where(and(eq(salesInvoiceLines.orgId, orgId), eq(salesInvoiceLines.invoiceId, id)))
      .orderBy(asc(salesInvoiceLines.lineNo));
    const tenders = await this.tenders(db, orgId, 'SALE', id);
    return { ...row, lines, tenders };
  }

  tenders(db: Db, orgId: string, documentType: 'SALE' | 'RETURN', documentId: string) {
    return db
      .select()
      .from(salesTenders)
      .where(
        and(
          eq(salesTenders.orgId, orgId),
          eq(salesTenders.documentType, documentType),
          eq(salesTenders.documentId, documentId),
        ),
      )
      .orderBy(asc(salesTenders.createdAt), asc(salesTenders.id));
  }

  /** Locks the invoice's lines (return eligibility serialisation). */
  lockInvoiceLines(tx: TransactionContext, orgId: string, invoiceId: string) {
    return tx
      .select()
      .from(salesInvoiceLines)
      .where(and(eq(salesInvoiceLines.orgId, orgId), eq(salesInvoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(salesInvoiceLines.id))
      .for('update');
  }

  async updateLineReturns(
    tx: TransactionContext,
    lineId: string,
    values: {
      returnedQuantity: string;
      returnedNet: string;
      returnedTax: string;
      returnedCogs: string;
      lotAllocations: unknown;
    },
  ) {
    await tx.update(salesInvoiceLines).set(values).where(eq(salesInvoiceLines.id, lineId));
  }

  async listInvoices(db: Db, orgId: string, f: SalesFilters, page: PageRequest) {
    const where = and(
      eq(salesInvoices.orgId, orgId),
      f.branchId ? eq(salesInvoices.branchId, f.branchId) : undefined,
      f.customerId ? eq(salesInvoices.customerId, f.customerId) : undefined,
      f.shiftId ? eq(salesInvoices.shiftId, f.shiftId) : undefined,
      f.salespersonUserId ? eq(salesInvoices.salespersonUserId, f.salespersonUserId) : undefined,
      f.channel ? eq(salesInvoices.channel, f.channel) : undefined,
      f.fromDate ? gte(salesInvoices.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(salesInvoices.businessDate, f.toDate) : undefined,
      f.variantId
        ? exists(
            db
              .select({ one: sql`1` })
              .from(salesInvoiceLines)
              .where(
                and(
                  sql`${salesInvoiceLines.orgId} = "sales_invoices"."org_id"`,
                  sql`${salesInvoiceLines.invoiceId} = "sales_invoices"."id"`,
                  eq(salesInvoiceLines.variantId, f.variantId),
                ),
              ),
          )
        : undefined,
      f.tenderMethod === 'CREDIT'
        ? sql`${salesInvoices.creditAmount} > 0`
        : f.tenderMethod
          ? exists(
              db
                .select({ one: sql`1` })
                .from(salesTenders)
                .where(
                  and(
                    sql`${salesTenders.orgId} = "sales_invoices"."org_id"`,
                    sql`${salesTenders.documentId} = "sales_invoices"."id"`,
                    eq(salesTenders.documentType, 'SALE'),
                    eq(salesTenders.method, f.tenderMethod),
                  ),
                ),
            )
          : undefined,
      f.q
        ? or(
            ilike(salesInvoices.documentNumber, likePattern(f.q.toUpperCase(), 'contains')),
            ilike(parties.name, likePattern(f.q, 'contains')),
            exists(
              db
                .select({ one: sql`1` })
                .from(salesInvoiceLines)
                .where(
                  and(
                    sql`${salesInvoiceLines.orgId} = "sales_invoices"."org_id"`,
                    sql`${salesInvoiceLines.invoiceId} = "sales_invoices"."id"`,
                    or(
                      ilike(salesInvoiceLines.sku, likePattern(f.q, 'contains')),
                      ilike(salesInvoiceLines.description, likePattern(f.q, 'contains')),
                    ),
                  ),
                ),
            ),
          )
        : undefined,
    );
    const rows = await db
      .select({
        invoice: salesInvoices,
        customerName: parties.name,
        salespersonName: users.displayName,
      })
      .from(salesInvoices)
      .innerJoin(
        parties,
        and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)),
      )
      .leftJoin(users, eq(users.id, salesInvoices.salespersonUserId))
      .where(where)
      .orderBy(desc(salesInvoices.postedAt), desc(salesInvoices.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(salesInvoices)
      .innerJoin(
        parties,
        and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  // --- Returns -----------------------------------------------------------------------------------
  async returnExists(tx: TransactionContext, orgId: string, id: string) {
    const [row] = await tx
      .select({ id: salesReturns.id })
      .from(salesReturns)
      .where(and(eq(salesReturns.orgId, orgId), eq(salesReturns.id, id)));
    return Boolean(row);
  }

  async priorRefunds(tx: TransactionContext, orgId: string, invoiceId: string) {
    return tx
      .select({ method: salesTenders.method, amount: sql<string>`sum(${salesTenders.amount})` })
      .from(salesTenders)
      .innerJoin(
        salesReturns,
        and(
          eq(salesReturns.orgId, salesTenders.orgId),
          eq(salesReturns.id, salesTenders.documentId),
        ),
      )
      .where(
        and(
          eq(salesReturns.orgId, orgId),
          eq(salesReturns.invoiceId, invoiceId),
          eq(salesTenders.documentType, 'RETURN'),
        ),
      )
      .groupBy(salesTenders.method);
  }

  async insertReturn(
    tx: TransactionContext,
    header: typeof salesReturns.$inferInsert,
    lines: (typeof salesReturnLines.$inferInsert)[],
    tenders: (typeof salesTenders.$inferInsert)[],
  ) {
    await tx.insert(salesReturns).values(header);
    await tx.insert(salesReturnLines).values(lines);
    if (tenders.length) await tx.insert(salesTenders).values(tenders);
  }

  async getReturn(db: Db, orgId: string, id: string, branchId: string | null) {
    const [row] = await db
      .select({
        ret: salesReturns,
        customerName: parties.name,
        invoiceNumber: salesInvoices.documentNumber,
      })
      .from(salesReturns)
      .innerJoin(
        parties,
        and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)),
      )
      .innerJoin(
        salesInvoices,
        and(
          eq(salesInvoices.orgId, salesReturns.orgId),
          eq(salesInvoices.id, salesReturns.invoiceId),
        ),
      )
      .where(
        and(
          eq(salesReturns.orgId, orgId),
          eq(salesReturns.id, id),
          branchId ? eq(salesReturns.branchId, branchId) : undefined,
        ),
      );
    if (!row) return null;
    const [exchange] = await db
      .select({ id: salesInvoices.id, documentNumber: salesInvoices.documentNumber })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.orgId, orgId), eq(salesInvoices.exchangeReturnId, id)));
    const lines = await db
      .select({
        line: salesReturnLines,
        sku: salesInvoiceLines.sku,
        description: salesInvoiceLines.description,
      })
      .from(salesReturnLines)
      .innerJoin(
        salesInvoiceLines,
        and(
          eq(salesInvoiceLines.orgId, salesReturnLines.orgId),
          eq(salesInvoiceLines.id, salesReturnLines.invoiceLineId),
        ),
      )
      .where(and(eq(salesReturnLines.orgId, orgId), eq(salesReturnLines.returnId, id)))
      .orderBy(asc(salesReturnLines.lineNo));
    const tenders = await this.tenders(db, orgId, 'RETURN', id);
    return { ...row, lines, tenders, exchange: exchange ?? null };
  }

  async listReturns(db: Db, orgId: string, f: SalesFilters, page: PageRequest) {
    const where = and(
      eq(salesReturns.orgId, orgId),
      f.branchId ? eq(salesReturns.branchId, f.branchId) : undefined,
      f.customerId ? eq(salesReturns.customerId, f.customerId) : undefined,
      f.fromDate ? gte(salesReturns.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(salesReturns.businessDate, f.toDate) : undefined,
      f.q
        ? or(
            ilike(salesReturns.documentNumber, likePattern(f.q.toUpperCase(), 'contains')),
            ilike(salesInvoices.documentNumber, likePattern(f.q.toUpperCase(), 'contains')),
            ilike(parties.name, likePattern(f.q, 'contains')),
          )
        : undefined,
    );
    const base = () =>
      db
        .select({
          ret: salesReturns,
          customerName: parties.name,
          invoiceNumber: salesInvoices.documentNumber,
        })
        .from(salesReturns)
        .innerJoin(
          parties,
          and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)),
        )
        .innerJoin(
          salesInvoices,
          and(
            eq(salesInvoices.orgId, salesReturns.orgId),
            eq(salesInvoices.id, salesReturns.invoiceId),
          ),
        );
    const rows = await base()
      .where(where)
      .orderBy(desc(salesReturns.createdAt), desc(salesReturns.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(salesReturns)
      .innerJoin(
        parties,
        and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)),
      )
      .innerJoin(
        salesInvoices,
        and(
          eq(salesInvoices.orgId, salesReturns.orgId),
          eq(salesInvoices.id, salesReturns.invoiceId),
        ),
      )
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  /** Return eligible as the returned side of an exchange (sale side not yet linked). */
  async exchangeCandidate(tx: TransactionContext, orgId: string, returnId: string) {
    const [row] = await tx
      .select({
        ret: salesReturns,
        linked: sql<boolean>`exists (select 1 from sales_invoices si where si.org_id = "sales_returns"."org_id" and si.exchange_return_id = "sales_returns"."id")`,
      })
      .from(salesReturns)
      .where(and(eq(salesReturns.orgId, orgId), eq(salesReturns.id, returnId)));
    return row ?? null;
  }

  /** Legal/receipt header captured into the posted invoice. */
  async receiptHeader(tx: TransactionContext, orgId: string, branchId: string, userId: string) {
    const [row] = await tx
      .select({
        organizationName: organizations.name,
        branchCode: branches.code,
        branchName: branches.name,
      })
      .from(branches)
      .innerJoin(organizations, eq(organizations.id, branches.orgId))
      .where(and(eq(branches.orgId, orgId), eq(branches.id, branchId)));
    const [user] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    return {
      organizationName: row?.organizationName ?? '',
      branchCode: row?.branchCode ?? '',
      branchName: row?.branchName ?? '',
      cashierName: user?.displayName ?? '',
    };
  }

  /** Active members of the organization that may be attributed as salesperson. */
  async salespeople(db: Db, orgId: string, userId?: string) {
    return db
      .select({ id: users.id, displayName: users.displayName })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(
        and(
          eq(organizationMemberships.orgId, orgId),
          eq(organizationMemberships.status, 'ACTIVE'),
          eq(users.status, 'ACTIVE'),
          userId ? eq(users.id, userId) : undefined,
        ),
      )
      .orderBy(asc(users.displayName), asc(users.id));
  }

  async bumpShift(tx: TransactionContext, orgId: string, id: string) {
    // Shared shift version protocol: return and checkout invalidate an earlier close form.
    await tx
      .update(posShifts)
      .set({ version: sql`${posShifts.version} + 1` })
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.id, id)));
  }

  /** Return status per invoice from line return tracking. */
  async returnStatus(db: Db, orgId: string, invoiceIds: string[]) {
    if (!invoiceIds.length) return new Map<string, 'NONE' | 'PARTIAL' | 'FULL'>();
    const rows = await db
      .select({
        invoiceId: salesInvoiceLines.invoiceId,
        returned: sql<string>`sum(${salesInvoiceLines.returnedQuantity})`,
        sold: sql<string>`sum(${salesInvoiceLines.quantity})`,
      })
      .from(salesInvoiceLines)
      .where(
        and(eq(salesInvoiceLines.orgId, orgId), inArray(salesInvoiceLines.invoiceId, invoiceIds)),
      )
      .groupBy(salesInvoiceLines.invoiceId);
    return new Map(
      rows.map(
        (r) =>
          [
            r.invoiceId,
            Number(r.returned) === 0
              ? 'NONE'
              : Number(r.returned) >= Number(r.sold)
                ? 'FULL'
                : 'PARTIAL',
          ] as const,
      ),
    );
  }

  // --- Shift integration (read/lock only; the pos module owns shift writes) -----------------------
  /** Acquires the same exclusive lock as shift closing, cash events and checkout. */
  async openShiftForShare(tx: TransactionContext, orgId: string, shiftId: string) {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.id, shiftId)))
      .for('update');
    return row ?? null;
  }

  /** Cashier report figures of a shift. */
  async shiftFigures(db: Db, orgId: string, shiftId: string) {
    const tenderRows = await db
      .select({
        documentType: salesTenders.documentType,
        method: salesTenders.method,
        amount: sql<string>`coalesce(sum(${salesTenders.amount}), 0)`,
      })
      .from(salesTenders)
      .where(and(eq(salesTenders.orgId, orgId), eq(salesTenders.shiftId, shiftId)))
      .groupBy(salesTenders.documentType, salesTenders.method);
    const [sales] = await db
      .select({
        n: count(),
        gross: sql<string>`coalesce(sum(${salesInvoices.grossTotal}), 0)`,
        credit: sql<string>`coalesce(sum(${salesInvoices.creditAmount}), 0)`,
      })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.orgId, orgId), eq(salesInvoices.shiftId, shiftId)));
    const cashRows = await db
      .select({
        type: cashDrawerEvents.eventType,
        amount: sql<string>`coalesce(sum(${cashDrawerEvents.amount}), 0)`,
      })
      .from(cashDrawerEvents)
      .where(and(eq(cashDrawerEvents.orgId, orgId), eq(cashDrawerEvents.shiftId, shiftId)))
      .groupBy(cashDrawerEvents.eventType);
    const tender = (documentType: string, method: string) =>
      tenderRows.find((r) => r.documentType === documentType && r.method === method)?.amount ?? '0';
    return {
      salesCount: Number(sales?.n ?? 0),
      salesGross: sales?.gross ?? '0',
      credit: sales?.credit ?? '0',
      cash: tender('SALE', 'CASH'),
      card: tender('SALE', 'CARD'),
      bank: tender('SALE', 'BANK'),
      wallet: tender('SALE', 'WALLET'),
      cashRefunds: tender('RETURN', 'CASH'),
      otherRefunds: tenderRows
        .filter((r) => r.documentType === 'RETURN' && r.method !== 'CASH')
        .reduce((s, r) => s.plus(r.amount), new ExactDecimal(0))
        .toFixed(6),
      payIns: cashRows.find((r) => r.type === 'PAY_IN')?.amount ?? '0',
      payOuts: cashRows.find((r) => r.type === 'PAY_OUT')?.amount ?? '0',
    };
  }
}
