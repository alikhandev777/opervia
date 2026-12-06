import { Injectable } from '@nestjs/common';
import type { ReportCatalog, ReportColumn, ReportDefinition, ReportTable } from '@erp/contracts';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { sql, type SQL } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';

type ReportId = ReportTable['reportId'];
type Row = Record<string, string | null>;
type Param = ReportDefinition['parameters'][number];
const d = (v: string | number) => new ExactDecimal(v);
const MAX_ROWS = 50_000;

export interface ReportQuery {
  fromDate?: string | undefined;
  toDate?: string | undefined;
  asOf?: string | undefined;
  groupBy?: string | undefined;
  warehouseId?: string | undefined;
  days?: number | undefined;
}

interface Ctx {
  orgId: string;
  branchId: string | null;
  tz: string;
  from: string;
  to: string;
  asOf: string;
  days: number;
  groupBy: string;
  warehouseId: string | null;
  cost: boolean;
}

interface Column extends ReportColumn {
  /** Totals: SUM (default for numbers), NONE, or derived from other totals. */
  total?:
    'sum' | 'none' | ((t: Record<string, InstanceType<typeof ExactDecimal>>) => string | null);
  cost?: boolean;
}

interface Definition {
  id: ReportId;
  title: string;
  category: ReportDefinition['category'];
  description: string;
  permission: string;
  parameters: Param[];
  groupByOptions?: string[];
  columns: (c: Ctx) => Column[];
  query: (c: Ctx) => SQL;
  scope: (c: Ctx) => string;
}

const pct = (num: string, den: string) => (t: Record<string, InstanceType<typeof ExactDecimal>>) =>
  t[den] && !t[den].isZero() ? t[num]!.div(t[den]!).times(100).toFixed(2) : null;

const branchFilter = (c: Ctx, column: SQL) =>
  c.branchId ? sql`and ${column} = ${c.branchId}` : sql``;

/** Sales line dimension expressions (key + label). */
const DIMENSIONS: Record<string, { key: SQL; label: SQL }> = {
  product: { key: sql`v.id::text`, label: sql`v.sku || ' · ' || p.name` },
  category: { key: sql`coalesce(c.id::text, '-')`, label: sql`coalesce(c.name, '(no category)')` },
  brand: { key: sql`coalesce(b.id::text, '-')`, label: sql`coalesce(b.name, '(no brand)')` },
  customer: { key: sql`cu.id::text`, label: sql`cu.name` },
  salesperson: {
    key: sql`coalesce(u.id::text, '-')`,
    label: sql`coalesce(u.display_name, '(none)')`,
  },
  branch: { key: sql`br.id::text`, label: sql`br.name` },
  register: { key: sql`coalesce(rg.id::text, '-')`, label: sql`coalesce(rg.code, 'Back office')` },
};

const PERIOD_BUCKETS: Record<string, { invoice: (c: Ctx) => SQL; ret: (c: Ctx) => SQL }> = {
  day: {
    invoice: () => sql`to_char(si.business_date, 'YYYY-MM-DD')`,
    ret: () => sql`to_char(sr.business_date, 'YYYY-MM-DD')`,
  },
  month: {
    invoice: () => sql`to_char(si.business_date, 'YYYY-MM')`,
    ret: () => sql`to_char(sr.business_date, 'YYYY-MM')`,
  },
  hour: {
    invoice: (c) => sql`to_char(si.posted_at at time zone ${c.tz}, 'HH24') || ':00'`,
    ret: (c) => sql`to_char(sr.created_at at time zone ${c.tz}, 'HH24') || ':00'`,
  },
};

const DEFINITIONS: Definition[] = [
  {
    id: 'sales-by-period',
    title: 'Sales by period',
    category: 'SALES',
    description: 'Invoices, discounts, net, tax and returns by day, month or hour of day.',
    permission: 'sales.read',
    parameters: ['fromDate', 'toDate', 'groupBy'],
    groupByOptions: ['day', 'month', 'hour'],
    scope: (c) =>
      `Posted sales invoices and returns by business date ${c.from} to ${c.to}, grouped by ${c.groupBy}. Returns count on the return date.`,
    columns: () => [
      { key: 'period', label: 'Period', type: 'text' },
      { key: 'invoices', label: 'Invoices', type: 'integer' },
      { key: 'beforeDiscount', label: 'Before discount', type: 'money' },
      { key: 'discount', label: 'Discount', type: 'money' },
      { key: 'net', label: 'Net', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' },
      { key: 'gross', label: 'Total incl. tax', type: 'money' },
      { key: 'returns', label: 'Returns (net)', type: 'money' },
      { key: 'netSales', label: 'Net sales', type: 'money' },
      {
        key: 'avgTicket',
        label: 'Average ticket',
        type: 'money',
        total: (t) =>
          t.invoices && !t.invoices.isZero() ? t.net!.div(t.invoices!).toFixed(6) : null,
      },
    ],
    query: (c) => {
      const b = PERIOD_BUCKETS[c.groupBy] ?? PERIOD_BUCKETS.day!;
      return sql`
        with s as (
          select ${b.invoice(c)} as period, count(*) as invoices, sum(si.line_amount_total) as before_discount,
                 sum(si.discount_total) as discount, sum(si.net_total) as net, sum(si.tax_total) as tax,
                 sum(si.gross_total) as gross
          from sales_invoices si
          where si.org_id = ${c.orgId} and si.business_date between ${c.from} and ${c.to}
            ${branchFilter(c, sql`si.branch_id`)}
          group by 1),
        r as (
          select ${b.ret(c)} as period, sum(sr.net_total) as returns
          from sales_returns sr
          where sr.org_id = ${c.orgId} and sr.business_date between ${c.from} and ${c.to}
            ${branchFilter(c, sql`sr.branch_id`)}
          group by 1)
        select coalesce(s.period, r.period) as "period", coalesce(s.invoices, 0)::text as "invoices",
               coalesce(s.before_discount, 0)::text as "beforeDiscount", coalesce(s.discount, 0)::text as "discount",
               coalesce(s.net, 0)::text as "net", coalesce(s.tax, 0)::text as "tax", coalesce(s.gross, 0)::text as "gross",
               coalesce(r.returns, 0)::text as "returns",
               (coalesce(s.net, 0) - coalesce(r.returns, 0))::text as "netSales",
               case when coalesce(s.invoices, 0) = 0 then null else (s.net / s.invoices)::text end as "avgTicket"
        from s full join r on r.period = s.period
        order by 1`;
    },
  },
  {
    id: 'sales-by-dimension',
    title: 'Sales analysis',
    category: 'SALES',
    description:
      'Quantity, net sales, returns, cost and gross profit by product, category, brand, customer, salesperson, branch or register.',
    permission: 'sales.read',
    parameters: ['fromDate', 'toDate', 'groupBy'],
    groupByOptions: Object.keys(DIMENSIONS),
    scope: (c) =>
      `Posted sales lines dated ${c.from} to ${c.to}, grouped by ${c.groupBy}. Returns are netted against the original sale line. Quantities in base units.`,
    columns: () => [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'quantity', label: 'Quantity', type: 'quantity' },
      { key: 'net', label: 'Net', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' },
      { key: 'returnedNet', label: 'Returned net', type: 'money' },
      { key: 'netSales', label: 'Net sales', type: 'money' },
      { key: 'cogs', label: 'Net cost', type: 'money', cost: true },
      { key: 'profit', label: 'Gross profit', type: 'money', cost: true },
      {
        key: 'margin',
        label: 'Margin %',
        type: 'percent',
        cost: true,
        total: pct('profit', 'netSales'),
      },
    ],
    query: (c) => {
      const dim = DIMENSIONS[c.groupBy] ?? DIMENSIONS.product!;
      return sql`
        with documents as (
          select l.org_id, l.variant_id, si.branch_id, si.customer_id, si.salesperson_user_id, si.register_id,
            si.business_date, l.base_quantity - l.returned_quantity * l.unit_factor as quantity,
            l.net, l.tax, l.returned_net, l.cogs - l.returned_cogs as cogs
          from sales_invoice_lines l join sales_invoices si on si.org_id=l.org_id and si.id=l.invoice_id
          where l.org_id=${c.orgId}
          union all
          select l.org_id, l.variant_id, sr.branch_id, sr.customer_id, (sr.receipt_snapshot->>'salespersonUserId')::uuid,
            null::uuid, sr.business_date, -l.base_quantity, 0::numeric, 0::numeric, l.net, -l.cogs
          from sales_return_lines l join sales_returns sr on sr.org_id=l.org_id and sr.id=l.return_id
          where l.org_id=${c.orgId} and sr.invoice_id is null
        )
        select ${dim.label} as "name",
               sum(si.quantity)::text as "quantity",
               sum(si.net)::text as "net", sum(si.tax)::text as "tax", sum(si.returned_net)::text as "returnedNet",
               sum(si.net - si.returned_net)::text as "netSales",
               sum(si.cogs)::text as "cogs",
               sum(si.net - si.returned_net - si.cogs)::text as "profit",
               case when sum(si.net - si.returned_net) = 0 then null
                    else (sum(si.net - si.returned_net - si.cogs) * 100 / sum(si.net - si.returned_net))::text end as "margin"
        from documents si
        join product_variants v on v.org_id = si.org_id and v.id = si.variant_id
        join products p on p.org_id = v.org_id and p.id = v.product_id
        left join categories c on c.org_id = p.org_id and c.id = p.category_id
        left join brands b on b.org_id = p.org_id and b.id = p.brand_id
        join parties cu on cu.org_id = si.org_id and cu.id = si.customer_id
        left join users u on u.id = si.salesperson_user_id
        join branches br on br.org_id = si.org_id and br.id = si.branch_id
        left join registers rg on rg.org_id = si.org_id and rg.id = si.register_id
        where si.org_id = ${c.orgId} and si.business_date between ${c.from} and ${c.to}
          ${branchFilter(c, sql`si.branch_id`)}
        group by ${dim.key}, ${dim.label}
        order by sum(si.net - si.returned_net) desc, 1`;
    },
  },
  {
    id: 'tender-summary',
    title: 'Tender summary',
    category: 'SALES',
    description: 'Receipts and refunds by payment method, plus customer credit given at sale.',
    permission: 'sales.read',
    parameters: ['fromDate', 'toDate'],
    scope: (c) => `Sale tenders and return refunds by document business date ${c.from} to ${c.to}.`,
    columns: () => [
      { key: 'method', label: 'Method', type: 'text' },
      { key: 'received', label: 'Received', type: 'money' },
      { key: 'refunded', label: 'Refunded', type: 'money' },
      { key: 'net', label: 'Net', type: 'money' },
    ],
    query: (c) => sql`
      with t as (
        select st.method, st.document_type, st.amount
        from sales_tenders st
        left join sales_invoices si on st.document_type = 'SALE' and si.org_id = st.org_id and si.id = st.document_id
        left join sales_returns sr on st.document_type = 'RETURN' and sr.org_id = st.org_id and sr.id = st.document_id
        where st.org_id = ${c.orgId}
          and coalesce(si.business_date, sr.business_date) between ${c.from} and ${c.to}
          ${c.branchId ? sql`and coalesce(si.branch_id, sr.branch_id) = ${c.branchId}` : sql``}
        union all
        select 'CREDIT', 'SALE', si.credit_amount from sales_invoices si
        where si.org_id = ${c.orgId} and si.credit_amount > 0 and si.business_date between ${c.from} and ${c.to}
          ${branchFilter(c, sql`si.branch_id`)})
      select method as "method",
             coalesce(sum(amount) filter (where document_type = 'SALE'), 0)::text as "received",
             coalesce(sum(amount) filter (where document_type = 'RETURN'), 0)::text as "refunded",
             (coalesce(sum(amount) filter (where document_type = 'SALE'), 0) - coalesce(sum(amount) filter (where document_type = 'RETURN'), 0))::text as "net"
      from t group by method order by method`,
  },
  {
    id: 'stock-valuation',
    title: 'Stock valuation as of date',
    category: 'INVENTORY',
    description:
      'Quantity and carrying value per item and warehouse from posted stock movements up to the cutoff.',
    permission: 'inventory.read',
    parameters: ['asOf', 'warehouseId'],
    scope: (c) =>
      `Sum of posted stock movements dated on or before ${c.asOf}${c.warehouseId ? ' for one warehouse' : ''}. Historical value uses movement values, not today's average cost.`,
    columns: () => [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'product', label: 'Product', type: 'text' },
      { key: 'warehouse', label: 'Warehouse', type: 'text' },
      { key: 'quantity', label: 'Quantity', type: 'quantity' },
      { key: 'value', label: 'Value', type: 'money', cost: true },
      {
        key: 'unitCost',
        label: 'Average cost',
        type: 'money',
        cost: true,
        total: 'none',
      },
    ],
    query: (c) => sql`
      select v.sku as "sku", p.name as "product", w.code as "warehouse",
             sum(m.quantity)::text as "quantity", sum(m.value)::text as "value",
             case when sum(m.quantity) = 0 then null else (sum(m.value) / sum(m.quantity))::text end as "unitCost"
      from stock_movements m
      join product_variants v on v.org_id = m.org_id and v.id = m.variant_id
      join products p on p.org_id = v.org_id and p.id = v.product_id
      join warehouses w on w.org_id = m.org_id and w.id = m.warehouse_id
      where m.org_id = ${c.orgId} and m.business_date <= ${c.asOf}
        ${c.warehouseId ? sql`and m.warehouse_id = ${c.warehouseId}` : sql``}
        ${branchFilter(c, sql`w.branch_id`)}
      group by v.id, v.sku, p.name, w.id, w.code
      having sum(m.quantity) <> 0 or sum(m.value) <> 0
      order by v.sku, w.code`,
  },
  {
    id: 'expiry',
    title: 'Expired and near-expiry stock',
    category: 'INVENTORY',
    description: 'Lots on hand that are expired or expire within the given number of days.',
    permission: 'inventory.read',
    parameters: ['asOf', 'days', 'warehouseId'],
    scope: (c) =>
      `Current lot balances expiring on or before ${c.asOf} + ${c.days} days. Expired stock is never sellable.`,
    columns: () => [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'product', label: 'Product', type: 'text' },
      { key: 'lot', label: 'Lot', type: 'text' },
      { key: 'expiryDate', label: 'Expiry', type: 'date' },
      { key: 'warehouse', label: 'Warehouse', type: 'text' },
      { key: 'quantity', label: 'On hand', type: 'quantity' },
      { key: 'daysLeft', label: 'Days left', type: 'integer', total: 'none' },
      { key: 'status', label: 'Status', type: 'text' },
    ],
    query: (c) => sql`
      select v.sku as "sku", p.name as "product", l.lot_number as "lot", l.expiry_date::text as "expiryDate",
             w.code as "warehouse", sum(s.quantity)::text as "quantity",
             (l.expiry_date - ${c.asOf}::date)::text as "daysLeft",
             case when l.expiry_date < ${c.asOf}::date then 'EXPIRED' else 'NEAR_EXPIRY' end as "status"
      from stock_balances s
      join inventory_lots l on l.org_id = s.org_id and l.id = s.lot_id
      join product_variants v on v.org_id = s.org_id and v.id = s.variant_id
      join products p on p.org_id = v.org_id and p.id = v.product_id
      join warehouses w on w.org_id = s.org_id and w.id = s.warehouse_id
      where s.org_id = ${c.orgId} and s.quantity > 0 and l.expiry_date is not null
        and l.expiry_date <= ${c.asOf}::date + ${c.days}::int
        ${c.warehouseId ? sql`and s.warehouse_id = ${c.warehouseId}` : sql``}
        ${branchFilter(c, sql`w.branch_id`)}
      group by v.sku, p.name, l.id, l.lot_number, l.expiry_date, w.code
      order by l.expiry_date, v.sku`,
  },
  {
    id: 'low-stock',
    title: 'Low stock and reorder',
    category: 'INVENTORY',
    description: 'Stock items at or below their reorder level, with a suggested order quantity.',
    permission: 'inventory.read',
    parameters: ['warehouseId'],
    scope: (c) =>
      `Current on-hand stock${c.warehouseId ? ' in one warehouse' : ' across warehouses'} compared with product reorder levels.`,
    columns: () => [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'product', label: 'Product', type: 'text' },
      { key: 'onHand', label: 'On hand', type: 'quantity' },
      { key: 'reorderLevel', label: 'Reorder level', type: 'quantity', total: 'none' },
      { key: 'suggested', label: 'Suggested order', type: 'quantity' },
    ],
    query: (c) => sql`
      with stock as (
        select s.variant_id, sum(s.quantity) as on_hand
        from stock_balances s join warehouses w on w.org_id = s.org_id and w.id = s.warehouse_id
        where s.org_id = ${c.orgId} ${c.warehouseId ? sql`and s.warehouse_id = ${c.warehouseId}` : sql``}
          ${branchFilter(c, sql`w.branch_id`)}
        group by s.variant_id)
      select v.sku as "sku", p.name as "product", coalesce(st.on_hand, 0)::text as "onHand",
             p.reorder_level::text as "reorderLevel",
             greatest(coalesce(p.reorder_quantity, 0), p.reorder_level - coalesce(st.on_hand, 0))::text as "suggested"
      from product_variants v
      join products p on p.org_id = v.org_id and p.id = v.product_id
      left join stock st on st.variant_id = v.id
      where v.org_id = ${c.orgId} and v.status = 'ACTIVE' and p.status = 'ACTIVE' and p.product_type = 'STOCK'
        and p.reorder_level is not null and coalesce(st.on_hand, 0) <= p.reorder_level
      order by coalesce(st.on_hand, 0) - p.reorder_level, v.sku`,
  },
  {
    id: 'dead-stock',
    title: 'Dead and slow stock',
    category: 'INVENTORY',
    description: 'Items on hand with no sale in the given number of days.',
    permission: 'inventory.read',
    parameters: ['asOf', 'days', 'warehouseId'],
    scope: (c) =>
      `On-hand items whose last sale issue is before ${c.asOf} minus ${c.days} days (or never sold).`,
    columns: () => [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'product', label: 'Product', type: 'text' },
      { key: 'onHand', label: 'On hand', type: 'quantity' },
      { key: 'value', label: 'Value', type: 'money', cost: true },
      { key: 'lastSale', label: 'Last sale', type: 'date' },
      { key: 'daysSinceSale', label: 'Days since sale', type: 'integer', total: 'none' },
    ],
    query: (c) => sql`
      with m as (
        select m.variant_id, sum(m.quantity) as qty, sum(m.value) as value,
               max(m.business_date) filter (where m.movement_type = 'SALE_ISSUE') as last_sale
        from stock_movements m join warehouses w on w.org_id = m.org_id and w.id = m.warehouse_id
        where m.org_id = ${c.orgId} and m.business_date <= ${c.asOf}
          ${c.warehouseId ? sql`and m.warehouse_id = ${c.warehouseId}` : sql``}
          ${branchFilter(c, sql`w.branch_id`)}
        group by m.variant_id)
      select v.sku as "sku", p.name as "product", m.qty::text as "onHand", m.value::text as "value",
             m.last_sale::text as "lastSale",
             case when m.last_sale is null then null else (${c.asOf}::date - m.last_sale)::text end as "daysSinceSale"
      from m
      join product_variants v on v.org_id = ${c.orgId} and v.id = m.variant_id
      join products p on p.org_id = v.org_id and p.id = v.product_id
      where m.qty > 0 and (m.last_sale is null or m.last_sale < ${c.asOf}::date - ${c.days}::int)
      order by m.last_sale nulls first, v.sku`,
  },
  {
    id: 'purchase-order-status',
    title: 'Purchase order fulfilment',
    category: 'PURCHASING',
    description: 'Ordered versus received quantities per purchase order.',
    permission: 'purchasing.read',
    parameters: ['fromDate', 'toDate'],
    scope: (c) => `Purchase orders dated ${c.from} to ${c.to}; quantities in base units.`,
    columns: () => [
      { key: 'number', label: 'Order', type: 'text' },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'vendor', label: 'Vendor', type: 'text' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'ordered', label: 'Ordered', type: 'quantity' },
      { key: 'received', label: 'Received', type: 'quantity' },
      {
        key: 'fulfilment',
        label: 'Fulfilment %',
        type: 'percent',
        total: pct('received', 'ordered'),
      },
    ],
    query: (c) => sql`
      select po.document_number as "number", po.business_date::text as "date", pa.name as "vendor", po.status as "status",
             sum(l.ordered_quantity * l.unit_factor)::text as "ordered",
             sum(l.received_quantity * l.unit_factor)::text as "received",
             case when sum(l.ordered_quantity) = 0 then null
                  else (sum(l.received_quantity * l.unit_factor) * 100 / sum(l.ordered_quantity * l.unit_factor))::text end as "fulfilment"
      from purchase_orders po
      join purchase_order_lines l on l.org_id = po.org_id and l.purchase_order_id = po.id
      join parties pa on pa.org_id = po.org_id and pa.id = po.vendor_id
      where po.org_id = ${c.orgId} and po.business_date between ${c.from} and ${c.to}
        ${branchFilter(c, sql`po.branch_id`)}
      group by po.id, po.document_number, po.business_date, pa.name, po.status
      order by po.business_date, po.document_number`,
  },
  {
    id: 'grni-open',
    title: 'Goods received not invoiced',
    category: 'PURCHASING',
    description: 'Posted receipt lines not yet matched to a supplier invoice.',
    permission: 'purchasing.read',
    parameters: [],
    scope: () =>
      'Posted goods receipt lines with accepted quantity not yet invoiced or returned unbilled.',
    columns: () => [
      { key: 'number', label: 'Receipt', type: 'text' },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'vendor', label: 'Vendor', type: 'text' },
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'accepted', label: 'Accepted', type: 'quantity' },
      { key: 'invoiced', label: 'Invoiced', type: 'quantity' },
      { key: 'open', label: 'Open', type: 'quantity' },
      { key: 'openValue', label: 'Open value', type: 'money', cost: true },
    ],
    query: (c) => sql`
      select g.document_number as "number", g.business_date::text as "date", pa.name as "vendor", v.sku as "sku",
             l.accepted_quantity::text as "accepted", l.invoiced_quantity::text as "invoiced",
             (l.accepted_quantity - l.invoiced_quantity - l.returned_unbilled_quantity)::text as "open",
             (l.receipt_value - l.grni_relieved_value)::text as "openValue"
      from goods_receipt_lines l
      join goods_receipts g on g.org_id = l.org_id and g.id = l.goods_receipt_id
      join parties pa on pa.org_id = g.org_id and pa.id = g.vendor_id
      join product_variants v on v.org_id = l.org_id and v.id = l.variant_id
      where l.org_id = ${c.orgId} and g.status = 'POSTED'
        and l.accepted_quantity - l.invoiced_quantity - l.returned_unbilled_quantity > 0
        ${branchFilter(c, sql`g.branch_id`)}
      order by g.business_date, g.document_number, l.line_no`,
  },
  {
    id: 'purchases-by-vendor',
    title: 'Purchases by vendor',
    category: 'PURCHASING',
    description: 'Posted supplier invoices and billed returns per vendor.',
    permission: 'purchasing.read',
    parameters: ['fromDate', 'toDate'],
    scope: (c) => `Posted supplier invoices and purchase returns dated ${c.from} to ${c.to}.`,
    columns: () => [
      { key: 'vendor', label: 'Vendor', type: 'text' },
      { key: 'invoices', label: 'Invoices', type: 'integer' },
      { key: 'net', label: 'Net', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' },
      { key: 'gross', label: 'Gross', type: 'money' },
      { key: 'returns', label: 'Returns', type: 'money' },
      { key: 'netPurchases', label: 'Net purchases', type: 'money' },
    ],
    query: (c) => sql`
      with i as (
        select vendor_id, count(*) as invoices, sum(net_total) as net, sum(tax_total) as tax, sum(gross_total) as gross
        from purchase_invoices where org_id = ${c.orgId} and status = 'POSTED' and business_date between ${c.from} and ${c.to}
          ${branchFilter(c, sql`branch_id`)}
        group by vendor_id),
      r as (
        select vendor_id, sum(credit_total) as returns
        from purchase_returns where org_id = ${c.orgId} and status = 'POSTED' and business_date between ${c.from} and ${c.to}
          ${branchFilter(c, sql`branch_id`)}
        group by vendor_id)
      select pa.name as "vendor", coalesce(i.invoices, 0)::text as "invoices", coalesce(i.net, 0)::text as "net",
             coalesce(i.tax, 0)::text as "tax", coalesce(i.gross, 0)::text as "gross", coalesce(r.returns, 0)::text as "returns",
             (coalesce(i.gross, 0) - coalesce(r.returns, 0))::text as "netPurchases"
      from i full join r on r.vendor_id = i.vendor_id
      join parties pa on pa.org_id = ${c.orgId} and pa.id = coalesce(i.vendor_id, r.vendor_id)
      order by 7 desc, 1`,
  },
  {
    id: 'journal-register',
    title: 'Journal register',
    category: 'ACCOUNTING',
    description: 'Posted journal entries with source and totals.',
    permission: 'journal.read',
    parameters: ['fromDate', 'toDate'],
    scope: (c) =>
      `Posted journal entries dated ${c.from} to ${c.to} (reversals included as their own entries).`,
    columns: () => [
      { key: 'number', label: 'Entry', type: 'text' },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'source', label: 'Source', type: 'text' },
      { key: 'description', label: 'Description', type: 'text' },
      { key: 'debit', label: 'Debit', type: 'money' },
      { key: 'credit', label: 'Credit', type: 'money' },
    ],
    query: (c) => sql`
      select e.entry_number as "number", e.business_date::text as "date",
             coalesce(e.source_type || ':' || e.source_event, 'manual') as "source", e.description as "description",
             e.total_debit::text as "debit", e.total_credit::text as "credit"
      from journal_entries e
      where e.org_id = ${c.orgId} and e.status = 'POSTED' and e.business_date between ${c.from} and ${c.to}
        ${c.branchId ? sql`and (e.branch_id is null or e.branch_id = ${c.branchId})` : sql``}
      order by e.business_date, e.entry_number`,
  },
  {
    id: 'payroll-register',
    title: 'Payroll register',
    category: 'PAYROLL',
    description: 'Approved payroll lines per employee with payments and unpaid balances.',
    permission: 'payroll.read',
    parameters: ['fromDate', 'toDate'],
    scope: (c) => `Approved payroll runs whose period ends ${c.from} to ${c.to}.`,
    columns: () => [
      { key: 'run', label: 'Run', type: 'text' },
      { key: 'periodEnd', label: 'Period end', type: 'date' },
      { key: 'employee', label: 'Employee', type: 'text' },
      { key: 'gross', label: 'Gross', type: 'money' },
      { key: 'commission', label: 'Commission', type: 'money' },
      { key: 'deductions', label: 'Deductions', type: 'money' },
      { key: 'advance', label: 'Advance recovery', type: 'money' },
      { key: 'employer', label: 'Employer cost', type: 'money' },
      { key: 'net', label: 'Net', type: 'money' },
      { key: 'paid', label: 'Paid', type: 'money' },
      { key: 'unpaid', label: 'Unpaid', type: 'money' },
    ],
    query: (c) => sql`
      select r.document_number as "run", r.period_end::text as "periodEnd", e.code || ' ' || e.full_name as "employee",
             x.gross::text as "gross", x.commission::text as "commission", x.deductions::text as "deductions",
             x.advance_recovery::text as "advance", x.employer_cost::text as "employer", x.net::text as "net",
             x.paid_amount::text as "paid", (x.net - x.paid_amount)::text as "unpaid"
      from payroll_run_employees x
      join payroll_runs r on r.org_id = x.org_id and r.id = x.run_id
      join employees e on e.org_id = x.org_id and e.id = x.employee_id
      where x.org_id = ${c.orgId} and r.status = 'APPROVED' and r.period_end between ${c.from} and ${c.to}
        ${c.branchId ? sql`and (r.branch_id is null or r.branch_id = ${c.branchId})` : sql``}
      order by r.period_end, r.document_number, e.code`,
  },
  {
    id: 'employee-roster',
    title: 'Employee roster',
    category: 'PAYROLL',
    description: 'Employees with department, designation, hire date and status.',
    permission: 'hr.read',
    parameters: [],
    scope: () => 'All employees, active and inactive.',
    columns: () => [
      { key: 'code', label: 'Code', type: 'text' },
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'department', label: 'Department', type: 'text' },
      { key: 'designation', label: 'Designation', type: 'text' },
      { key: 'hireDate', label: 'Hired', type: 'date' },
      { key: 'status', label: 'Status', type: 'text' },
    ],
    query: (c) => sql`
      select e.code as "code", e.full_name as "name", d.name as "department", e.designation as "designation",
             e.hire_date::text as "hireDate", e.status as "status"
      from employees e left join departments d on d.org_id = e.org_id and d.id = e.department_id
      where e.org_id = ${c.orgId} ${c.branchId ? sql`and (e.branch_id is null or e.branch_id = ${c.branchId})` : sql``}
      order by e.code`,
  },
  {
    id: 'reconciliations',
    title: 'Subledger reconciliations',
    category: 'RECONCILIATION',
    description:
      'GL control balances against inventory, AR, AP, payroll, commission and advance subledgers.',
    permission: 'reports.financial.read',
    parameters: ['asOf'],
    scope: (c) =>
      `GL balances on ${c.asOf} (sign-adjusted to each subledger) against subledgers on the same date where dated (inventory, payroll, commission, advances) or current open items (AR, AP). Differences are flagged, never adjusted.`,
    columns: () => [
      { key: 'area', label: 'Area', type: 'text' },
      { key: 'gl', label: 'GL balance', type: 'money', total: 'none' },
      { key: 'subledger', label: 'Subledger', type: 'money', total: 'none' },
      { key: 'difference', label: 'Difference', type: 'money' },
      { key: 'status', label: 'Status', type: 'text' },
    ],
    query: (c) => sql`
      with gl as (
        select m.mapping_key, coalesce(sum(l.debit - l.credit), 0) as net
        from account_mappings m
        left join journal_lines l on l.org_id = m.org_id and l.account_id = m.account_id
        left join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id
        where m.org_id = ${c.orgId}
          and m.mapping_key in ('INVENTORY', 'ACCOUNTS_RECEIVABLE', 'ACCOUNTS_PAYABLE', 'SALARY_PAYABLE', 'COMMISSION_PAYABLE', 'EMPLOYEE_ADVANCES')
          and (e.id is null or (e.status = 'POSTED' and e.business_date <= ${c.asOf}))
        group by m.mapping_key),
      sub as (
        select 'INVENTORY' as k, coalesce((select sum(value) from stock_movements where org_id = ${c.orgId} and business_date <= ${c.asOf}), 0) as v
        union all select 'ACCOUNTS_RECEIVABLE', coalesce((select sum(original_amount - settled_amount) from open_items where org_id = ${c.orgId} and kind = 'AR'), 0)
        union all select 'ACCOUNTS_PAYABLE', coalesce((select sum(original_amount - settled_amount) from open_items where org_id = ${c.orgId} and kind = 'AP'), 0)
        union all select 'SALARY_PAYABLE', coalesce((
          select sum(x.net) from payroll_run_employees x join payroll_runs r on r.org_id = x.org_id and r.id = x.run_id
          where x.org_id = ${c.orgId} and r.status = 'APPROVED' and r.period_end <= ${c.asOf}), 0)
          - coalesce((select sum(amount) from payroll_payments where org_id = ${c.orgId} and business_date <= ${c.asOf}), 0)
        union all select 'COMMISSION_PAYABLE', coalesce((
          select sum(ev.amount) from commission_events ev where ev.org_id = ${c.orgId} and ev.business_date <= ${c.asOf}), 0)
          - coalesce((select sum(cs.amount) from commission_settlements cs
              join payroll_run_employees x on x.org_id = cs.org_id and x.id = cs.run_employee_id
              join payroll_runs r on r.org_id = x.org_id and r.id = x.run_id
              where cs.org_id = ${c.orgId} and r.period_end <= ${c.asOf}), 0)
        union all select 'EMPLOYEE_ADVANCES', coalesce((
          select sum(a.amount) from employee_advances a where a.org_id = ${c.orgId} and a.business_date <= ${c.asOf}), 0)
          - coalesce((select sum(ar.amount) from advance_recoveries ar
              join payroll_run_employees x on x.org_id = ar.org_id and x.id = ar.run_employee_id
              join payroll_runs r on r.org_id = x.org_id and r.id = x.run_id
              where ar.org_id = ${c.orgId} and r.period_end <= ${c.asOf}), 0))
      select case sub.k when 'INVENTORY' then 'Inventory vs stock valuation'
                        when 'ACCOUNTS_RECEIVABLE' then 'Receivables vs customer open items'
                        when 'ACCOUNTS_PAYABLE' then 'Payables vs vendor open items'
                        when 'SALARY_PAYABLE' then 'Salary payable vs unpaid payroll'
                        when 'COMMISSION_PAYABLE' then 'Commission payable vs unsettled events'
                        else 'Employee advances vs outstanding advances' end as "area",
             (case when sub.k in ('ACCOUNTS_PAYABLE', 'SALARY_PAYABLE', 'COMMISSION_PAYABLE') then -1 else 1 end * coalesce(gl.net, 0))::text as "gl",
             sub.v::text as "subledger",
             (case when sub.k in ('ACCOUNTS_PAYABLE', 'SALARY_PAYABLE', 'COMMISSION_PAYABLE') then -1 else 1 end * coalesce(gl.net, 0) - sub.v)::text as "difference",
             case when (case when sub.k in ('ACCOUNTS_PAYABLE', 'SALARY_PAYABLE', 'COMMISSION_PAYABLE') then -1 else 1 end * coalesce(gl.net, 0) - sub.v) = 0
                  then 'MATCHED' else 'DIFFERENCE' end as "status"
      from sub left join gl on gl.mapping_key = sub.k
      order by 1`,
  },
];

/** Operational report catalog over posted data (spec §14); totals always equal detail. */
@Injectable()
export class ReportTablesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly tenant: TenantSettingsService,
  ) {}

  catalog(auth: OrgAuthContext): ReportCatalog {
    return {
      items: DEFINITIONS.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        description: r.description,
        parameters: r.parameters,
        ...(r.groupByOptions ? { groupByOptions: r.groupByOptions } : {}),
        available: auth.permissions.has(r.permission),
      })),
    };
  }

  private async context(auth: OrgAuthContext, def: Definition, q: ReportQuery): Promise<Ctx> {
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    const today = businessToday(settings.timezone);
    const from = q.fromDate ?? `${today.slice(0, 8)}01`;
    const to = q.toDate ?? today;
    if (from > to)
      throw AppError.unprocessable('INVALID_DATE_RANGE', 'fromDate must not be after toDate.');
    const groupBy = q.groupBy ?? def.groupByOptions?.[0] ?? '';
    if (def.groupByOptions && !def.groupByOptions.includes(groupBy))
      throw AppError.unprocessable(
        'INVALID_GROUP_BY',
        `groupBy must be one of ${def.groupByOptions.join(', ')}.`,
      );
    return {
      orgId: auth.organizationId,
      branchId: auth.branchId,
      tz: settings.timezone,
      from,
      to,
      asOf: q.asOf ?? today,
      days: q.days ?? (def.id === 'dead-stock' ? 90 : 30),
      groupBy,
      warehouseId: q.warehouseId ?? null,
      cost: auth.permissions.has('inventory.cost.read'),
    };
  }

  /** Runs a report: every row is computed; paging only slices the returned rows. */
  async run(auth: OrgAuthContext, reportId: string, q: ReportQuery) {
    const def = DEFINITIONS.find((r) => r.id === reportId);
    if (!def) throw AppError.notFound('Report');
    if (!auth.permissions.has(def.permission))
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        `Missing permission: ${def.permission}`,
      );
    const c = await this.context(auth, def, q);
    const minor = (await this.tenant.get(this.uow.db, auth.organizationId)).currencyMinorUnits;
    const columns = def.columns(c).filter((col) => !col.cost || c.cost);
    const result = await this.uow.db.execute<Row>(def.query(c));
    if (result.rows.length > MAX_ROWS)
      throw AppError.unprocessable(
        'REPORT_TOO_LARGE',
        `Narrow the filters (more than ${MAX_ROWS} rows).`,
      );
    const format = (col: Column, v: string | null) => {
      if (v === null || v === undefined) return null;
      switch (col.type) {
        case 'money':
          return toDecimalString(d(v), minor);
        case 'percent':
          return toDecimalString(d(v), 2);
        case 'integer':
          return d(v).toFixed(0);
        case 'quantity':
          return d(v).toFixed();
        default:
          return v;
      }
    };
    // Format rows first so totals equal the sum of the rows as displayed.
    const rows: Row[] = result.rows.map((r) =>
      Object.fromEntries(columns.map((col) => [col.key, format(col, r[col.key] ?? null)])),
    );
    const sums: Record<string, InstanceType<typeof ExactDecimal>> = {};
    for (const col of columns)
      if (col.type !== 'text' && col.type !== 'date')
        sums[col.key] = rows.reduce((s, r) => (r[col.key] ? s.plus(r[col.key]!) : s), d(0));
    const totals: Row = {};
    for (const col of columns) {
      if (col.type === 'text' || col.type === 'date') totals[col.key] = null;
      else if (col.total === 'none') totals[col.key] = null;
      else if (typeof col.total === 'function') totals[col.key] = format(col, col.total(sums));
      else totals[col.key] = format(col, sums[col.key]!.toFixed());
    }
    return { def, c, columns, rows, totals };
  }

  async table(
    auth: OrgAuthContext,
    reportId: string,
    q: ReportQuery,
    page: PageRequest,
  ): Promise<ReportTable> {
    const { def, c, columns, rows, totals } = await this.run(auth, reportId, q);
    const start = (page.page - 1) * page.pageSize;
    return {
      reportId: def.id,
      title: def.title,
      scope: def.scope(c),
      generatedAt: new Date().toISOString(),
      columns: columns.map(({ key, label, type }) => ({ key, label, type })),
      rows: rows.slice(start, start + page.pageSize),
      totals,
      page: page.page,
      pageSize: page.pageSize,
      total: rows.length,
    };
  }

  /** CSV with header and totals rows; text cells starting with = + - @ tab or CR are neutralised. */
  async csv(auth: OrgAuthContext, reportId: string, q: ReportQuery) {
    const { def, columns, rows, totals } = await this.run(auth, reportId, q);
    const cell = (col: ReportColumn | null, v: string | null) => {
      let s = v ?? '';
      if ((!col || col.type === 'text') && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\r\n]/.test(s) || s.startsWith("'") ? `"${s.replaceAll('"', '""')}"` : s;
    };
    const lines = [
      columns.map((col) => cell(null, col.label)).join(','),
      ...rows.map((r) => columns.map((col) => cell(col, r[col.key] ?? null)).join(',')),
      columns.map((col, i) => (i === 0 ? 'Total' : cell(col, totals[col.key] ?? null))).join(','),
    ];
    return { filename: `${def.id}.csv`, body: `\uFEFF${lines.join('\r\n')}\r\n` };
  }
}
