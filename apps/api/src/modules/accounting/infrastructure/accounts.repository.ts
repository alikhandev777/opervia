import { Injectable } from '@nestjs/common';
import {
  accountMappings,
  accounts,
  journalEntries,
  journalLines,
  type AccountRow,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface AccountFilters {
  status?: 'ACTIVE' | 'INACTIVE';
  accountType?: string;
  postingOnly?: boolean;
  q?: string;
}

@Injectable()
export class AccountsRepository {
  async list(db: Db, orgId: string, filters: AccountFilters, page: PageRequest) {
    const where = and(
      eq(accounts.orgId, orgId),
      filters.status ? eq(accounts.status, filters.status) : undefined,
      filters.accountType ? eq(accounts.accountType, filters.accountType) : undefined,
      filters.postingOnly ? eq(accounts.isPosting, true) : undefined,
      filters.q
        ? or(
            ilike(accounts.code, likePattern(filters.q, 'prefix')),
            ilike(accounts.name, likePattern(filters.q, 'contains')),
          )
        : undefined,
    );
    const rows = await db
      .select()
      .from(accounts)
      .where(where)
      .orderBy(asc(accounts.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(accounts).where(where);
    return { rows, total: Number(totalRow?.n ?? 0) };
  }

  async get(db: Db, orgId: string, id: string): Promise<AccountRow | null> {
    const [row] = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.id, id)));
    return row ?? null;
  }

  /** Locks the accounts used by a posting (FOR SHARE: blocks concurrent deactivation). */
  async lockForPosting(
    tx: TransactionContext,
    orgId: string,
    ids: string[],
  ): Promise<AccountRow[]> {
    if (!ids.length) return [];
    return tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), inArray(accounts.id, ids)))
      .orderBy(asc(accounts.id))
      .for('share');
  }

  async insert(tx: TransactionContext, values: typeof accounts.$inferInsert): Promise<AccountRow> {
    const [row] = await tx.insert(accounts).values(values).returning();
    if (!row) throw new Error('account insert failed');
    return row;
  }

  async update(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<Pick<AccountRow, 'name' | 'subtype' | 'parentId' | 'status'>>,
  ): Promise<AccountRow | null> {
    const [row] = await tx
      .update(accounts)
      .set({ ...patch, updatedAt: new Date(), version: sql`${accounts.version} + 1` })
      .where(and(eq(accounts.orgId, orgId), eq(accounts.id, id), eq(accounts.version, version)))
      .returning();
    return row ?? null;
  }

  /** Ancestor ids of an account (for cycle detection). */
  async ancestorIds(db: Db, orgId: string, id: string): Promise<string[]> {
    const result = await db.execute<{ id: string }>(sql`
      with recursive chain(id, parent_id, depth) as (
        select id, parent_id, 0 from accounts where org_id = ${orgId} and id = ${id}
        union all
        select a.id, a.parent_id, c.depth + 1 from accounts a join chain c on a.id = c.parent_id
        where a.org_id = ${orgId} and c.depth < 64
      )
      select id from chain where depth > 0`);
    return result.rows.map((r) => r.id);
  }

  async hasChildren(db: Db, orgId: string, id: string): Promise<boolean> {
    const [row] = await db
      .select({ n: count() })
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.parentId, id)));
    return Number(row?.n ?? 0) > 0;
  }

  async isMapped(db: Db, orgId: string, id: string): Promise<boolean> {
    const [row] = await db
      .select({ n: count() })
      .from(accountMappings)
      .where(and(eq(accountMappings.orgId, orgId), eq(accountMappings.accountId, id)));
    return Number(row?.n ?? 0) > 0;
  }

  async hasDraftLines(db: Db, orgId: string, id: string): Promise<boolean> {
    const [row] = await db
      .select({ n: count() })
      .from(journalLines)
      .innerJoin(
        journalEntries,
        and(
          eq(journalEntries.orgId, journalLines.orgId),
          eq(journalEntries.id, journalLines.journalEntryId),
        ),
      )
      .where(
        and(
          eq(journalLines.orgId, orgId),
          eq(journalLines.accountId, id),
          eq(journalEntries.status, 'DRAFT'),
        ),
      );
    return Number(row?.n ?? 0) > 0;
  }
}
