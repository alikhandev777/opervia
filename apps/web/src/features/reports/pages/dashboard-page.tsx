import { useGetDashboard } from '@erp/api-client';
import type { Dashboard, DashboardAlert, DashboardMetric } from '@erp/contracts';
import { Button, Card, ErrorState, LoadingSkeleton, PageContainer, StatusBadge } from '@erp/ui';
import { Link } from '@tanstack/react-router';
import {
  Activity, ArrowLeftRight, BadgePercent, Banknote, CalendarDays, ChartColumn, ChartLine,
  Coins, Handshake, LayoutDashboard, Package, Receipt, ShoppingCart, Wallet, type LucideIcon,
} from 'lucide-react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { AlertDonut, FinancialBalances, MarginGauge, SalesTrend } from '../dashboard-charts.tsx';

const SEVERITY: Record<DashboardAlert['severity'], 'error' | 'warning' | 'ok'> = {
  critical: 'error', warning: 'warning', info: 'ok',
};
const METRIC_STYLE: Record<string, { icon: LucideIcon; tone: string; context: string }> = {
  salesToday: { icon: ShoppingCart, tone: 'text-primary bg-primary/10', context: 'Business date · invoice totals' },
  invoicesToday: { icon: Receipt, tone: 'text-primary bg-primary/10', context: 'Business date · invoice count' },
  salesMonth: { icon: ChartLine, tone: 'text-primary bg-primary/10', context: 'Month to date · after returns' },
  profitMonth: { icon: Coins, tone: 'text-success bg-success/10', context: 'Month to date · after cost of sales' },
  marginMonth: { icon: BadgePercent, tone: 'text-success bg-success/10', context: 'Month to date · gross margin' },
  receivables: { icon: Handshake, tone: 'text-primary bg-primary/10', context: 'Organization-wide · open receivables' },
  payables: { icon: ArrowLeftRight, tone: 'text-warning bg-warning/15', context: 'Organization-wide · open payables' },
  cash: { icon: Wallet, tone: 'text-success bg-success/10', context: 'Organization-wide · posted balances' },
  lowStock: { icon: Package, tone: 'text-warning bg-warning/15', context: 'Organization-wide · stock variants' },
  openShifts: { icon: Activity, tone: 'text-primary bg-primary/10', context: 'Currently open · selected scope' },
  unpaidPayroll: { icon: Banknote, tone: 'text-warning bg-warning/15', context: 'Organization-wide · approved payroll' },
};
const SALES_KEYS = ['salesToday', 'invoicesToday', 'salesMonth', 'profitMonth', 'marginMonth'];
const FINANCE_KEYS = ['receivables', 'payables', 'cash', 'unpaidPayroll'];

function MetricCard({ metric }: { metric: DashboardMetric }) {
  const meta = METRIC_STYLE[metric.key] ?? { icon: ChartColumn, tone: 'text-primary bg-primary/10', context: 'Latest available figure' };
  const Icon = meta.icon;
  const value = metric.value === null ? '—' : metric.type === 'percent' ? `${metric.value}%` : formatAmount(metric.value);
  return <Card className="flex min-w-0 flex-col gap-3 rounded-xl p-4 sm:p-5">
    <div className="flex items-start justify-between gap-2">
      <h3 className="text-sm font-medium leading-snug text-muted-foreground">{metric.label}</h3>
      <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${meta.tone}`}><Icon aria-hidden="true" className="size-5" /></span>
    </div>
    <p className="break-words text-2xl font-semibold tracking-tight tabular-nums sm:text-[1.65rem]">{value}</p>
    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-3">
      <p className="text-xs text-muted-foreground">{meta.context}</p>
      {metric.link && <Link to={metric.link} className="text-xs font-semibold text-primary hover:underline" aria-label={`Details: ${metric.label}`}>Details <span aria-hidden="true">↗</span></Link>}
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
  return <Card className="min-w-0 rounded-xl p-5" aria-label="Alerts">
    <h2 className="flex items-center gap-2 text-base font-semibold"><Activity aria-hidden="true" className="size-5 text-primary" /> Attention center</h2>
    <p className="mt-1 text-xs text-muted-foreground">Alerts visible to your account · highest priority first</p>
    <div className="my-5"><AlertDonut alerts={alerts} /></div>
    <div className="space-y-2 border-t pt-4">
      {sorted.length ? sorted.map((a) => <div key={a.key} role={a.severity === 'critical' ? 'alert' : 'status'} className="rounded-lg border bg-muted/30 p-3">
        <div className="flex items-center justify-between gap-2"><StatusBadge status={SEVERITY[a.severity]}>{a.severity}</StatusBadge>{a.link && <Link to={a.link} className="text-xs font-medium text-primary hover:underline" aria-label={`Open: ${a.message}`}>Open ↗</Link>}</div>
        <p className="mt-2 text-sm leading-relaxed">{a.message}</p>
      </div>) : <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">No alerts returned for your current access and scope.</p>}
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
    <header className="relative overflow-hidden rounded-2xl border border-primary/20 bg-card p-5 sm:p-6">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-linear-to-br from-primary/12 via-transparent to-transparent" />
      <div className="relative flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-widest text-primary uppercase"><LayoutDashboard aria-hidden="true" className="size-4" /> Business overview</div>
          <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-2 text-sm text-muted-foreground">Sales, profitability, financial position and operational priorities.</p>
          <p className="mt-1 text-xs text-muted-foreground">Sales and shifts follow the selected branch; financial and stock figures are organization-wide.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-lg border bg-card px-3 py-2"><p className="flex items-center gap-2 text-xs text-muted-foreground"><CalendarDays aria-hidden="true" className="size-4" /> Business date</p><p className="mt-1 text-sm font-semibold tabular-nums">{d.asOf}</p></div>
          <Button variant="outline" onClick={() => void dash.refetch()} disabled={dash.isFetching}><Activity aria-hidden="true" className="size-4" /> {dash.isFetching ? 'Refreshing…' : 'Refresh'}</Button>
        </div>
      </div>
      <div className="relative mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className="size-2 rounded-full bg-success" /> Auto-refresh every minute <span aria-hidden="true">·</span> Generated {d.generatedAt.slice(11, 16)} UTC</div>
    </header>
    <MetricSection title="Sales and performance" metrics={sales} />
    {(d.salesTrend.length > 0 || margin) && <div className={`grid items-stretch gap-4 ${d.salesTrend.length > 0 && margin ? 'xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}`}>
      {d.salesTrend.length > 0 && <SalesTrend trend={d.salesTrend} />}
      {margin && <Card className="flex min-w-0 flex-col rounded-xl p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold"><BadgePercent aria-hidden="true" className="size-5 text-primary" /> Profitability</h2>
        <p className="mt-1 text-xs text-muted-foreground">Month-to-date gross margin</p>
        <div className="flex flex-1 flex-col justify-center py-5"><MarginGauge metric={margin} /></div>
        <div className="border-t pt-3">{margin.link && <Link to={margin.link} className="text-xs font-semibold text-primary hover:underline">View profitability report ↗</Link>}</div>
      </Card>}
    </div>}
    <MetricSection title="Financial snapshot" metrics={finance} />
    <div className={`grid items-start gap-4 ${finance.length ? 'xl:grid-cols-2' : ''}`}>
      {finance.length > 0 && <FinancialBalances metrics={finance} />}
      <AttentionCenter alerts={d.alerts} />
    </div>
    <MetricSection title="Operational activity" metrics={operations} />
    {!d.metrics.length && !d.salesTrend.length && <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">No dashboard metrics are available with your current permissions.</p>}
  </PageContainer>;
}
