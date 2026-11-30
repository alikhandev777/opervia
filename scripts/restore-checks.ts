import { query, type Conn } from './db-tools.ts';
import type { MediaEntry } from './media-recovery.ts';

const tables = [
  'organizations',
  'users',
  'accounts',
  'journal_entries',
  'journal_lines',
  'open_items',
  'products',
  'product_variants',
  'stock_movements',
  'sales_invoices',
  'sales_returns',
  'payments',
  'payroll_runs',
  'commission_events',
  'audit_events',
] as const;

// Counts and trigger definitions are taken from the same MVCC snapshot used by pg_dump.
export function inventory(conn: Conn, snapshot?: string) {
  if (snapshot && !/^[0-9a-f-]+$/i.test(snapshot)) throw Error('Invalid PostgreSQL snapshot');
  const counts = tables.map((t) => `'${t}', (select count(*) from public."${t}")`).join(',');
  const result = query(
    conn,
    `begin isolation level repeatable read read only;
    ${snapshot ? `set transaction snapshot '${snapshot}';` : ''}
    select json_build_object('counts',json_build_object(${counts}),
    'migrations',(select json_agg(hash order by id) from drizzle.__drizzle_migrations),
    'triggers',(select json_agg(json_build_array(c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid)) order by c.relname,t.tgname)
      from pg_trigger t join pg_class c on t.tgrelid=c.oid join pg_namespace n on c.relnamespace=n.oid
      where not t.tgisinternal and n.nspname='public')); commit;`,
  );
  return JSON.parse(result) as {
    counts: Record<string, number>;
    migrations: string[];
    triggers: [string, string, string, string][];
  };
}

/** Only active media objects are required for recovery; removed records retain metadata only. */
export function mediaSnapshot(conn: Conn, snapshot?: string): MediaEntry[] {
  if (snapshot && !/^[0-9a-f-]+$/i.test(snapshot)) throw Error('Invalid PostgreSQL snapshot');
  const result = query(
    conn,
    `begin isolation level repeatable read read only;
    ${snapshot ? `set transaction snapshot '${snapshot}';` : ''}
    select coalesce(json_agg(json_build_object('key', storage_key, 'bytes', byte_size)
      order by storage_key), '[]'::json) from product_images where status='ACTIVE'; commit;`,
  );
  return JSON.parse(result) as MediaEntry[];
}

export function reconciliation(conn: Conn) {
  const result = query(
    conn,
    `select json_build_object(
    'unbalancedJournals',(select count(*) from (
      select e.org_id,e.id from journal_entries e left join journal_lines l on l.org_id=e.org_id and l.journal_entry_id=e.id
      where e.status='POSTED' group by e.org_id,e.id having count(l.id)<2 or sum(l.debit)<>sum(l.credit)) j),
    'stockMismatches',(select count(*) from (
      select org_id,warehouse_id,variant_id,sum(quantity) as q,sum(value) as v from stock_movements group by 1,2,3) m
      full join valuation_balances b using(org_id,warehouse_id,variant_id)
      where coalesce(m.q,0)<>coalesce(b.quantity,0) or coalesce(m.v,0)<>coalesce(b.value,0)),
    'lotMismatches',(select count(*) from (
      select org_id,warehouse_id,variant_id,coalesce(lot_id::text,'') as lot,sum(quantity) as q
      from stock_movements group by 1,2,3,4) m
      full join (select org_id,warehouse_id,variant_id,coalesce(lot_id::text,'') as lot,quantity
        from stock_balances) b using(org_id,warehouse_id,variant_id,lot)
      where coalesce(m.q,0)<>coalesce(b.quantity,0)),
    'inventoryGlMismatches',(select count(*) from (
      select o.id,
        coalesce((select sum(l.debit-l.credit) from journal_lines l join journal_entries e
          on e.org_id=l.org_id and e.id=l.journal_entry_id where l.org_id=o.id
          and l.account_id=m.account_id and e.status='POSTED'),0) as gl,
        coalesce((select sum(value) from valuation_balances where org_id=o.id),0)
        + coalesce((select sum(a.value) from stock_transfer_allocations a
          join stock_transfer_lines l on l.org_id=a.org_id and l.id=a.transfer_line_id
          join stock_transfers t on t.org_id=l.org_id and t.id=l.transfer_id
          where t.org_id=o.id and t.status='DISPATCHED'),0) as sub
      from organizations o left join account_mappings m on m.org_id=o.id
        and m.mapping_key='INVENTORY') balances where gl<>sub),
    'payrollControlMismatches',(select count(*) from (
      select o.id,k.key,
        coalesce((select sum(l.debit-l.credit) from journal_lines l join journal_entries e
          on e.org_id=l.org_id and e.id=l.journal_entry_id where l.org_id=o.id
          and l.account_id=m.account_id and e.status='POSTED'),0)*k.sign as gl,
        case k.key
          when 'SALARY_PAYABLE' then
            coalesce((select sum(x.net) from payroll_run_employees x join payroll_runs r
              on r.org_id=x.org_id and r.id=x.run_id where x.org_id=o.id and r.status='APPROVED'),0)
            - coalesce((select sum(amount) from payroll_payments where org_id=o.id),0)
          when 'COMMISSION_PAYABLE' then
            coalesce((select sum(amount) from commission_events where org_id=o.id),0)
            - coalesce((select sum(amount) from commission_settlements where org_id=o.id),0)
          else coalesce((select sum(amount) from employee_advances where org_id=o.id),0)
            - coalesce((select sum(amount) from advance_recoveries where org_id=o.id),0)
        end as sub
      from organizations o cross join (values ('SALARY_PAYABLE',-1),('COMMISSION_PAYABLE',-1),
        ('EMPLOYEE_ADVANCES',1)) k(key,sign)
      left join account_mappings m on m.org_id=o.id and m.mapping_key=k.key) balances where gl<>sub),
    'subledgerMismatches',(select count(*) from (
      select o.id,k.kind,m.account_id,
        coalesce((select sum(l.debit-l.credit) from journal_lines l join journal_entries e on e.org_id=l.org_id and e.id=l.journal_entry_id
          where l.org_id=o.id and l.account_id=m.account_id and e.status='POSTED'),0)*k.sign as gl,
        coalesce((select sum(i.original_amount-i.settled_amount) from open_items i where i.org_id=o.id and i.kind=k.kind),0) as sub
      from organizations o cross join (values ('AR','ACCOUNTS_RECEIVABLE',1),('AP','ACCOUNTS_PAYABLE',-1)) k(kind,key,sign)
      left join account_mappings m on m.org_id=o.id and m.mapping_key=k.key) balances
      where gl<>sub or (account_id is null and sub<>0)))`,
  );
  return JSON.parse(result) as Record<string, number>;
}
