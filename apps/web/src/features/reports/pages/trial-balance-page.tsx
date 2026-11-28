import { useGetTrialBalance } from '@erp/api-client';
import type { TrialBalanceRow } from '@erp/contracts';
import {
  DataTable,
  type DataTableColumn,
  ErrorState,
  FormField,
  Input,
  PageContainer,
  PageHeader,
  StatusBadge,
} from '@erp/ui';
import { formatAmount, formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

export interface TrialBalanceSearch {
  fromDate: string;
  toDate: string;
  includeZero?: boolean;
}

const amount = (v: string) => (
  <span className="font-mono tabular-nums">{v === '0.00' || v === '0' ? '' : formatAmount(v)}</span>
);

export function TrialBalancePage({
  search,
  onSearchChange,
}: {
  search: TrialBalanceSearch;
  onSearchChange: (s: TrialBalanceSearch) => void;
}) {
  const tb = useGetTrialBalance({
    fromDate: search.fromDate,
    toDate: search.toDate,
    includeZero: search.includeZero ?? false,
  });
  const columns: DataTableColumn<TrialBalanceRow>[] = [
    { id: 'code', header: 'Code', cell: (r) => <span className="font-mono">{r.accountCode}</span> },
    { id: 'name', header: 'Account', cell: (r) => r.accountName },
    { id: 'od', header: 'Opening Dr', align: 'right', cell: (r) => amount(r.openingDebit) },
    { id: 'oc', header: 'Opening Cr', align: 'right', cell: (r) => amount(r.openingCredit) },
    { id: 'pd', header: 'Period Dr', align: 'right', cell: (r) => amount(r.periodDebit) },
    { id: 'pc', header: 'Period Cr', align: 'right', cell: (r) => amount(r.periodCredit) },
    { id: 'cd', header: 'Closing Dr', align: 'right', cell: (r) => amount(r.closingDebit) },
    { id: 'cc', header: 'Closing Cr', align: 'right', cell: (r) => amount(r.closingCredit) },
  ];
  const totals = tb.data?.totals;

  return (
    <PageContainer>
      <PageHeader
        title="Trial balance"
        description="From posted journal lines only. Reversed entries and their reversals are both included."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <FormField label="From" className="w-44">
          {(c) => (
            <Input
              {...c}
              type="date"
              value={search.fromDate}
              onChange={(e) => onSearchChange({ ...search, fromDate: e.target.value })}
            />
          )}
        </FormField>
        <FormField label="To" className="w-44">
          {(c) => (
            <Input
              {...c}
              type="date"
              value={search.toDate}
              onChange={(e) => onSearchChange({ ...search, toDate: e.target.value })}
            />
          )}
        </FormField>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            checked={search.includeZero ?? false}
            onChange={(e) => onSearchChange({ ...search, includeZero: e.target.checked })}
          />
          Include accounts without activity
        </label>
        {tb.data ? (
          <div className="pb-2">
            <StatusBadge status={tb.data.isBalanced ? 'ok' : 'error'}>
              {tb.data.isBalanced ? 'Balanced' : 'NOT balanced'}
            </StatusBadge>
          </div>
        ) : null}
      </div>
      {tb.isError ? (
        <ErrorState
          title="Could not build the trial balance"
          description={problemMessage(tb.error)}
        />
      ) : (
        <DataTable
          label="Trial balance"
          columns={columns}
          rows={tb.data?.rows ?? []}
          getRowId={(r) => r.accountId}
          loading={tb.isPending}
          emptyMessage="No posted activity in this range."
          footer={
            totals ? (
              <tr data-testid="tb-totals">
                <td className="px-3 py-2" colSpan={2}>
                  Totals ({tb.data?.currency})
                </td>
                {[
                  totals.openingDebit,
                  totals.openingCredit,
                  totals.periodDebit,
                  totals.periodCredit,
                  totals.closingDebit,
                  totals.closingCredit,
                ].map((v, i) => (
                  <td key={i} className="px-3 py-2 text-right font-mono tabular-nums">
                    {formatAmount(v)}
                  </td>
                ))}
              </tr>
            ) : undefined
          }
        />
      )}
      {tb.data ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Generated {formatDateTime(tb.data.generatedAt)}
        </p>
      ) : null}
    </PageContainer>
  );
}
