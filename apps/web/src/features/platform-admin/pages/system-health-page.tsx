import { useGetPlatformSystemHealth } from '@erp/api-client';
import {
  Button,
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
import type { ReactNode } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

function duration(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return [d ? `${d}d` : '', h || d ? `${h}h` : '', `${m}m`].filter(Boolean).join(' ');
}

function megabytes(bytes: number | null) {
  return bytes === null ? '—' : `${(bytes / 1048576).toFixed(1)} MB`;
}

export function SystemHealthPage() {
  const health = useGetPlatformSystemHealth({ query: { refetchInterval: 15_000 } });
  const data = health.data;
  return (
    <PageContainer>
      <PageHeader
        title="System health"
        description="API process, database and event outbox. Refreshes every 15 seconds."
        actions={
          <Button
            variant="outline"
            onClick={() => void health.refetch()}
            disabled={health.isFetching}
          >
            Refresh
          </Button>
        }
      />
      {health.isError ? (
        <ErrorState
          title="Could not load system health"
          description={problemMessage(health.error)}
        />
      ) : !data ? (
        <LoadingSkeleton />
      ) : (
        <div className="space-y-4">
          <div>
            {data.status === 'ok' ? (
              <StatusBadge status="ok">All systems operational</StatusBadge>
            ) : (
              <StatusBadge status="error">Degraded: the database is unreachable</StatusBadge>
            )}
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>API</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="divide-y">
                  <Row label="Environment">{data.environment}</Row>
                  <Row label="API version">{data.apiVersion}</Row>
                  <Row label="Node.js">{data.nodeVersion}</Row>
                  <Row label="Uptime">{duration(data.uptimeSeconds)}</Row>
                  <Row label="Started">{formatDateTime(data.startedAt)}</Row>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Database</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="divide-y">
                  <Row label="Status">
                    {data.database.status === 'up' ? (
                      <StatusBadge status="ok">Up</StatusBadge>
                    ) : (
                      <StatusBadge status="error">Down</StatusBadge>
                    )}
                  </Row>
                  <Row label="Latency">
                    {data.database.latencyMs === null ? '—' : `${data.database.latencyMs} ms`}
                  </Row>
                  <Row label="Applied migrations">{data.database.appliedMigrations ?? '—'}</Row>
                  <Row label="Database size">{megabytes(data.database.sizeBytes)}</Row>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Event outbox</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="divide-y">
                  <Row label="Pending events">{data.outbox.pendingEvents ?? '—'}</Row>
                  <Row label="Oldest pending">
                    {data.outbox.oldestPendingAt
                      ? formatDateTime(data.outbox.oldestPendingAt)
                      : 'None'}
                  </Row>
                </dl>
              </CardContent>
            </Card>
          </div>
          <p className="text-xs text-muted-foreground">
            Server time {formatDateTime(data.serverTime)}
          </p>
        </div>
      )}
    </PageContainer>
  );
}
