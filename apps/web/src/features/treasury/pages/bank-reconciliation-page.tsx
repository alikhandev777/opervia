import {
  useAdjustBankStatementLine,
  useCloseBankReconciliation,
  useImportBankStatementLines,
  useListAccounts,
  useListBankReconciliations,
  useListBankStatementLines,
  useListFinancialAccounts,
  useMatchBankStatementLine,
  usePreviewBankReconciliation,
  useUnmatchBankStatementLine,
} from '@erp/api-client';
import type { ImportBankStatementRequest } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

/**
 * Parses "date,amount,reference,description" CSV rows (header optional; quoted fields allowed).
 * Dates must be YYYY-MM-DD; amounts are signed (positive = money in).
 */
export function parseStatementCsv(text: string): ImportBankStatementRequest['lines'] {
  const rows: ImportBankStatementRequest['lines'] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const cells = [...raw.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)]
      .map((m) => m[1]!.replace(/^"|"$/g, '').replace(/""/g, '"').trim())
      .slice(0, 4);
    const [date, amount, reference, description] = cells;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const normalized = (amount ?? '').replace(/[, ]/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(normalized)) continue;
    rows.push({
      statementDate: date,
      amount: normalized,
      reference: reference || null,
      description: description || null,
    });
  }
  return rows;
}

export function BankReconciliationPage() {
  const allowed = useCan('treasury.read');
  const canReconcile = useCan('treasury.reconcile');
  const session = useSession();
  const qc = useQueryClient();
  const accounts = useListFinancialAccounts({ query: { enabled: allowed } });
  const glAccounts = useListAccounts(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { enabled: canReconcile } },
  );
  const [accountId, setAccountId] = useState('');
  const [csv, setCsv] = useState('');
  const [statementDate, setStatementDate] = useState(() =>
    todayIn(session?.activeOrganization?.timezone),
  );
  const [statementBalance, setStatementBalance] = useState('');
  const [adjustAccount, setAdjustAccount] = useState('');
  const lines = useListBankStatementLines(
    accountId,
    { status: 'ALL', pageSize: 200 },
    { query: { enabled: !!accountId } },
  );
  const preview = usePreviewBankReconciliation(
    accountId,
    { statementDate, statementBalance: statementBalance || '0' },
    { query: { enabled: !!accountId && /^-?\d+(\.\d+)?$/.test(statementBalance || '0') } },
  );
  const history = useListBankReconciliations(
    { financialAccountId: accountId || undefined, pageSize: 25 },
    { query: { enabled: allowed } },
  );
  const importLines = useImportBankStatementLines();
  const match = useMatchBankStatementLine();
  const unmatch = useUnmatchBankStatementLine();
  const adjust = useAdjustBankStatementLine();
  const close = useCloseBankReconciliation();
  const refresh = () =>
    invalidatePaths(qc, [
      '/financial-accounts',
      '/bank-statement-lines',
      '/bank-reconciliations',
      '/journal-entries',
      '/reports',
    ]);
  const fail = (e: unknown) => toast.error(problemMessage(e));
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view reconciliations." />
      </PageContainer>
    );
  const banks = (accounts.data?.items ?? []).filter((a) => a.kind !== 'CASH');
  const uncleared = preview.data?.unclearedItems ?? [];
  const counterAccounts = (glAccounts.data?.items ?? []).filter((a) => a.isPosting && !a.isControl);
  return (
    <PageContainer>
      <PageHeader
        title="Bank reconciliation"
        description="Import the bank statement, match each line to a posted entry (or post fees/interest), then close when the difference is zero."
      />
      <FormField label="Account" className="mb-4 w-80">
        {(c) => (
          <NativeSelect {...c} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Select bank or clearing account</option>
            {banks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name} (GL {formatAmount(a.balance)}, reconciled to{' '}
                {a.lastReconciledDate ?? 'never'})
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      {accountId && canReconcile && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>Import statement (CSV)</CardTitle>
            <p className="text-sm text-muted-foreground">
              Columns: date (YYYY-MM-DD), signed amount, reference, description. Re-importing the
              same rows is ignored. Include an opening-balance line on the first import.
            </p>
          </CardHeader>
          <CardContent className="grid gap-2">
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Statement CSV file"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) setCsv(await file.text());
              }}
            />
            <FormField label="Or paste rows">
              {(c) => (
                <Textarea {...c} rows={5} value={csv} onChange={(e) => setCsv(e.target.value)} />
              )}
            </FormField>
            <Button
              className="w-fit"
              disabled={importLines.isPending || !parseStatementCsv(csv).length}
              onClick={() =>
                importLines.mutate(
                  { id: accountId, data: { lines: parseStatementCsv(csv) } },
                  {
                    onSuccess: (r) => {
                      toast.success(`Imported ${r.imported}, skipped ${r.duplicates} duplicate(s)`);
                      setCsv('');
                      void refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              Import {parseStatementCsv(csv).length} line(s)
            </Button>
          </CardContent>
        </Card>
      )}
      {accountId && (
        <>
          <h2 className="mb-2 font-semibold">Statement lines</h2>
          {canReconcile && (
            <FormField label="Counter account for fees / interest" className="mb-2 w-80">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={adjustAccount}
                  onChange={(e) => setAdjustAccount(e.target.value)}
                >
                  <option value="">Select account</option>
                  {counterAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          )}
          {lines.error ? (
            <ErrorState title="Lines unavailable" description={problemMessage(lines.error)} />
          ) : (
            <DataTable
              label="Statement lines"
              rows={lines.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={lines.isPending}
              columns={[
                { id: 'date', header: 'Date', cell: (r) => r.statementDate },
                {
                  id: 'amount',
                  header: 'Amount',
                  align: 'right',
                  cell: (r) => formatAmount(r.amount),
                },
                { id: 'ref', header: 'Reference', cell: (r) => r.reference ?? '' },
                { id: 'desc', header: 'Description', cell: (r) => r.description ?? '' },
                {
                  id: 'status',
                  header: 'Status',
                  cell: (r) =>
                    r.reconciliationId ? (
                      <StatusBadge status="ok">Reconciled</StatusBadge>
                    ) : r.journalLineId ? (
                      <StatusBadge status="ok">Matched {r.matchedEntryNumber}</StatusBadge>
                    ) : (
                      <StatusBadge status="warning">Unmatched</StatusBadge>
                    ),
                },
                {
                  id: 'actions',
                  header: <span className="sr-only">Actions</span>,
                  cell: (r) => {
                    if (!canReconcile || r.reconciliationId) return null;
                    if (r.journalLineId)
                      return (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            unmatch.mutate(
                              { id: r.id, data: {} },
                              { onSuccess: () => void refresh(), onError: fail },
                            )
                          }
                        >
                          Unmatch
                        </Button>
                      );
                    const candidates = uncleared.filter((u) =>
                      new ExactDecimal(u.amount).eq(r.amount),
                    );
                    return (
                      <div className="flex flex-wrap gap-1">
                        {candidates.slice(0, 3).map((u) => (
                          <Button
                            key={u.journalLineId}
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              match.mutate(
                                { id: r.id, data: { journalLineId: u.journalLineId } },
                                { onSuccess: () => void refresh(), onError: fail },
                              )
                            }
                          >
                            Match {u.entryNumber} {u.businessDate}
                          </Button>
                        ))}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!adjustAccount}
                          onClick={() =>
                            adjust.mutate(
                              {
                                id: r.id,
                                data: {
                                  accountId: adjustAccount,
                                  description: r.description || r.reference || 'Bank adjustment',
                                },
                                headers: { 'Idempotency-Key': newIdempotencyKey() },
                              },
                              { onSuccess: () => void refresh(), onError: fail },
                            )
                          }
                        >
                          Post adjustment
                        </Button>
                      </div>
                    );
                  },
                },
              ]}
            />
          )}
          <Card className="my-4">
            <CardHeader>
              <CardTitle>Reconcile</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <div className="flex flex-wrap gap-2">
                <FormField label="Statement date">
                  {(c) => (
                    <Input
                      {...c}
                      type="date"
                      value={statementDate}
                      onChange={(e) => setStatementDate(e.target.value)}
                    />
                  )}
                </FormField>
                <FormField label="Statement ending balance">
                  {(c) => (
                    <Input
                      {...c}
                      inputMode="decimal"
                      value={statementBalance}
                      onChange={(e) => setStatementBalance(e.target.value)}
                    />
                  )}
                </FormField>
              </div>
              {preview.error ? (
                <ErrorState
                  title="Preview unavailable"
                  description={problemMessage(preview.error)}
                />
              ) : preview.data ? (
                <>
                  <p>
                    GL balance {formatAmount(preview.data.glBalance)} = statement{' '}
                    {formatAmount(preview.data.statementBalance)} + uncleared{' '}
                    {formatAmount(preview.data.unclearedNet)} · difference{' '}
                    <strong>{formatAmount(preview.data.difference)}</strong> · unmatched statement
                    lines {preview.data.unmatchedStatementLines}
                  </p>
                  {uncleared.length > 0 && (
                    <ul className="text-sm">
                      {uncleared.map((u) => (
                        <li key={u.journalLineId}>
                          Uncleared {u.businessDate} {u.entryNumber} {u.description}:{' '}
                          {formatAmount(u.amount)}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canReconcile && (
                    <Button
                      className="w-fit"
                      disabled={!preview.data.canClose || close.isPending}
                      onClick={() =>
                        close.mutate(
                          {
                            data: {
                              financialAccountId: accountId,
                              statementDate,
                              statementBalance: statementBalance || '0',
                            },
                          },
                          {
                            onSuccess: () => {
                              toast.success('Reconciliation closed');
                              void refresh();
                            },
                            onError: fail,
                          },
                        )
                      }
                    >
                      Close reconciliation
                    </Button>
                  )}
                </>
              ) : null}
            </CardContent>
          </Card>
        </>
      )}
      <h2 className="mb-2 font-semibold">Closed reconciliations</h2>
      <DataTable
        label="Bank reconciliations"
        rows={history.data?.items ?? []}
        getRowId={(r) => r.id}
        loading={history.isPending}
        columns={[
          { id: 'date', header: 'Statement date', cell: (r) => r.statementDate },
          {
            id: 'bal',
            header: 'Statement balance',
            align: 'right',
            cell: (r) => formatAmount(r.statementBalance),
          },
          {
            id: 'gl',
            header: 'GL balance',
            align: 'right',
            cell: (r) => formatAmount(r.glBalance),
          },
          {
            id: 'unc',
            header: 'Uncleared',
            align: 'right',
            cell: (r) => formatAmount(r.unclearedNet),
          },
          { id: 'lines', header: 'Cleared lines', cell: (r) => r.clearedLines },
          {
            id: 'closed',
            header: 'Closed at',
            cell: (r) => r.closedAt.slice(0, 16).replace('T', ' '),
          },
        ]}
      />
    </PageContainer>
  );
}
