import { Injectable } from '@nestjs/common';
import {
  cashDrawerEvents,
  parties,
  posShifts,
  salesInvoiceLines,
  salesInvoices,
  salesReturnLines,
  salesReturns,
  salesTenders,
  units,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface SalesFilters {
  q?: string;
  customerId?: string;
  shiftId?: string;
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

  async getInvoice(db: Db, orgId: string, id: string, branchId: string | null) {
    const [row] = await db
      .select({ invoice: salesInvoices, customerName: parties.name, isWalkIn: parties.isWalkIn })
      .from(salesInvoices)
      .innerJoin(parties, and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)))
      .where(and(eq(salesInvoices.orgId, orgId), eq(salesInvoices.id, id), branchId ? eq(salesInvoices.branchId, branchId) : undefined));
    if (!row) return null;
    const lines = await db
      .select({ line: salesInvoiceLines, unitCode: units.code })
      .from(salesInvoiceLines)
      .innerJoin(units, and(eq(units.orgId, salesInvoiceLines.orgId), eq(units.id, salesInvoiceLines.unitId)))
      .where(and(eq(salesInvoiceLines.orgId, orgId), eq(salesInvoiceLines.invoiceId, id)))
      .orderBy(asc(salesInvoiceLines.lineNo));
    const tenders = await this.tenders(db, orgId, 'SALE', id);
    return { ...row, lines, tenders };
  }

  tenders(db: Db, orgId: string, documentType: 'SALE' | 'RETURN', documentId: string) {
    return db
      .select()
      .from(salesTenders)
      .where(and(eq(salesTenders.orgId, orgId), eq(salesTenders.documentType, documentType), eq(salesTenders.documentId, documentId)))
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
    values: { returnedQuantity: string; returnedNet: string; returnedTax: string; returnedCogs: string; lotAllocations: unknown },
  ) {
    await tx.update(salesInvoiceLines).set(values).where(eq(salesInvoiceLines.id, lineId));
  }

  async listInvoices(db: Db, orgId: string, f: SalesFilters, page: PageRequest) {
    const where = and(
      eq(salesInvoices.orgId, orgId),
      f.branchId ? eq(salesInvoices.branchId, f.branchId) : undefined,
      f.customerId ? eq(salesInvoices.customerId, f.customerId) : undefined,
      f.shiftId ? eq(salesInvoices.shiftId, f.shiftId) : undefined,
      f.fromDate ? gte(salesInvoices.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(salesInvoices.businessDate, f.toDate) : undefined,
      f.q ? or(ilike(salesInvoices.documentNumber, likePattern(f.q.toUpperCase(), 'contains')), ilike(parties.name, likePattern(f.q, 'contains'))) : undefined,
    );
    const rows = await db
      .select({ invoice: salesInvoices, customerName: parties.name })
      .from(salesInvoices)
      .innerJoin(parties, and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)))
      .where(where)
      .orderBy(desc(salesInvoices.postedAt), desc(salesInvoices.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(salesInvoices)
      .innerJoin(parties, and(eq(parties.orgId, salesInvoices.orgId), eq(parties.id, salesInvoices.customerId)))
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  // --- Returns -----------------------------------------------------------------------------------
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
      .select({ ret: salesReturns, customerName: parties.name, invoiceNumber: salesInvoices.documentNumber })
      .from(salesReturns)
      .innerJoin(parties, and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)))
      .innerJoin(salesInvoices, and(eq(salesInvoices.orgId, salesReturns.orgId), eq(salesInvoices.id, salesReturns.invoiceId)))
      .where(and(eq(salesReturns.orgId, orgId), eq(salesReturns.id, id), branchId ? eq(salesReturns.branchId, branchId) : undefined));
    if (!row) return null;
    const lines = await db
      .select({ line: salesReturnLines, sku: salesInvoiceLines.sku, description: salesInvoiceLines.description })
      .from(salesReturnLines)
      .innerJoin(salesInvoiceLines, and(eq(salesInvoiceLines.orgId, salesReturnLines.orgId), eq(salesInvoiceLines.id, salesReturnLines.invoiceLineId)))
      .where(and(eq(salesReturnLines.orgId, orgId), eq(salesReturnLines.returnId, id)))
      .orderBy(asc(salesReturnLines.lineNo));
    const tenders = await this.tenders(db, orgId, 'RETURN', id);
    return { ...row, lines, tenders };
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
        .select({ ret: salesReturns, customerName: parties.name, invoiceNumber: salesInvoices.documentNumber })
        .from(salesReturns)
        .innerJoin(parties, and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)))
        .innerJoin(salesInvoices, and(eq(salesInvoices.orgId, salesReturns.orgId), eq(salesInvoices.id, salesReturns.invoiceId)));
    const rows = await base().where(where).orderBy(desc(salesReturns.createdAt), desc(salesReturns.id)).limit(page.pageSize).offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(salesReturns)
      .innerJoin(parties, and(eq(parties.orgId, salesReturns.orgId), eq(parties.id, salesReturns.customerId)))
      .innerJoin(salesInvoices, and(eq(salesInvoices.orgId, salesReturns.orgId), eq(salesInvoices.id, salesReturns.invoiceId)))
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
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
      .where(and(eq(salesInvoiceLines.orgId, orgId), inArray(salesInvoiceLines.invoiceId, invoiceIds)))
      .groupBy(salesInvoiceLines.invoiceId);
    return new Map(
      rows.map((r) => [r.invoiceId, Number(r.returned) === 0 ? 'NONE' : Number(r.returned) >= Number(r.sold) ? 'FULL' : 'PARTIAL'] as const),
    );
  }

  // --- Shift integration (read/lock only; the pos module owns shift writes) -----------------------
  /** Locks an OPEN shift FOR SHARE so its close waits for in-flight sales and refunds. */
  async openShiftForShare(tx: TransactionContext, orgId: string, shiftId: string) {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.orgId, orgId), eq(posShifts.id, shiftId)))
      .for('share');
    return row ?? null;
  }

  /** Cashier report figures of a shift. */
  async shiftFigures(db: Db, orgId: string, shiftId: string) {
    const tenderRows = await db
      .select({ documentType: salesTenders.documentType, method: salesTenders.method, amount: sql<string>`coalesce(sum(${salesTenders.amount}), 0)` })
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
      .select({ type: cashDrawerEvents.eventType, amount: sql<string>`coalesce(sum(${cashDrawerEvents.amount}), 0)` })
      .from(cashDrawerEvents)
      .where(and(eq(cashDrawerEvents.orgId, orgId), eq(cashDrawerEvents.shiftId, shiftId)))
      .groupBy(cashDrawerEvents.eventType);
    const tender = (documentType: string, method: string) => tenderRows.find((r) => r.documentType === documentType && r.method === method)?.amount ?? '0';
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
        .reduce((s, r) => s + Number(r.amount), 0)
        .toFixed(6),
      payIns: cashRows.find((r) => r.type === 'PAY_IN')?.amount ?? '0',
      payOuts: cashRows.find((r) => r.type === 'PAY_OUT')?.amount ?? '0',
    };
  }
}
