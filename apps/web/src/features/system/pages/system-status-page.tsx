import { isApiError } from '@erp/api-client';
import { Button, ErrorState, LoadingSkeleton, PageContainer, PageHeader } from '@erp/ui';
import { RefreshCw } from 'lucide-react';
import { useSystemStatus } from '../api/system-api.ts';
import { SystemStatusPanel } from '../components/system-status-panel.tsx';

export function SystemStatusPage() {
  const status = useSystemStatus();
  return (
    <PageContainer>
      <PageHeader
        title="System status"
        description="Phase 0 foundation: contract-first API, real PostgreSQL and generated client."
        actions={
          <Button
            variant="outline"
            onClick={() => void status.refetch()}
            disabled={status.isFetching}
          >
            <RefreshCw
              aria-hidden="true"
              className={status.isFetching ? 'animate-spin' : undefined}
            />
            Refresh
          </Button>
        }
      />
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
