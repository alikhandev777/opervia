import type { SystemStatus } from '@erp/contracts';
import { Card, CardContent, CardHeader, CardTitle, StatusBadge } from '@erp/ui';
import type { ReactNode } from 'react';

const serverClock = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'UTC',
});

function HealthCard({ title, badge, rows }: {
  title: string;
  badge: ReactNode;
  rows: [string, ReactNode][];
}) {
  return (
    <Card className="min-w-0" aria-label={title}>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{title}</CardTitle>
        {badge}
      </CardHeader>
      <CardContent>
        <dl className="divide-y text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

export function SystemStatusPanel({ status }: { status: SystemStatus }) {
  const { database } = status;
  const operational = status.status === 'ok';
  const databaseUp = database.status === 'up';
  return (
    <div className="grid items-stretch gap-4 md:grid-cols-2">
      <HealthCard
        title="API status"
        badge={<StatusBadge status={operational ? 'ok' : 'warning'}>{operational ? 'Operational' : 'Degraded'}</StatusBadge>}
        rows={[
          ['Service', status.service],
          ['Contract version', status.apiVersion],
          ['Server time (UTC)', <time dateTime={status.serverTime}>{serverClock.format(new Date(status.serverTime))}</time>],
        ]}
      />
      <HealthCard
        title="Database"
        badge={<StatusBadge status={databaseUp ? 'ok' : 'error'}>{databaseUp ? 'Database up' : 'Database down'}</StatusBadge>}
        rows={[
          ['Latency', database.latencyMs === null ? '—' : database.latencyMs + ' ms'],
          ['Applied migrations', database.appliedMigrations ?? '—'],
        ]}
      />
    </div>
  );
}
