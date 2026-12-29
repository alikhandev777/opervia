import { useListTenantUsage } from '@erp/api-client';
import type { TenantUsage } from '@erp/contracts';
import {
  DataTable,
  type DataTableColumn,
  ErrorState,
  Input,
  PageContainer,
  PageHeader,
  StatusBadge,
} from '@erp/ui';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';

const PAGE_SIZE = 25;

function Metric({ used, limit }: { used: number; limit: number | null }) {
  const tone =
    limit !== null && used > limit
      ? 'text-destructive font-medium'
      : limit !== null && limit > 0 && used >= limit * 0.8
        ? 'text-warning-foreground font-medium'
        : '';
  return (
    <span className={`tabular-nums ${tone}`}>
      {used.toLocaleString()} / {limit === null ? 'Unlimited' : limit.toLocaleString()}
    </span>
  );
}

function Attention({ value }: { value: TenantUsage['attention'] }) {
  if (value === 'OVER_LIMIT') return <StatusBadge status="error">Over limit</StatusBadge>;
  if (value === 'NEAR_LIMIT') return <StatusBadge status="warning">Near limit</StatusBadge>;
  return <StatusBadge status="ok">Within plan</StatusBadge>;
}

const columns: DataTableColumn<TenantUsage>[] = [
  {
    id: 'tenant',
    header: 'Tenant',
    cell: (t) => (
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t.name}</span>
        <span className="font-mono text-xs text-muted-foreground">{t.code}</span>
        {t.status === 'SUSPENDED' ? <StatusBadge status="error">Suspended</StatusBadge> : null}
      </span>
    ),
  },
  { id: 'plan', header: 'Plan', cell: (t) => t.plan.name },
  { id: 'users', header: 'Users', cell: (t) => <Metric {...t.users} /> },
  { id: 'branches', header: 'Branches', cell: (t) => <Metric {...t.branches} /> },
  { id: 'parties', header: 'Parties', cell: (t) => <Metric {...t.parties} /> },
  { id: 'storage', header: 'Storage (MB)', cell: (t) => <Metric {...t.storageMb} /> },
  { id: 'daily', header: 'Today', cell: (t) => <Metric {...t.dailyTransactions} /> },
  { id: 'attention', header: 'Status', cell: (t) => <Attention value={t.attention} /> },
];

export function UsagePage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const list = useListTenantUsage({
    page,
    pageSize: PAGE_SIZE,
    ...(search.trim() ? { q: search.trim() } : {}),
  });
  return (
    <PageContainer>
      <PageHeader
        title="Usage and limits"
        description="Each tenant's usage against its plan. Near limit means 80% or more of any limit; over limit means a limit is exceeded."
      />
      <div className="mb-4 max-w-sm">
        <Input
          aria-label="Search tenants"
          placeholder="Search code or name"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>
      {list.isError ? (
        <ErrorState title="Could not load usage" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Tenant usage"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(t) => t.tenantId}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: PAGE_SIZE, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
    </PageContainer>
  );
}
