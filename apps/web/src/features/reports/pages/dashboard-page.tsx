import { useGetDashboard } from '@erp/api-client';
import type { DashboardAlert } from '@erp/contracts';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingSkeleton,
  PageContainer,
  PageHeader,
  StatusBadge,
} from '@erp/ui';
import { Link } from '@tanstack/react-router';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';

const SEVERITY: Record<DashboardAlert['severity'], 'error' | 'warning' | 'ok'> = {
  critical: 'error',
  warning: 'warning',
  info: 'ok',
};

/** Home dashboard: key figures, alerts (expiry, low stock, open shifts) and a 14-day sales trend. */
export function DashboardPage() {
  const allowed = useCan('reports.operational.read');
  const dash = useGetDashboard({ query: { enabled: allowed, refetchInterval: 60_000 } });
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view the dashboard." />
      </PageContainer>
    );
  if (dash.error)
    return (
      <PageContainer>
        <ErrorState title="Dashboard unavailable" description={problemMessage(dash.error)} />
      </PageContainer>
    );
  if (!dash.data)
    return (
      <PageContainer>
        <LoadingSkeleton rows={6} />
      </PageContainer>
    );
  const d = dash.data;
  return (
    <PageContainer>
      <PageHeader
        title="Dashboard"
        description={`Live figures for ${d.asOf}, refreshed every minute (generated ${d.generatedAt.slice(11, 16)} UTC).`}
      />
      {d.alerts.length > 0 && (
        <section aria-label="Alerts" className="mb-6 grid gap-2">
          {d.alerts.map((a) => (
            <div
              key={a.key}
              role={a.severity === 'critical' ? 'alert' : 'status'}
              className="flex flex-wrap items-center gap-2 rounded border p-3"
            >
              <StatusBadge status={SEVERITY[a.severity]}>{a.severity}</StatusBadge>
              <span>{a.message}</span>
              {a.link && (
                <Link to={a.link} className="text-sm underline">
                  Open
                </Link>
              )}
            </div>
          ))}
        </section>
      )}
      <section aria-label="Key figures" className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {d.metrics.map((m) => (
          <Card key={m.key}>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm font-medium text-muted-foreground">{m.label}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold tabular-nums">
                {m.value === null
                  ? '—'
                  : m.type === 'money'
                    ? formatAmount(m.value)
                    : m.type === 'percent'
                      ? `${m.value}%`
                      : m.value}
              </p>
              {m.link && (
                <Link to={m.link} className="text-xs underline">
                  Details
                </Link>
              )}
            </CardContent>
          </Card>
        ))}
      </section>
      {d.salesTrend.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Net sales, last 14 days</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-1">Date</th>
                  <th className="text-right">Invoices</th>
                  <th className="text-right">Net sales</th>
                </tr>
              </thead>
              <tbody>
                {d.salesTrend.map((r) => (
                  <tr key={r.date} className="border-b">
                    <td className="py-1">{r.date}</td>
                    <td className="text-right tabular-nums">{r.invoices}</td>
                    <td className="text-right tabular-nums">{formatAmount(r.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </PageContainer>
  );
}
