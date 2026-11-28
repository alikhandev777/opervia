import { Injectable } from '@nestjs/common';
import type { Database, TransactionContext } from '@erp/db';
import { sql } from 'drizzle-orm';

type Db = Database | TransactionContext;

export type LedgerBalanceRow = {
  account_id: string;
  code: string;
  name: string;
  account_type: string;
  opening_net: string;
  period_debit: string;
  period_credit: string;
};

/**
 * Read model over POSTED journal lines (spec §14: financial statements use posted GL only).
 * Reversed entries and their reversals both count, so history before a reversal stays reproducible.
 */
@Injectable()
export class LedgerRepository {
  async balances(
    db: Db,
    orgId: string,
    fromDate: string,
    toDate: string,
  ): Promise<LedgerBalanceRow[]> {
    const result = await db.execute<LedgerBalanceRow>(sql`
      with posted as (
        select l.account_id, e.business_date, l.debit, l.credit
        from journal_lines l
        join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
        where l.org_id = ${orgId} and e.status = 'POSTED' and e.business_date <= ${toDate}
      )
      select a.id as account_id, a.code, a.name, a.account_type,
             coalesce(sum(p.debit - p.credit) filter (where p.business_date < ${fromDate}), 0)::text as opening_net,
             coalesce(sum(p.debit) filter (where p.business_date >= ${fromDate}), 0)::text as period_debit,
             coalesce(sum(p.credit) filter (where p.business_date >= ${fromDate}), 0)::text as period_credit
      from accounts a
      left join posted p on p.account_id = a.id
      where a.org_id = ${orgId} and a.is_posting
      group by a.id, a.code, a.name, a.account_type
      order by a.code`);
    return result.rows;
  }
}
