import { useListJournalEntries } from '@erp/api-client';
import type { JournalEntrySummary, JournalKind, JournalStatus } from '@erp/contracts';
import {
  Button,
  DataTable,
  type DataTableColumn,
  ErrorState,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
} from '@erp/ui';
import { Plus } from 'lucide-react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';

export interface JournalListSearch {
  page?: number;
  status?: JournalStatus;
  kind?: JournalKind;
  fromDate?: string;
  toDate?: string;
  q?: string;
}

const STATUS_TONE = { DRAFT: 'warning', POSTED: 'ok', CANCELLED: 'unknown' } as const;

/** Filters live in the URL (shareable, survive refresh); the route owns parsing. */
export function JournalListPage({
  search,
  onSearchChange,
  onOpen,
  onNew,
}: {
  search: JournalListSearch;
  onSearchChange: (next: JournalListSearch) => void;
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const canCreate = useCan('journal.create');
  const page = search.page ?? 1;
  const list = useListJournalEntries({ ...search, page, pageSize: 25 });
  const set = (patch: Partial<JournalListSearch>) =>
    onSearchChange({ ...search, ...patch, page: 1 });

  const columns: DataTableColumn<JournalEntrySummary>[] = [
    { id: 'date', header: 'Date', cell: (e) => e.businessDate },
    {
      id: 'number',
      header: 'Number',
      cell: (e) => <span className="font-mono">{e.entryNumber ?? '—'}</span>,
    },
    {
      id: 'description',
      header: 'Description',
      cell: (e) => <span className="line-clamp-1">{e.description}</span>,
    },
    { id: 'kind', header: 'Kind', cell: (e) => e.kind },
    {
      id: 'status',
      header: 'Status',
      cell: (e) => (
        <StatusBadge status={STATUS_TONE[e.status]}>
          {e.reversedByEntryId ? 'REVERSED' : e.status}
        </StatusBadge>
      ),
    },
    {
      id: 'amount',
      header: 'Amount',
      align: 'right',
      cell: (e) => <span className="font-mono tabular-nums">{formatAmount(e.totalDebit)}</span>,
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Journals"
        description="Journal register. Posted entries are immutable; corrections are reversals."
        actions={
          canCreate ? (
            <Button onClick={onNew}>
              <Plus aria-hidden="true" /> New journal
            </Button>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap gap-3">
        <Input
          aria-label="Search journals"
          placeholder="Number or description"
          className="max-w-xs"
          value={search.q ?? ''}
          onChange={(e) => set({ q: e.target.value || undefined })}
        />
        <NativeSelect
          aria-label="Status"
          className="max-w-40"
          value={search.status ?? ''}
          onChange={(e) =>
            set({ status: (e.target.value || undefined) as JournalStatus | undefined })
          }
        >
          <option value="">Any status</option>
          <option value="DRAFT">Draft</option>
          <option value="POSTED">Posted</option>
          <option value="CANCELLED">Cancelled</option>
        </NativeSelect>
        <NativeSelect
          aria-label="Kind"
          className="max-w-40"
          value={search.kind ?? ''}
          onChange={(e) => set({ kind: (e.target.value || undefined) as JournalKind | undefined })}
        >
          <option value="">Any kind</option>
          <option value="MANUAL">Manual</option>
          <option value="OPENING">Opening</option>
          <option value="REVERSAL">Reversal</option>
        </NativeSelect>
        <Input
          aria-label="From date"
          type="date"
          className="max-w-44"
          value={search.fromDate ?? ''}
          onChange={(e) => set({ fromDate: e.target.value || undefined })}
        />
        <Input
          aria-label="To date"
          type="date"
          className="max-w-44"
          value={search.toDate ?? ''}
          onChange={(e) => set({ toDate: e.target.value || undefined })}
        />
      </div>
      {list.isError ? (
        <ErrorState
          title="Could not load journals"
          description={problemMessage(list.error)}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <DataTable
          label="Journal entries"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(e) => e.id}
          loading={list.isPending}
          onRowClick={(e) => onOpen(e.id)}
          emptyMessage="No journal entries match these filters."
          pagination={
            list.data
              ? {
                  page,
                  pageSize: 25,
                  total: list.data.total,
                  onPageChange: (p) => onSearchChange({ ...search, page: p }),
                }
              : undefined
          }
        />
      )}
    </PageContainer>
  );
}
