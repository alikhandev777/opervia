import { isApiError } from '@erp/api-client';
import { Button, ErrorState, LoadingSkeleton, PageContainer } from '@erp/ui';
import { RefreshCw } from 'lucide-react';
import { useSystemStatus } from '../api/system-api.ts';
import { SystemStatusPanel } from '../components/system-status-panel.tsx';

export function SystemStatusPage() {
  const status = useSystemStatus();
  return (
    <PageContainer className="max-w-[1600px] space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <h1 className="text-2xl font-semibold tracking-tight">System status</h1>
        <Button variant="outline" onClick={() => void status.refetch()} disabled={status.isFetching}>
          <RefreshCw aria-hidden="true" />
          {status.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </header>
      {status.isPending ? (
        <LoadingSkeleton rows={5} label="Loading system status" />
      ) : status.isError ? (
        <ErrorState
          title="Could not load system status"
          description={status.error.message}
          reference={isApiError(status.error) ? status.error.problem?.traceId : undefined}
          onRetry={() => void status.refetch()}
        />
      ) : (
        <SystemStatusPanel status={status.data} />
      )}
    </PageContainer>
  );
}
