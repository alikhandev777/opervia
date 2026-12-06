import { useGetDashboard } from '@erp/api-client';
import type { Dashboard, DashboardAlert, DashboardMetric } from '@erp/contracts';
import { Button, Card, ErrorState, LoadingSkeleton, PageContainer, StatusBadge } from '@erp/ui';
import { Link } from '@tanstack/react-router';
import {
  Activity, ArrowLeftRight, BadgePercent, Banknote, CalendarDays, ChartColumn, ChartLine,
  Coins, Handshake, Package, Receipt, RefreshCw, ShoppingCart, Wallet, type LucideIcon,
} from 'lucide-react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { AlertDonut, FinancialBalances, MarginGauge, SalesTrend } from '../dashboard-charts.tsx';

const SEVERITY: Record<DashboardAlert['severity'], 'error' | 'warning' | 'ok'> = {
  critical: 'error', warning: 'warning', info: 'ok',
};
const METRIC_ICONS: Record<string, LucideIcon> = {
  salesToday: ShoppingCart,
  invoicesToday: Receipt,
  salesMonth: ChartLine,
  profitMonth: Coins,
  receivables: Handshake,
  payables: ArrowLeftRight,
  cash: Wallet,
  lowStock: Package,
  openShifts: Activity,
  unpaidPayroll: Banknote,
};
const SALES_KEYS = ['salesToday', 'invoicesToday', 'salesMonth', 'profitMonth', 'marginMonth'];
const FINANCE_KEYS = ['receivables', 'payables', 'cash', 'unpaidPayroll'];

function MetricCard({ metric }: { metric: DashboardMetric }) {
  const Icon = METRIC_ICONS[metric.key] ?? ChartColumn;
  const value = metric.value === null ? '—' : metric.type === 'percent' ? `${metric.value}%` : formatAmount(metric.value);
  return <Card className="flex min-w-0 flex-col gap-3 p-4">
    <div className="flex items-start justify-between gap-3">
      <h3 className="text-sm font-medium leading-snug">{metric.label}</h3>
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </div>
    <div className="mt-auto flex flex-wrap items-baseline justify-between gap-2">
      <p className="break-words text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {metric.link && <Link to={metric.link} className="text-xs font-medium text-primary hover:text-foreground" aria-label={`Details: ${metric.label}`}>Details ↗</Link>}
    </div>
  </Card>;
}

function MetricSection({ title, metrics }: { title: string; metrics: DashboardMetric[] }) {
  if (!metrics.length) return null;
  return <section aria-label={title} className="space-y-3">
    <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{metrics.map((m) => <MetricCard key={m.key} metric={m} />)}</div>
  </section>;
}

function AttentionCenter({ alerts }: { alerts: Dashboard['alerts'] }) {
  const order = { critical: 0, warning: 1, info: 2 };
  const sorted = [...alerts].sort((a, b) => order[a.severity] - order[b.severity]);
  return <Card className="min-w-0 p-5" aria-label="Alerts">
    <h2 className="flex items-center gap-2 text-base font-semibold"><Activity aria-hidden="true" className="size-4 text-muted-foreground" /> Alerts</h2>
    <div className="my-5"><AlertDonut alerts={alerts} /></div>
    <div className="space-y-2 border-t pt-4">
      {sorted.length ? sorted.map((a) => <div key={a.key} role={a.severity === 'critical' ? 'alert' : 'status'} className="rounded-lg border bg-muted/30 p-3">
        <div className="flex items-center justify-between gap-2"><StatusBadge status={SEVERITY[a.severity]}>{a.severity}</StatusBadge>{a.link && <Link to={a.link} className="text-xs font-medium text-primary hover:text-foreground" aria-label={`Open: ${a.message}`}>Open ↗</Link>}</div>
        <p className="mt-2 text-sm leading-relaxed">{a.message}</p>
      </div>) : <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">No alerts for this workspace.</p>}
    </div>
  </Card>;
}

/** Home dashboard: data remains permission-filtered by the existing dashboard endpoint. */
export function DashboardPage() {
  const allowed = useCan('reports.operational.read');
  const dash = useGetDashboard({ query: { enabled: allowed, refetchInterval: 60_000 } });
  if (!allowed) return <PageContainer><ErrorState title="Permission required" description="You cannot view the dashboard." /></PageContainer>;
  if (dash.error) return <PageContainer><ErrorState title="Dashboard unavailable" description={problemMessage(dash.error)} /></PageContainer>;
  if (!dash.data) return <PageContainer><LoadingSkeleton rows={6} /></PageContainer>;
  const d = dash.data;
  const sales = d.metrics.filter((m) => SALES_KEYS.includes(m.key) && m.key !== 'marginMonth');
  const margin = d.metrics.find((m) => m.key === 'marginMonth');
  const finance = d.metrics.filter((m) => FINANCE_KEYS.includes(m.key));
  const operations = d.metrics.filter((m) => !SALES_KEYS.includes(m.key) && !FINANCE_KEYS.includes(m.key));
  return <PageContainer className="max-w-[1600px] space-y-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="mt-1 text-xs text-muted-foreground">Updated {d.generatedAt.slice(11, 16)} UTC</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex items-center gap-2 text-sm">
          <CalendarDays aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="text-muted-foreground">Business date</span>
          <time dateTime={d.asOf} className="font-medium tabular-nums">{d.asOf}</time>
        </p>
        <Button variant="outline" onClick={() => void dash.refetch()} disabled={dash.isFetching}>
          <RefreshCw aria-hidden="true" /> {dash.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
    </header>
    <MetricSection title="Sales and performance" metrics={sales} />
    {(d.salesTrend.length > 0 || margin) && <div className={`grid items-stretch gap-4 ${d.salesTrend.length > 0 && margin ? 'xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}`}>
      {d.salesTrend.length > 0 && <SalesTrend trend={d.salesTrend} />}
      {margin && <Card className="flex min-w-0 flex-col p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold"><BadgePercent aria-hidden="true" className="size-4 text-muted-foreground" /> Gross margin this month</h2>
        <div className="flex flex-1 flex-col justify-center py-5"><MarginGauge metric={margin} /></div>
        <div className="border-t pt-3">{margin.link && <Link to={margin.link} className="text-xs font-semibold text-primary hover:text-foreground">View profitability report ↗</Link>}</div>
      </Card>}
    </div>}
    <MetricSection title="Organization balances" metrics={finance} />
    <div className={`grid items-stretch gap-4 ${finance.length ? 'xl:grid-cols-2' : ''}`}>
      {finance.length > 0 && <FinancialBalances metrics={finance} />}
      <AttentionCenter alerts={d.alerts} />
    </div>
    <MetricSection title="Operational activity" metrics={operations} />
    {!d.metrics.length && !d.salesTrend.length && <p className="border bg-card p-5 text-sm text-muted-foreground">No dashboard metrics are available with your current permissions.</p>}
  </PageContainer>;
}
