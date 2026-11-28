import { useListAuditEvents } from '@erp/api-client';
import type { AuditEvent } from '@erp/contracts';
import {
  DataTable,
  type DataTableColumn,
  ErrorState,
  Input,
  PageContainer,
  PageHeader,
} from '@erp/ui';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

export function AuditLogPage() {
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const events = useListAuditEvents({
    page,
    pageSize: 50,
    ...(/^[a-z][a-z_]{1,63}$/.test(entityType) ? { entityType } : {}),
  });
  const columns: DataTableColumn<AuditEvent>[] = [
    { id: 'when', header: 'When', cell: (e) => formatDateTime(e.occurredAt) },
    {
      id: 'action',
      header: 'Action',
      cell: (e) => <span className="font-mono text-xs">{e.action}</span>,
    },
    {
      id: 'entity',
      header: 'Entity',
      cell: (e) => `${e.entityType}${e.entityId ? ` · ${e.entityId.slice(0, 8)}…` : ''}`,
    },
    { id: 'actor', header: 'By', cell: (e) => e.actor?.displayName ?? 'System' },
    { id: 'reason', header: 'Reason', cell: (e) => e.reason ?? '' },
  ];
  return (
    <PageContainer>
      <PageHeader
        title="Audit trail"
        description="Append-only record of security and financial events in this organization."
      />
      <Input
        aria-label="Filter by entity type"
        placeholder="Entity type, e.g. journal_entry"
        className="mb-4 max-w-xs"
        value={entityType}
        onChange={(e) => {
          setEntityType(e.target.value.trim());
          setPage(1);
        }}
      />
      {events.isError ? (
        <ErrorState
          title="Could not load the audit trail"
          description={problemMessage(events.error)}
        />
      ) : (
        <DataTable
          label="Audit events"
          columns={columns}
          rows={events.data?.items ?? []}
          getRowId={(e) => e.id}
          loading={events.isPending}
          pagination={
            events.data
              ? { page, pageSize: 50, total: events.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
    </PageContainer>
  );
}
