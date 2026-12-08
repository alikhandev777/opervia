import { sql } from 'drizzle-orm';

/**
 * Historical projection for the existing settlement writers. Initial POS tenders remain
 * included in settled_amount on the document date; unwind only later dated allocations.
 * New settlement writers must extend this projection (or replace it with an event ledger).
 */
export function historicalOpenItems(orgId: string, asOf: string) {
  return sql`
    with later_events as (
      select a.open_item_id as item_id,
             case when p.direction in ('CUSTOMER_REFUND', 'VENDOR_REFUND')
                  then -a.amount else a.amount end as amount
      from payment_allocations a
      join payments p on p.org_id = a.org_id and p.id = a.payment_id
      where a.org_id = ${orgId} and p.business_date > ${asOf}
      union all
      select debit_item_id, amount from credit_allocations
      where org_id = ${orgId} and business_date > ${asOf}
      union all
      select credit_item_id, -amount from credit_allocations
      where org_id = ${orgId} and business_date > ${asOf}
      union all
      select o.id, r.ar_reduction
      from sales_returns r
      join open_items o on o.org_id = r.org_id and o.source_type = 'sales_invoice'
        and o.source_id = r.invoice_id
      where r.org_id = ${orgId} and r.business_date > ${asOf} and r.ar_reduction <> 0
    ), later_totals as (
      select item_id, sum(amount) as amount from later_events group by item_id
    )
    select o.*, o.original_amount - o.settled_amount + coalesce(t.amount, 0) as historical_outstanding
    from open_items o left join later_totals t on t.item_id = o.id
    where o.org_id = ${orgId} and o.document_date <= ${asOf}`;
}
