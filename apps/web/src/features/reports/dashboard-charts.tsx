import type { Dashboard, DashboardMetric } from '@erp/contracts';
import { Button, Card, SelectMenu } from '@erp/ui';
import { Activity, ChartLine, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { formatAmount } from '../../shared/format.ts';
import { alertBreakdown, balanceWidths, chartNumber, marginProgress, trendScale, type TrendMode } from './dashboard-chart-model.ts';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });
const smallNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const axisLabel = (value: number) => Math.abs(value) < 1 ? smallNumber.format(value) : compact.format(value);
const dateLabel = (date: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

const segmentClass = 'rounded-none px-3 first:rounded-l-md last:rounded-r-md first:border-r-0 aria-pressed:bg-muted aria-pressed:text-primary';

export function SalesTrend({ trend }: { trend: Dashboard['salesTrend'] }) {
  const [days, setDays] = useState<7 | 14>(14);
  const [mode, setMode] = useState<TrendMode>('net');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const rows = trend.slice(-days);
  const values = rows.map((r) => chartNumber(r[mode]) ?? 0);
  const scale = trendScale(values, mode === 'invoices');
  const width = 720, height = 250, left = 62, right = 18, top = 16, bottom = 32;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const x = (i: number) => left + (i + 0.5) * plotWidth / Math.max(1, rows.length);
  const y = (v: number) => top + (scale.max - v) / (scale.max - scale.min) * plotHeight;
  const zero = y(0);
  const points = values.map((v, i) => `${x(i)},${y(v)}`);
  const line = points.join(' ');
  const chosen = rows.find((r) => r.date === selectedDate) ?? rows.at(-1);
  const chosenIndex = rows.findIndex((r) => r.date === chosen?.date);
  const allZero = values.every((v) => v === 0);
  const seriesLabel = mode === 'net' ? 'Net invoiced sales' : 'Invoices';
  if (rows.length === 0) return null;
  return (
    <Card className="min-w-0">
      <header className="px-5 pt-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ChartLine aria-hidden="true" className="size-4 text-muted-foreground" /> Daily invoiced sales
        </h2>
      </header>
      <div className="px-5 pb-5">
        <div className="my-4 flex flex-wrap items-end gap-2">
          <div role="group" aria-label="Sales chart measure" className="inline-grid grid-cols-2">
            <Button variant="outline" aria-pressed={mode === 'net'} className={segmentClass} onClick={() => setMode('net')}>Net sales</Button>
            <Button variant="outline" aria-pressed={mode === 'invoices'} className={segmentClass} onClick={() => setMode('invoices')}>Invoices</Button>
          </div>
          <div role="group" aria-label="Sales chart period" className="inline-grid grid-cols-2">
            {([7, 14] as const).map((n) => (
              <Button key={n} variant="outline" aria-pressed={days === n} className={segmentClass} onClick={() => setDays(n)}>{n} days</Button>
            ))}
          </div>
          <div className="sm:ml-auto">
            <SelectMenu
              label="Date"
              value={chosen?.date ?? ''}
              options={rows.map(({ date }) => ({ value: date, label: dateLabel(date) }))}
              onValueChange={setSelectedDate}
            />
          </div>
        </div>
        {chosen && <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border bg-muted/40 px-4 py-3 text-sm" aria-live="polite">
          <span className="text-xs text-muted-foreground">{dateLabel(chosen.date)}</span>
          <span className="tabular-nums"><strong className="text-lg font-semibold">{formatAmount(chosen.net)}</strong> <span className="text-xs text-muted-foreground">net sales</span></span>
          <span className="tabular-nums"><strong className="font-semibold">{chosen.invoices.toLocaleString()}</strong> <span className="text-xs text-muted-foreground">invoices</span></span>
        </div>}
        <div className="relative mt-3 overflow-x-auto">
          <svg role="img" aria-label={`${seriesLabel} over ${rows.length} days${allZero ? ', all values zero' : ''}`} viewBox={`0 0 ${width} ${height}`} className="block w-full min-w-[360px]">
            {scale.ticks.map((tick) => <g key={tick}>
              <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeDasharray={tick === 0 ? undefined : '4 5'} />
              <text x={left - 9} y={y(tick) + 4} textAnchor="end" fontSize="11" fill="var(--muted-foreground)">{axisLabel(tick)}</text>
            </g>)}
            {chosenIndex >= 0 && <line x1={x(chosenIndex)} x2={x(chosenIndex)} y1={top} y2={height - bottom} stroke="var(--primary)" strokeOpacity="0.5" strokeDasharray="3 4" />}
            {mode === 'net' ? <>
              <polyline points={line} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
              {values.map((v, i) => <circle key={rows[i]?.date} cx={x(i)} cy={y(v)} r={i === chosenIndex ? 5 : 2.5} fill={i === chosenIndex ? 'var(--primary)' : 'var(--card)'} stroke="var(--primary)" strokeWidth="1.5"><title>{rows[i]?.date}: {formatAmount(rows[i]?.net)}</title></circle>)}
            </> : values.map((v, i) => <rect key={rows[i]?.date} x={x(i) - plotWidth / rows.length * 0.27} y={Math.min(y(v), zero)} width={plotWidth / rows.length * 0.54} height={Math.abs(y(v) - zero)} rx="3" fill="var(--primary)" opacity={i === chosenIndex ? 1 : 0.65}><title>{rows[i]?.date}: {v} invoices</title></rect>)}
            {rows.map((r, i) => (rows.length <= 7 || i % 3 === 0 || i === rows.length - 1) && <text key={r.date} x={x(i)} y={height - 10} textAnchor="middle" fontSize="10.5" fill="var(--muted-foreground)">{dateLabel(r.date)}</text>)}
          </svg>
          {allZero && <div className="pointer-events-none absolute inset-x-0 top-1/3 text-center"><span className="rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground">{mode === 'net' ? 'Net sales are zero' : 'No invoices'} in this period</span></div>}
        </div>
        <details className="mt-2 border-t pt-3 text-sm">
          <summary className="cursor-pointer font-medium text-primary">View daily data</summary>
          <div className="mt-3 overflow-x-auto"><table className="w-full text-xs">
            <thead><tr className="border-b text-left text-muted-foreground"><th scope="col" className="py-2">Date</th><th scope="col" className="text-right">Invoices</th><th scope="col" className="text-right">Net sales</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.date} className="border-b last:border-0"><td className="py-2">{r.date}</td><td className="text-right tabular-nums">{r.invoices}</td><td className="text-right tabular-nums">{formatAmount(r.net)}</td></tr>)}</tbody>
          </table></div>
        </details>
      </div>
    </Card>
  );
}

export function MarginGauge({ metric }: { metric: DashboardMetric }) {
  const progress = marginProgress(metric.value);
  const color = progress && progress.actual < 0 ? 'var(--destructive)' : 'var(--primary)';
  return <div className="flex flex-col items-center gap-2 py-2">
    <div className="relative size-40">
      <svg viewBox="0 0 120 120" className="size-full" role="img" aria-label={progress === null ? 'Gross margin unavailable' : `Gross margin ${metric.value}%`}>
        <circle cx="60" cy="60" r="49" fill="none" stroke="var(--muted)" strokeWidth="10" />
        {progress && <circle cx="60" cy="60" r="49" pathLength="100" fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${progress.fill} 100`} strokeOpacity={progress.fill === 0 ? 0 : 1} transform="rotate(-90 60 60)" />}
      </svg>
      <div aria-hidden="true" className="absolute inset-0 flex flex-col items-center justify-center px-5 text-center"><span className={`max-w-full break-all text-2xl font-semibold tabular-nums ${progress && progress.actual < 0 ? 'text-destructive' : ''}`}>{metric.value === null ? '—' : `${metric.value}%`}</span><span className="text-xs text-muted-foreground">Gross margin</span></div>
    </div>
    {progress === null && <p className="text-xs text-muted-foreground">No net sales this month</p>}
    {progress && (progress.actual < 0 || progress.actual > 100) && <p className="text-xs text-muted-foreground">Outside the 0–100% gauge range</p>}
  </div>;
}

export function FinancialBalances({ metrics }: { metrics: DashboardMetric[] }) {
  const widths = balanceWidths(metrics);
  return <Card aria-label="Financial position" className="flex min-w-0 flex-col p-5">
    <h2 className="text-base font-semibold">Financial position</h2>
    <div className="mt-5 flex flex-1 flex-col justify-between gap-5">{metrics.map((m, i) => <div key={m.key}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1"><span className="text-sm text-muted-foreground">{m.label}</span><strong className="break-all text-sm tabular-nums">{formatAmount(m.value)}</strong></div>
      <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${widths[i] ?? 0}%` }} /></div>
    </div>)}</div>
  </Card>;
}

const alertColors = { critical: 'var(--destructive)', warning: 'var(--warning)', info: 'var(--primary)' };
export function AlertDonut({ alerts }: { alerts: Dashboard['alerts'] }) {
  const breakdown = alertBreakdown(alerts);
  const total = alerts.length;
  return <div className="flex flex-wrap items-center justify-center gap-5">
    <div className="relative size-32 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full" role="img" aria-label={`${total} visible alerts: ${breakdown.map((b) => `${b.count} ${b.severity}`).join(', ')}`}>
        <circle cx="50" cy="50" r="40" fill="none" stroke="var(--muted)" strokeWidth="11" />
        {total > 0 && breakdown.map((b, i) => b.count > 0 && <circle key={b.severity} cx="50" cy="50" r="40" pathLength="100" fill="none" stroke={alertColors[b.severity]} strokeWidth="11" strokeDasharray={`${b.count / total * 100} ${100 - b.count / total * 100}`} strokeDashoffset={-breakdown.slice(0, i).reduce((sum, item) => sum + item.count / total * 100, 0)} transform="rotate(-90 50 50)" />)}
      </svg>
      <div aria-hidden="true" className="absolute inset-0 flex flex-col items-center justify-center">{total === 0 ? <ShieldCheck className="size-6 text-muted-foreground" /> : <Activity className="size-4 text-muted-foreground" />}<strong className="text-2xl tabular-nums">{total}</strong><span className="text-[10px] text-muted-foreground">Alerts</span></div>
    </div>
    <div className="min-w-28 flex-1 space-y-3">{breakdown.map((b) => <div key={b.severity} className="flex items-center gap-2 text-sm"><span className="size-2.5 rounded-full" style={{ backgroundColor: alertColors[b.severity] }} /><span className="flex-1 capitalize text-muted-foreground">{b.severity}</span><strong className="tabular-nums">{b.count}</strong></div>)}</div>
  </div>;
}
