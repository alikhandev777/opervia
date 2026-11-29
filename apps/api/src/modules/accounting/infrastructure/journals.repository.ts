import { Injectable } from '@nestjs/common';
import {
  accounts,
  journalEntries,
  journalLines,
  type Database,
  type JournalEntryRow,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface JournalLineRecord {
  id: string;
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  description: string | null;
  branchId: string | null;
}

export interface JournalRecord {
  entry: JournalEntryRow;
  lines: JournalLineRecord[];
}

export interface JournalLineValues {
  accountId: string;
  debit: string;
  credit: string;
  description: string | null;
  branchId: string | null;
  partyId?: string | null;
}

export interface JournalFilters {
  status?: string;
  kind?: string;
  fromDate?: string;
  toDate?: string;
  q?: string;
}

function inBranch(branchId: string | null) {
  if (!branchId) return undefined;
  return and(
    eq(journalEntries.branchId, branchId),
    sql`not exists (
    select 1 from ${journalLines}
    where ${journalLines.orgId} = ${journalEntries.orgId}
      and ${journalLines.journalEntryId} = ${journalEntries.id}
      and ${journalLines.branchId} <> ${branchId}
  )`,
  );
}

@Injectable()
export class JournalsRepository {
  async list(
    db: Db,
    orgId: string,
    filters: JournalFilters,
    page: PageRequest,
    branchId: string | null,
  ) {
    const where = and(
      eq(journalEntries.orgId, orgId),
      inBranch(branchId),
      filters.status ? eq(journalEntries.status, filters.status) : undefined,
      filters.kind ? eq(journalEntries.kind, filters.kind) : undefined,
      filters.fromDate ? gte(journalEntries.businessDate, filters.fromDate) : undefined,
      filters.toDate ? lte(journalEntries.businessDate, filters.toDate) : undefined,
      filters.q
        ? or(
            ilike(journalEntries.entryNumber, likePattern(filters.q, 'prefix')),
            ilike(journalEntries.description, likePattern(filters.q, 'contains')),
          )
        : undefined,
    );
    const lineTotals = db
      .select({
        entryId: journalLines.journalEntryId,
        debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)`.as('debit'),
        credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)`.as('credit'),
      })
      .from(journalLines)
      .where(eq(journalLines.orgId, orgId))
      .groupBy(journalLines.journalEntryId)
      .as('line_totals');
    const rows = await db
      .select({ entry: journalEntries, debit: lineTotals.debit, credit: lineTotals.credit })
      .from(journalEntries)
      .leftJoin(lineTotals, eq(lineTotals.entryId, journalEntries.id))
      .where(where)
      .orderBy(
        desc(journalEntries.businessDate),
        desc(journalEntries.createdAt),
        desc(journalEntries.id),
      )
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(journalEntries).where(where);
    return { rows, total: Number(totalRow?.n ?? 0) };
  }

  async get(
    db: Db,
    orgId: string,
    id: string,
    branchId: string | null = null,
  ): Promise<JournalRecord | null> {
    const [entry] = await db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.id, id), inBranch(branchId)));
    if (!entry) return null;
    const lines = await this.lines(db, orgId, id);
    if (branchId && lines.some((line) => line.branchId && line.branchId !== branchId)) return null;
    return { entry, lines };
  }

  /** Locks the entry row (FOR UPDATE) and returns it with its lines. */
  async lock(
    tx: TransactionContext,
    orgId: string,
    id: string,
    branchId: string | null = null,
  ): Promise<JournalRecord | null> {
    const [entry] = await tx
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.id, id), inBranch(branchId)))
      .for('update');
    if (!entry) return null;
    const lines = await this.lines(tx, orgId, id);
    if (branchId && lines.some((line) => line.branchId && line.branchId !== branchId)) return null;
    return { entry, lines };
  }

  private lines(db: Db, orgId: string, entryId: string): Promise<JournalLineRecord[]> {
    return db
      .select({
        id: journalLines.id,
        lineNo: journalLines.lineNo,
        accountId: journalLines.accountId,
        accountCode: accounts.code,
        accountName: accounts.name,
        debit: journalLines.debit,
        credit: journalLines.credit,
        description: journalLines.description,
        branchId: journalLines.branchId,
      })
      .from(journalLines)
      .innerJoin(
        accounts,
        and(eq(accounts.orgId, journalLines.orgId), eq(accounts.id, journalLines.accountId)),
      )
      .where(and(eq(journalLines.orgId, orgId), eq(journalLines.journalEntryId, entryId)))
      .orderBy(asc(journalLines.lineNo));
  }

  async insertDraft(
    tx: TransactionContext,
    values: Omit<typeof journalEntries.$inferInsert, 'status'>,
    lines: JournalLineValues[],
  ): Promise<JournalEntryRow> {
    const [entry] = await tx
      .insert(journalEntries)
      .values({ ...values, status: 'DRAFT' })
      .returning();
    if (!entry) throw new Error('journal insert failed');
    await this.insertLines(tx, entry.orgId, entry.id, lines);
    return entry;
  }

  private async insertLines(
    tx: TransactionContext,
    orgId: string,
    entryId: string,
    lines: JournalLineValues[],
  ) {
    if (!lines.length) return;
    await tx.insert(journalLines).values(
      lines.map((line, index) => ({
        orgId,
        journalEntryId: entryId,
        lineNo: index + 1,
        ...line,
      })),
    );
  }

  async replaceLines(
    tx: TransactionContext,
    orgId: string,
    entryId: string,
    lines: JournalLineValues[],
  ) {
    await tx
      .delete(journalLines)
      .where(and(eq(journalLines.orgId, orgId), eq(journalLines.journalEntryId, entryId)));
    await this.insertLines(tx, orgId, entryId, lines);
  }

  /** Optimistic update of a DRAFT header. */
  async updateDraft(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<Pick<JournalEntryRow, 'businessDate' | 'description' | 'branchId' | 'status'>>,
  ): Promise<JournalEntryRow | null> {
    const [row] = await tx
      .update(journalEntries)
      .set({ ...patch, updatedAt: new Date(), version: sql`${journalEntries.version} + 1` })
      .where(
        and(
          eq(journalEntries.orgId, orgId),
          eq(journalEntries.id, id),
          eq(journalEntries.version, version),
          eq(journalEntries.status, 'DRAFT'),
        ),
      )
      .returning();
    return row ?? null;
  }

  async markPosted(
    tx: TransactionContext,
    orgId: string,
    id: string,
    values: {
      entryNumber: string;
      fiscalPeriodId: string;
      totalDebit: string;
      totalCredit: string;
      postedBy: string;
    },
  ): Promise<void> {
    await tx
      .update(journalEntries)
      .set({
        ...values,
        status: 'POSTED',
        postedAt: new Date(),
        updatedAt: new Date(),
        version: sql`${journalEntries.version} + 1`,
      })
      .where(
        and(
          eq(journalEntries.orgId, orgId),
          eq(journalEntries.id, id),
          eq(journalEntries.status, 'DRAFT'),
        ),
      );
  }

  /** The only change allowed on a POSTED entry (also permitted by the DB guard trigger). */
  async linkReversal(
    tx: TransactionContext,
    orgId: string,
    originalId: string,
    reversalId: string,
  ): Promise<void> {
    await tx
      .update(journalEntries)
      .set({
        reversedByEntryId: reversalId,
        updatedAt: new Date(),
        version: sql`${journalEntries.version} + 1`,
      })
      .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.id, originalId)));
  }

  async hasPostedEntries(db: Db, orgId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.status, 'POSTED')))
      .limit(1);
    return Boolean(row);
  }
}
