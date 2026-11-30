import { Injectable } from '@nestjs/common';
import {
  accounts,
  bankReconciliations,
  bankStatementLines,
  financialAccounts,
  fundTransfers,
  journalEntries,
  journalLines,
  openItems,
  parties,
  paymentAllocations,
  payments,
  type Database,
  type TransactionContext,
} from '@erp/db';
import {
  aliasedTable,
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

/** Persistence of treasury documents; balances always come from posted GL lines. */
@Injectable()
export class TreasuryRepository {
  // --- Financial accounts ------------------------------------------------------------------------
  async listAccounts(db: Db, orgId: string, id?: string) {
    return db
      .select({
        fa: financialAccounts,
        glCode: accounts.code,
        glName: accounts.name,
        balance: sql<string>`(select coalesce(sum(l.debit - l.credit), 0)::text from journal_lines l join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id where l.org_id = "financial_accounts"."org_id" and l.account_id = "financial_accounts"."gl_account_id" and e.status = 'POSTED')`,
        lastReconciledDate: sql<
          string | null
        >`(select max(r.statement_date)::text from bank_reconciliations r where r.org_id = "financial_accounts"."org_id" and r.financial_account_id = "financial_accounts"."id")`,
      })
      .from(financialAccounts)
      .innerJoin(
        accounts,
        and(
          eq(accounts.orgId, financialAccounts.orgId),
          eq(accounts.id, financialAccounts.glAccountId),
        ),
      )
      .where(and(eq(financialAccounts.orgId, orgId), id ? eq(financialAccounts.id, id) : undefined))
      .orderBy(asc(financialAccounts.code));
  }

  async lockAccounts(tx: TransactionContext, orgId: string, ids: string[]) {
    return tx
      .select()
      .from(financialAccounts)
      .where(and(eq(financialAccounts.orgId, orgId), inArray(financialAccounts.id, ids)))
      .orderBy(asc(financialAccounts.id))
      .for('update');
  }

  async glAccount(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.id, id)));
    return row ?? null;
  }

  async glAccountByCode(db: Db, orgId: string, code: string) {
    const [row] = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.code, code)));
    return row ?? null;
  }

  /** Posted GL balance (debit - credit), optionally up to and including a date. */
  async glBalance(db: Db, orgId: string, accountId: string, asOf?: string) {
    const r = await db.execute<{ net: string }>(sql`
      select coalesce(sum(l.debit - l.credit), 0)::text as net
      from journal_lines l
      join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
      where l.org_id = ${orgId} and l.account_id = ${accountId} and e.status = 'POSTED'
        ${asOf ? sql`and e.business_date <= ${asOf}` : sql``}`);
    return r.rows[0]?.net ?? '0';
  }

  async insertAccount(tx: TransactionContext, values: typeof financialAccounts.$inferInsert) {
    const [row] = await tx.insert(financialAccounts).values(values).returning();
    return row!;
  }

  async updateAccount(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    values: Partial<typeof financialAccounts.$inferInsert>,
  ) {
    const [row] = await tx
      .update(financialAccounts)
      .set({ ...values, updatedAt: new Date(), version: sql`${financialAccounts.version} + 1` })
      .where(
        and(
          eq(financialAccounts.orgId, orgId),
          eq(financialAccounts.id, id),
          eq(financialAccounts.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }

  // --- Payments ----------------------------------------------------------------------------------
  async insertPayment(
    tx: TransactionContext,
    header: typeof payments.$inferInsert,
    allocations: (typeof paymentAllocations.$inferInsert)[],
  ) {
    await tx.insert(payments).values(header);
    if (allocations.length) await tx.insert(paymentAllocations).values(allocations);
  }

  async getPayment(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select({ p: payments, partyName: parties.name, accountName: financialAccounts.name })
      .from(payments)
      .innerJoin(parties, and(eq(parties.orgId, payments.orgId), eq(parties.id, payments.partyId)))
      .innerJoin(
        financialAccounts,
        and(
          eq(financialAccounts.orgId, payments.orgId),
          eq(financialAccounts.id, payments.financialAccountId),
        ),
      )
      .where(and(eq(payments.orgId, orgId), eq(payments.id, id)));
    if (!row) return null;
    const allocations = await db
      .select({ a: paymentAllocations, documentNumber: openItems.documentNumber })
      .from(paymentAllocations)
      .innerJoin(
        openItems,
        and(
          eq(openItems.orgId, paymentAllocations.orgId),
          eq(openItems.id, paymentAllocations.openItemId),
        ),
      )
      .where(and(eq(paymentAllocations.orgId, orgId), eq(paymentAllocations.paymentId, id)))
      .orderBy(asc(openItems.documentNumber));
    return { ...row, allocations };
  }

  async listPayments(
    db: Db,
    orgId: string,
    f: {
      direction?: string;
      partyId?: string;
      financialAccountId?: string;
      fromDate?: string;
      toDate?: string;
    },
    page: PageRequest,
  ) {
    const where = and(
      eq(payments.orgId, orgId),
      f.direction ? eq(payments.direction, f.direction) : undefined,
      f.partyId ? eq(payments.partyId, f.partyId) : undefined,
      f.financialAccountId ? eq(payments.financialAccountId, f.financialAccountId) : undefined,
      f.fromDate ? gte(payments.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(payments.businessDate, f.toDate) : undefined,
    );
    const rows = await db
      .select({ p: payments, partyName: parties.name, accountName: financialAccounts.name })
      .from(payments)
      .innerJoin(parties, and(eq(parties.orgId, payments.orgId), eq(parties.id, payments.partyId)))
      .innerJoin(
        financialAccounts,
        and(
          eq(financialAccounts.orgId, payments.orgId),
          eq(financialAccounts.id, payments.financialAccountId),
        ),
      )
      .where(where)
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(payments).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  // --- Transfers ---------------------------------------------------------------------------------
  async insertTransfer(tx: TransactionContext, values: typeof fundTransfers.$inferInsert) {
    await tx.insert(fundTransfers).values(values);
  }

  async listTransfers(
    db: Db,
    orgId: string,
    f: { id?: string; financialAccountId?: string; fromDate?: string; toDate?: string },
    page: PageRequest,
  ) {
    const from = aliasedTable(financialAccounts, 'from_fa');
    const to = aliasedTable(financialAccounts, 'to_fa');
    const where = and(
      eq(fundTransfers.orgId, orgId),
      f.id ? eq(fundTransfers.id, f.id) : undefined,
      f.financialAccountId
        ? or(
            eq(fundTransfers.fromAccountId, f.financialAccountId),
            eq(fundTransfers.toAccountId, f.financialAccountId),
          )
        : undefined,
      f.fromDate ? gte(fundTransfers.businessDate, f.fromDate) : undefined,
      f.toDate ? lte(fundTransfers.businessDate, f.toDate) : undefined,
    );
    const rows = await db
      .select({ t: fundTransfers, fromName: from.name, toName: to.name })
      .from(fundTransfers)
      .innerJoin(
        from,
        and(eq(from.orgId, fundTransfers.orgId), eq(from.id, fundTransfers.fromAccountId)),
      )
      .innerJoin(to, and(eq(to.orgId, fundTransfers.orgId), eq(to.id, fundTransfers.toAccountId)))
      .where(where)
      .orderBy(desc(fundTransfers.createdAt), desc(fundTransfers.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(fundTransfers).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  // --- Bank statement and reconciliation ---------------------------------------------------------
  async listStatementLines(
    db: Db,
    orgId: string,
    accountId: string,
    status: 'UNMATCHED' | 'MATCHED' | 'ALL',
    page: PageRequest,
    id?: string,
  ) {
    const where = and(
      eq(bankStatementLines.orgId, orgId),
      eq(bankStatementLines.financialAccountId, accountId),
      id ? eq(bankStatementLines.id, id) : undefined,
      status === 'UNMATCHED' ? isNull(bankStatementLines.journalLineId) : undefined,
      status === 'MATCHED' ? sql`${bankStatementLines.journalLineId} is not null` : undefined,
    );
    const rows = await db
      .select({ line: bankStatementLines, entryNumber: journalEntries.entryNumber })
      .from(bankStatementLines)
      .leftJoin(journalLines, eq(journalLines.id, bankStatementLines.journalLineId))
      .leftJoin(
        journalEntries,
        and(
          eq(journalEntries.orgId, journalLines.orgId),
          eq(journalEntries.id, journalLines.journalEntryId),
        ),
      )
      .where(where)
      .orderBy(asc(bankStatementLines.statementDate), asc(bankStatementLines.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(bankStatementLines).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getStatementLine(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(bankStatementLines)
      .where(and(eq(bankStatementLines.orgId, orgId), eq(bankStatementLines.id, id)));
    const [row] = await (lock ? q.for('update') : q);
    return row ?? null;
  }

  async insertStatementLines(
    tx: TransactionContext,
    rows: (typeof bankStatementLines.$inferInsert)[],
  ) {
    if (!rows.length) return 0;
    const inserted = await tx
      .insert(bankStatementLines)
      .values(rows)
      .onConflictDoNothing({
        target: [
          bankStatementLines.orgId,
          bankStatementLines.financialAccountId,
          bankStatementLines.fingerprint,
        ],
      })
      .returning({ id: bankStatementLines.id });
    return inserted.length;
  }

  async setStatementMatch(tx: TransactionContext, id: string, journalLineId: string | null) {
    await tx.update(bankStatementLines).set({ journalLineId }).where(eq(bankStatementLines.id, id));
  }

  /** A posted journal line with its signed amount (debit - credit). */
  async postedJournalLine(db: Db, orgId: string, id: string) {
    const r = await db.execute<{
      id: string;
      account_id: string;
      net: string;
      entry_number: string | null;
    }>(sql`
      select l.id, l.account_id, (l.debit - l.credit)::text as net, e.entry_number
      from journal_lines l
      join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
      where l.org_id = ${orgId} and l.id = ${id} and e.status = 'POSTED'`);
    return r.rows[0] ?? null;
  }

  async journalLineOfEntry(db: Db, orgId: string, entryId: string, accountId: string) {
    const [row] = await db
      .select({ id: journalLines.id })
      .from(journalLines)
      .where(
        and(
          eq(journalLines.orgId, orgId),
          eq(journalLines.journalEntryId, entryId),
          eq(journalLines.accountId, accountId),
        ),
      );
    return row ?? null;
  }

  /** Posted lines of the GL account up to the date that no statement line (dated <= date) clears. */
  async unclearedLines(
    db: Db,
    orgId: string,
    financialAccountId: string,
    glAccountId: string,
    asOf: string,
  ) {
    const r = await db.execute<{
      journal_line_id: string;
      entry_number: string | null;
      business_date: string;
      description: string;
      net: string;
    }>(sql`
      select l.id as journal_line_id, e.entry_number, e.business_date::text as business_date,
             coalesce(l.description, e.description) as description, (l.debit - l.credit)::text as net
      from journal_lines l
      join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
      where l.org_id = ${orgId} and l.account_id = ${glAccountId} and e.status = 'POSTED'
        and e.business_date <= ${asOf}
        and not exists (
          select 1 from bank_statement_lines s
          where s.org_id = l.org_id and s.financial_account_id = ${financialAccountId}
            and s.journal_line_id = l.id and s.statement_date <= ${asOf})
      order by e.business_date, l.id`);
    return r.rows;
  }

  async unmatchedStatementCount(db: Db, orgId: string, financialAccountId: string, asOf: string) {
    const [row] = await db
      .select({ n: count() })
      .from(bankStatementLines)
      .where(
        and(
          eq(bankStatementLines.orgId, orgId),
          eq(bankStatementLines.financialAccountId, financialAccountId),
          lte(bankStatementLines.statementDate, asOf),
          isNull(bankStatementLines.journalLineId),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async clearedJournalLineIds(db: Db, orgId: string, financialAccountId: string) {
    const rows = await db
      .select({ id: bankStatementLines.journalLineId })
      .from(bankStatementLines)
      .where(
        and(
          eq(bankStatementLines.orgId, orgId),
          eq(bankStatementLines.financialAccountId, financialAccountId),
          sql`${bankStatementLines.journalLineId} is not null`,
        ),
      );
    return new Set(rows.map((r) => r.id!));
  }

  async latestReconciliation(db: Db, orgId: string, financialAccountId: string) {
    const [row] = await db
      .select()
      .from(bankReconciliations)
      .where(
        and(
          eq(bankReconciliations.orgId, orgId),
          eq(bankReconciliations.financialAccountId, financialAccountId),
        ),
      )
      .orderBy(desc(bankReconciliations.statementDate))
      .limit(1);
    return row ?? null;
  }

  async insertReconciliation(
    tx: TransactionContext,
    values: typeof bankReconciliations.$inferInsert,
  ) {
    const [row] = await tx.insert(bankReconciliations).values(values).returning();
    const cleared = await tx
      .update(bankStatementLines)
      .set({ reconciliationId: row!.id })
      .where(
        and(
          eq(bankStatementLines.orgId, values.orgId),
          eq(bankStatementLines.financialAccountId, values.financialAccountId),
          lte(bankStatementLines.statementDate, values.statementDate),
          isNull(bankStatementLines.reconciliationId),
          sql`${bankStatementLines.journalLineId} is not null`,
        ),
      )
      .returning({ id: bankStatementLines.id });
    return { row: row!, cleared: cleared.length };
  }

  async listReconciliations(
    db: Db,
    orgId: string,
    financialAccountId: string | undefined,
    page: PageRequest,
  ) {
    const where = and(
      eq(bankReconciliations.orgId, orgId),
      financialAccountId
        ? eq(bankReconciliations.financialAccountId, financialAccountId)
        : undefined,
    );
    const rows = await db
      .select({
        r: bankReconciliations,
        cleared: sql<number>`(select count(*)::int from bank_statement_lines s where s.org_id = "bank_reconciliations"."org_id" and s.reconciliation_id = "bank_reconciliations"."id")`,
      })
      .from(bankReconciliations)
      .where(where)
      .orderBy(desc(bankReconciliations.statementDate), desc(bankReconciliations.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(bankReconciliations).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }
}
