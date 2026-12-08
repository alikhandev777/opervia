import { Injectable } from '@nestjs/common';
import type { Database, TransactionContext } from '@erp/db';
import { sql, type SQL } from 'drizzle-orm';
import { historicalOpenItems } from './historical-open-items.ts';

type Db = Database | TransactionContext;

export type LedgerLineRow = {
  journal_line_id: string;
  journal_entry_id: string;
  entry_number: string | null;
  business_date: string;
  description: string;
  source_type: string | null;
  source_id: string | null;
  party_name: string | null;
  debit: string;
  credit: string;
};

export type AccountNetRow = {
  account_id: string;
  code: string;
  name: string;
  account_type: string;
  subtype: string | null;
  root_code: string;
  net: string;
};

export type CashEntryRow = {
  journal_entry_id: string;
  source_type: string | null;
  source_event: string | null;
  cash_net: string;
  has_equity: boolean;
};

export type OutstandingRow = {
  id: string;
  party_id: string;
  party_code: string;
  party_name: string;
  document_number: string;
  document_date: string;
  due_date: string;
  original_amount: string;
  outstanding: string;
};

/** Read models over POSTED journal lines and open items for financial reports (spec §12.3, §14). */
@Injectable()
export class FinancialReportsRepository {
  private filters(f: { partyId?: string | null; branchId?: string | null }): SQL {
    return sql`${f.partyId ? sql`and l.party_id = ${f.partyId}` : sql``} ${
      f.branchId ? sql`and l.branch_id = ${f.branchId}` : sql``
    }`;
  }

  async openingNet(
    db: Db,
    orgId: string,
    accountIds: string[],
    beforeDate: string,
    f: { partyId?: string | null; branchId?: string | null } = {},
  ): Promise<string> {
    if (!accountIds.length) return '0';
    const r = await db.execute<{ net: string }>(sql`
      select coalesce(sum(l.debit - l.credit), 0)::text as net
      from journal_lines l
      join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
      where l.org_id = ${orgId} and e.status = 'POSTED' and e.business_date < ${beforeDate}
        and l.account_id in (${sql.join(
          accountIds.map((a) => sql`${a}`),
          sql`, `,
        )}) ${this.filters(f)}`);
    return r.rows[0]?.net ?? '0';
  }

  async ledgerLines(
    db: Db,
    orgId: string,
    accountId: string,
    fromDate: string,
    toDate: string,
    f: { partyId?: string | null; branchId?: string | null } = {},
  ): Promise<LedgerLineRow[]> {
    const r = await db.execute<LedgerLineRow>(sql`
      select l.id as journal_line_id, e.id as journal_entry_id, e.entry_number,
             e.business_date::text as business_date,
             coalesce(l.description, e.description) as description,
             e.source_type, e.source_id, p.name as party_name,
             l.debit::text as debit, l.credit::text as credit
      from journal_lines l
      join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
      left join parties p on p.org_id = l.org_id and p.id = l.party_id
      where l.org_id = ${orgId} and e.status = 'POSTED' and l.account_id = ${accountId}
        and e.business_date between ${fromDate} and ${toDate} ${this.filters(f)}
      order by e.business_date, e.posted_at, e.id, l.line_no`);
    return r.rows;
  }

  /** Net (debit - credit) per posting account in a date range (fromDate null = from the start). */
  async accountNets(
    db: Db,
    orgId: string,
    fromDate: string | null,
    toDate: string,
    opts: { excludeSourceType?: string } = {},
  ): Promise<AccountNetRow[]> {
    const r = await db.execute<AccountNetRow>(sql`
      with recursive tree as (
        select id, code as root_code from accounts where org_id = ${orgId} and parent_id is null
        union all
        select a.id, t.root_code from accounts a join tree t on a.parent_id = t.id
        where a.org_id = ${orgId}
      ), posted as (
        select l.account_id, l.debit, l.credit
        from journal_lines l
        join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
        where l.org_id = ${orgId} and e.status = 'POSTED' and e.business_date <= ${toDate}
          ${fromDate ? sql`and e.business_date >= ${fromDate}` : sql``}
          ${
            opts.excludeSourceType
              ? sql`and e.source_type is distinct from ${opts.excludeSourceType}`
              : sql``
          }
      )
      select a.id as account_id, a.code, a.name, a.account_type, a.subtype,
             coalesce(t.root_code, a.code) as root_code,
             coalesce(sum(p.debit - p.credit), 0)::text as net
      from accounts a
      left join tree t on t.id = a.id
      left join posted p on p.account_id = a.id
      where a.org_id = ${orgId} and a.is_posting
      group by a.id, a.code, a.name, a.account_type, a.subtype, t.root_code
      order by a.code`);
    return r.rows;
  }

  /** Per journal entry: net movement on the given cash accounts and whether equity is involved. */
  async cashEntries(
    db: Db,
    orgId: string,
    cashAccountIds: string[],
    fromDate: string,
    toDate: string,
  ): Promise<CashEntryRow[]> {
    if (!cashAccountIds.length) return [];
    const ids = sql.join(
      cashAccountIds.map((a) => sql`${a}`),
      sql`, `,
    );
    const r = await db.execute<CashEntryRow>(sql`
      select e.id as journal_entry_id, e.source_type, e.source_event,
             coalesce(sum(l.debit - l.credit) filter (where l.account_id in (${ids})), 0)::text as cash_net,
             bool_or(a.account_type = 'EQUITY') as has_equity
      from journal_entries e
      join journal_lines l on l.org_id = e.org_id and l.journal_entry_id = e.id
      join accounts a on a.org_id = l.org_id and a.id = l.account_id
      where e.org_id = ${orgId} and e.status = 'POSTED'
        and e.business_date between ${fromDate} and ${toDate}
      group by e.id, e.source_type, e.source_event
      having coalesce(sum(l.debit - l.credit) filter (where l.account_id in (${ids})), 0) <> 0`);
    return r.rows;
  }

  async outstanding(db: Db, orgId: string, kind: 'AR' | 'AP', asOf: string, partyId?: string) {
    const r = await db.execute<OutstandingRow>(sql`
      select o.id, o.party_id, p.code as party_code, p.name as party_name, o.document_number,
             o.document_date::text as document_date, o.due_date::text as due_date,
             o.original_amount::text as original_amount,
             o.historical_outstanding::text as outstanding
      from (${historicalOpenItems(orgId, asOf)}) o
      join parties p on p.org_id = o.org_id and p.id = o.party_id
      where o.kind = ${kind} and o.historical_outstanding <> 0
        ${partyId ? sql`and o.party_id = ${partyId}` : sql``}
      order by p.name, p.id, o.due_date, o.id`);
    return r.rows;
  }

  async subledgerTotal(db: Db, orgId: string, kind: 'AR' | 'AP', asOf: string): Promise<string> {
    const r = await db.execute<{ total: string }>(sql`
      select coalesce(sum(historical_outstanding), 0)::text as total
      from (${historicalOpenItems(orgId, asOf)}) o where kind = ${kind}`);
    return r.rows[0]?.total ?? '0';
  }

  async party(db: Db, orgId: string, partyId: string) {
    const r = await db.execute<{
      id: string;
      code: string;
      name: string;
      is_customer: boolean;
      is_vendor: boolean;
      status: string;
    }>(sql`
      select id, code, name, is_customer, is_vendor, status from parties where org_id = ${orgId} and id = ${partyId}`);
    return r.rows[0] ?? null;
  }

  async account(db: Db, orgId: string, accountId: string) {
    const r = await db.execute<{ id: string; code: string; name: string; is_posting: boolean }>(sql`
      select id, code, name, is_posting from accounts where org_id = ${orgId} and id = ${accountId}`);
    return r.rows[0] ?? null;
  }

  async period(db: Db, orgId: string, id: string) {
    const r = await db.execute<{
      id: string;
      start_date: string;
      end_date: string;
      status: string;
    }>(sql`
      select id, start_date::text as start_date, end_date::text as end_date, status
      from fiscal_periods where org_id = ${orgId} and id = ${id}`);
    return r.rows[0] ?? null;
  }
}
