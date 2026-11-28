import type { SystemStatus } from '@erp/contracts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, StatusBadge } from '@erp/ui';

export function SystemStatusPanel({ status }: { status: SystemStatus }) {
  const database = status.database;
  const rows: [string, string][] = [
    ['Service', status.service],
    ['API contract version', status.apiVersion],
    ['Server time (UTC)', status.serverTime],
    ['Database latency', database.latencyMs === null ? '—' : `${database.latencyMs} ms`],
    [
      'Applied migrations',
      database.appliedMigrations === null ? '—' : String(database.appliedMigrations),
    ],
  ];
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>API status</CardTitle>
          <CardDescription>Live data from GET /api/v1/system/status</CardDescription>
        </div>
        <div className="flex gap-2">
          <StatusBadge status={status.status === 'ok' ? 'ok' : 'warning'}>
            {status.status === 'ok' ? 'Operational' : 'Degraded'}
          </StatusBadge>
          <StatusBadge status={database.status === 'up' ? 'ok' : 'error'}>
            {database.status === 'up' ? 'Database up' : 'Database down'}
          </StatusBadge>
        </div>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
