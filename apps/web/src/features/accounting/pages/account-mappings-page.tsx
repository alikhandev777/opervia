import { useListAccountMappings, useSetAccountMapping } from '@erp/api-client';
import type { AccountMapping } from '@erp/contracts';
import {
  DataTable,
  type DataTableColumn,
  ErrorState,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { useAccountOptions, useInvalidateLedger } from '../api/accounting-api.ts';

export function AccountMappingsPage() {
  const mappings = useListAccountMappings();
  const { all } = useAccountOptions();
  const canManage = useCan('accounting.mapping.manage');
  const setMapping = useSetAccountMapping();
  const invalidate = useInvalidateLedger();

  const columns: DataTableColumn<AccountMapping>[] = [
    {
      id: 'key',
      header: 'Posting key',
      cell: (m) => <span className="font-mono text-xs">{m.key}</span>,
    },
    { id: 'description', header: 'Purpose', cell: (m) => m.description },
    { id: 'type', header: 'Required type', cell: (m) => m.expectedAccountType },
    {
      id: 'account',
      header: 'Account',
      cell: (m) =>
        canManage ? (
          <NativeSelect
            aria-label={`Account for ${m.key}`}
            value={m.accountId ?? ''}
            disabled={setMapping.isPending}
            onChange={(e) =>
              setMapping.mutate(
                { key: m.key, data: { accountId: e.target.value } },
                {
                  onSuccess: () => {
                    toast.success(`${m.key} updated`);
                    void invalidate();
                  },
                  onError: (error) => toast.error(problemMessage(error)),
                },
              )
            }
          >
            {m.accountId ? null : <option value="">Not mapped</option>}
            {all
              .filter((a) => a.isPosting && a.accountType === m.expectedAccountType)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
          </NativeSelect>
        ) : m.accountCode ? (
          `${m.accountCode} · ${m.accountName}`
        ) : (
          '—'
        ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Account mappings"
        description="Posting keys used by automated postings. Changes apply to future postings only; posted lines keep their accounts."
      />
      {mappings.isError ? (
        <ErrorState title="Could not load mappings" description={problemMessage(mappings.error)} />
      ) : (
        <DataTable
          label="Account mappings"
          columns={columns}
          rows={mappings.data?.items ?? []}
          getRowId={(m) => m.key}
          loading={mappings.isPending}
        />
      )}
    </PageContainer>
  );
}
