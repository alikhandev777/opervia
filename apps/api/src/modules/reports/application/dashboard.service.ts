import { Injectable } from '@nestjs/common';
import type { Dashboard, DashboardAlert, DashboardMetric } from '@erp/contracts';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { sql } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';

const d = (v: string | number | null | undefined) => new ExactDecimal(v ?? 0);

/** Home dashboard from live posted data; every section respects the caller's permissions. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly tenant: TenantSettingsService,
  ) {}

  private async one<T extends Record<string, unknown>>(query: ReturnType<typeof sql>) {
    return (await this.uow.db.execute<T>(query)).rows[0]!;
  }

  async get(auth: OrgAuthContext): Promise<Dashboard> {
    const orgId = auth.organizationId;
    const can = (p: string) => auth.permissions.has(p);
    const settings = await this.tenant.get(this.uow.db, orgId);
    const minor = settings.currencyMinorUnits;
    const today = businessToday(settings.timezone);
    const monthStart = `${today.slice(0, 8)}01`;
    const start14 = new Date(`${today}T00:00:00Z`);
    start14.setUTCDate(start14.getUTCDate() - 13);
    const trendFrom = start14.toISOString().slice(0, 10);
    const branch = (col: string) =>
      auth.branchId ? sql`and ${sql.raw(col)} = ${auth.branchId}` : sql``;
    const money = (v: unknown) => toDecimalString(d(v as string), minor);
    const metrics: DashboardMetric[] = [];
    const alerts: DashboardAlert[] = [];
    let salesTrend: Dashboard['salesTrend'] = [];

    if (can('sales.read')) {
      const s = await this.one<{
        today_net: string;
        today_count: string;
        month_net: string;
        month_returns: string;
      }>(sql`
        select coalesce(sum(net_total) filter (where business_date = ${today}), 0)::text as today_net,
               count(*) filter (where business_date = ${today})::text as today_count,
               coalesce(sum(net_total), 0)::text as month_net,
               coalesce((select sum(net_total) from sales_returns where org_id = ${orgId} and business_date between ${monthStart} and ${today} ${branch('branch_id')}), 0)::text as month_returns
        from sales_invoices where org_id = ${orgId} and business_date between ${monthStart} and ${today} ${branch('branch_id')}`);
      metrics.push(
        {
          key: 'salesToday',
          label: 'Net sales today',
          value: money(s.today_net),
          type: 'money',
          link: '/sales',
        },
        {
          key: 'invoicesToday',
          label: 'Invoices today',
          value: d(s.today_count).toFixed(0),
          type: 'integer',
          link: '/sales',
        },
        {
          key: 'salesMonth',
          label: 'Net sales this month (after returns)',
          value: money(d(s.month_net).minus(s.month_returns)),
          type: 'money',
          link: '/reports/operational',
        },
      );
      if (can('inventory.cost.read')) {
        const p = await this.one<{ profit: string; net: string }>(sql`
          select coalesce(sum(l.net - l.returned_net - l.cogs + l.returned_cogs), 0)::text as profit,
                 coalesce(sum(l.net - l.returned_net), 0)::text as net
          from sales_invoice_lines l join sales_invoices si on si.org_id = l.org_id and si.id = l.invoice_id
          where l.org_id = ${orgId} and si.business_date between ${monthStart} and ${today} ${branch('si.branch_id')}`);
        metrics.push(
          {
            key: 'profitMonth',
            label: 'Gross profit this month',
            value: money(p.profit),
            type: 'money',
            link: '/reports/operational',
          },
          {
            key: 'marginMonth',
            label: 'Gross margin this month',
            value: d(p.net).isZero() ? null : toDecimalString(d(p.profit).div(p.net).times(100), 2),
            type: 'percent',
            link: '/reports/operational',
          },
        );
      }
      const trend = await this.uow.db.execute<{ date: string; net: string; invoices: string }>(sql`
        select g.day::date::text as date, coalesce(sum(si.net_total), 0)::text as net, count(si.id)::text as invoices
        from generate_series(${trendFrom}::date, ${today}::date, interval '1 day') g(day)
        left join sales_invoices si on si.org_id = ${orgId} and si.business_date = g.day::date ${branch('si.branch_id')}
        group by g.day order by g.day`);
      salesTrend = trend.rows.map((r) => ({
        date: r.date,
        net: money(r.net),
        invoices: Number(r.invoices),
      }));
    }
    if (can('accounting.open_item.read')) {
      const o = await this.one<{ ar: string; ap: string; overdue: string }>(sql`
        select coalesce(sum(original_amount - settled_amount) filter (where kind = 'AR'), 0)::text as ar,
               coalesce(sum(original_amount - settled_amount) filter (where kind = 'AP'), 0)::text as ap,
               coalesce(sum(original_amount - settled_amount) filter (where kind = 'AR' and due_date < ${today} and original_amount > settled_amount), 0)::text as overdue
        from open_items where org_id = ${orgId} and status = 'OPEN'`);
      metrics.push(
        {
          key: 'receivables',
          label: 'Customers owe',
          value: money(o.ar),
          type: 'money',
          link: '/reports/financial',
        },
        {
          key: 'payables',
          label: 'Owed to vendors',
          value: money(o.ap),
          type: 'money',
          link: '/reports/financial',
        },
      );
      if (d(o.overdue).gt(0))
        alerts.push({
          key: 'overdueAr',
          severity: 'warning',
          message: `Overdue customer balances: ${money(o.overdue)}.`,
          link: '/reports/financial',
        });
    }
    if (can('treasury.read')) {
      const t = await this.one<{ cash: string }>(sql`
        select coalesce(sum(l.debit - l.credit), 0)::text as cash
        from financial_accounts fa
        join journal_lines l on l.org_id = fa.org_id and l.account_id = fa.gl_account_id
        join journal_entries e on e.org_id = l.org_id and e.id = l.journal_entry_id and e.status = 'POSTED'
        where fa.org_id = ${orgId} and fa.kind in ('CASH', 'BANK', 'WALLET')`);
      metrics.push({
        key: 'cash',
        label: 'Cash and bank',
        value: money(t.cash),
        type: 'money',
        link: '/treasury/accounts',
      });
    }
    if (can('inventory.read')) {
      const i = await this.one<{ expired: string; near: string; low: string }>(sql`
        select
          (select count(distinct (s.lot_id, s.warehouse_id)) from stock_balances s join inventory_lots l on l.org_id = s.org_id and l.id = s.lot_id
            where s.org_id = ${orgId} and s.quantity > 0 and l.expiry_date < ${today}::date)::text as expired,
          (select count(distinct (s.lot_id, s.warehouse_id)) from stock_balances s join inventory_lots l on l.org_id = s.org_id and l.id = s.lot_id
            where s.org_id = ${orgId} and s.quantity > 0 and l.expiry_date between ${today}::date and ${today}::date + 30)::text as near,
          (select count(*) from products p join product_variants v on v.org_id = p.org_id and v.product_id = p.id
            where p.org_id = ${orgId} and p.status = 'ACTIVE' and v.status = 'ACTIVE' and p.product_type = 'STOCK' and p.reorder_level is not null
              and coalesce((select sum(quantity) from stock_balances b where b.org_id = v.org_id and b.variant_id = v.id), 0) <= p.reorder_level)::text as low`);
      metrics.push({
        key: 'lowStock',
        label: 'Items at reorder level',
        value: d(i.low).toFixed(0),
        type: 'integer',
        link: '/reports/operational',
      });
      if (d(i.expired).gt(0))
        alerts.push({
          key: 'expired',
          severity: 'critical',
          message: `${i.expired} lot(s) on hand are expired and blocked from sale.`,
          link: '/reports/operational',
        });
      if (d(i.near).gt(0))
        alerts.push({
          key: 'nearExpiry',
          severity: 'warning',
          message: `${i.near} lot(s) expire within 30 days.`,
          link: '/reports/operational',
        });
      if (d(i.low).gt(0))
        alerts.push({
          key: 'lowStock',
          severity: 'warning',
          message: `${i.low} item(s) at or below reorder level.`,
          link: '/reports/operational',
        });
    }
    if (can('pos.shift') || can('pos.shift.read_all')) {
      const sh = await this.one<{ open: string; stale: string }>(sql`
        select count(*)::text as open, count(*) filter (where business_date < ${today})::text as stale
        from pos_shifts where org_id = ${orgId} and status = 'OPEN' ${branch('branch_id')}`);
      metrics.push({
        key: 'openShifts',
        label: 'Open register shifts',
        value: d(sh.open).toFixed(0),
        type: 'integer',
        link: '/pos-shifts',
      });
      if (d(sh.stale).gt(0))
        alerts.push({
          key: 'staleShifts',
          severity: 'warning',
          message: `${sh.stale} shift(s) from earlier days are still open.`,
          link: '/pos-shifts',
        });
    }
    if (can('hr.leave.approve')) {
      const l = await this.one<{ n: string }>(
        sql`select count(*)::text as n from leave_requests where org_id = ${orgId} and status = 'PENDING'`,
      );
      if (d(l.n).gt(0))
        alerts.push({
          key: 'pendingLeave',
          severity: 'info',
          message: `${l.n} leave request(s) await approval.`,
          link: '/hr/leave',
        });
    }
    if (can('payroll.read')) {
      const p = await this.one<{ unpaid: string }>(sql`
        select coalesce(sum(x.net - x.paid_amount), 0)::text as unpaid
        from payroll_run_employees x join payroll_runs r on r.org_id = x.org_id and r.id = x.run_id
        where x.org_id = ${orgId} and r.status = 'APPROVED'`);
      metrics.push({
        key: 'unpaidPayroll',
        label: 'Unpaid salaries',
        value: money(p.unpaid),
        type: 'money',
        link: '/payroll/runs',
      });
      if (d(p.unpaid).gt(0))
        alerts.push({
          key: 'unpaidPayroll',
          severity: 'info',
          message: `Approved salaries of ${money(p.unpaid)} are unpaid.`,
          link: '/payroll/runs',
        });
    }
    return { asOf: today, generatedAt: new Date().toISOString(), metrics, alerts, salesTrend };
  }
}
