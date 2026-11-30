import {
  useCreateFinancialAccount,
  useGetFinancialAccountStatement,
  useListAccounts,
  useListFinancialAccounts,
  useUpdateFinancialAccount,
} from '@erp/api-client';
import type { CreateFinancialAccountRequest, FinancialAccount } from '@erp/contracts';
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const KINDS = ['CASH', 'BANK', 'WALLET', 'CARD_CLEARING', 'WALLET_CLEARING'] as const;
const EMPTY: CreateFinancialAccountRequest = {
  code: '',
  name: '',
  kind: 'BANK',
  glAccountId: '',
  bankName: null,
  accountNumberLast4: null,
  allowNegative: false,
};

/** Financial accounts (spec §12.4): balances are the posted GL balance of the linked account. */
export function FinancialAccountsPage() {
  const allowed = useCan('treasury.read');
  const canManage = useCan('treasury.manage');
  const session = useSession();
  const qc = useQueryClient();
  const list = useListFinancialAccounts({ query: { enabled: allowed } });
  const gl = useListAccounts(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { enabled: canManage } },
  );
  const create = useCreateFinancialAccount();
  const update = useUpdateFinancialAccount();
  const [form, setForm] = useState<CreateFinancialAccountRequest | null>(null);
  const [selected, setSelected] = useState<FinancialAccount | null>(null);
  const today = todayIn(session?.activeOrganization?.timezone);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const statement = useGetFinancialAccountStatement(
    selected?.id ?? '',
    { fromDate: from, toDate: to },
    { query: { enabled: !!selected && !!from && !!to } },
  );
  const refresh = () => invalidatePaths(qc, ['/financial-accounts']);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view treasury accounts." />
      </PageContainer>
    );
  const glOptions = (gl.data?.items ?? []).filter(
    (a) => a.accountType === 'ASSET' && a.isPosting && !a.isControl,
  );
  return (
    <PageContainer>
      <PageHeader
        title="Cash and bank accounts"
        description="Drawers, banks, wallets and merchant clearing accounts. Balances come from the posted general ledger."
        actions={
          canManage ? <Button onClick={() => setForm({ ...EMPTY })}>New account</Button> : undefined
        }
      />
      {form && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New financial account</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate(
                  { data: form },
                  {
                    onSuccess: () => {
                      toast.success('Account created');
                      setForm(null);
                      void refresh();
                    },
                    onError: (err) => toast.error(problemMessage(err)),
                  },
                );
              }}
            >
              <FormField label="Code">
                {(c) => (
                  <Input
                    {...c}
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                  />
                )}
              </FormField>
              <FormField label="Name">
                {(c) => (
                  <Input
                    {...c}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Kind">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={form.kind}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        kind: e.target.value as CreateFinancialAccountRequest['kind'],
                      })
                    }
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k.replace('_', ' ')}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="GL account" hint="Unused asset posting account.">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={form.glAccountId}
                    onChange={(e) => setForm({ ...form, glAccountId: e.target.value })}
                  >
                    <option value="">Select account</option>
                    {glOptions.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Bank name">
                {(c) => (
                  <Input
                    {...c}
                    value={form.bankName ?? ''}
                    onChange={(e) => setForm({ ...form, bankName: e.target.value || null })}
                  />
                )}
              </FormField>
              <FormField label="Account number (last 4)">
                {(c) => (
                  <Input
                    {...c}
                    maxLength={4}
                    value={form.accountNumberLast4 ?? ''}
                    onChange={(e) =>
                      setForm({ ...form, accountNumberLast4: e.target.value || null })
                    }
                  />
                )}
              </FormField>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.allowNegative ?? false}
                  onChange={(e) => setForm({ ...form, allowNegative: e.target.checked })}
                />
                Allow overdraft
              </label>
              <div className="flex gap-2 sm:col-span-3">
                <Button
                  type="submit"
                  disabled={create.isPending || !form.code || !form.name || !form.glAccountId}
                >
                  Create account
                </Button>
                <Button type="button" variant="outline" onClick={() => setForm(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
      {list.error ? (
        <ErrorState title="Accounts unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Financial accounts"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          columns={[
            {
              id: 'code',
              header: 'Account',
              cell: (r) => (
                <Button variant="ghost" onClick={() => setSelected(r)}>
                  {r.code} · {r.name}
                </Button>
              ),
            },
            { id: 'kind', header: 'Kind', cell: (r) => r.kind.replace('_', ' ') },
            {
              id: 'gl',
              header: 'GL account',
              cell: (r) => `${r.glAccountCode} ${r.glAccountName}`,
            },
            {
              id: 'balance',
              header: 'Balance',
              align: 'right',
              cell: (r) => formatAmount(r.balance),
            },
            { id: 'rec', header: 'Reconciled to', cell: (r) => r.lastReconciledDate ?? '—' },
            {
              id: 'status',
              header: 'Status',
              cell: (r) => (
                <StatusBadge status={r.status === 'ACTIVE' ? 'ok' : 'warning'}>
                  {r.status}
                </StatusBadge>
              ),
            },
            {
              id: 'actions',
              header: <span className="sr-only">Actions</span>,
              align: 'right',
              cell: (r) =>
                canManage ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate(
                        {
                          id: r.id,
                          data: {
                            version: r.version,
                            status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                          },
                        },
                        {
                          onSuccess: () => void refresh(),
                          onError: (err) => toast.error(problemMessage(err)),
                        },
                      )
                    }
                  >
                    {r.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                ) : null,
            },
          ]}
        />
      )}
      {selected && (
        <section className="mt-6 grid gap-3" aria-label="Account statement">
          <h2 className="font-semibold">
            Statement · {selected.code} {selected.name}
          </h2>
          <div className="flex flex-wrap gap-2">
            <FormField label="From">
              {(c) => (
                <Input {...c} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              )}
            </FormField>
            <FormField label="To">
              {(c) => (
                <Input {...c} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              )}
            </FormField>
          </div>
          {statement.error ? (
            <ErrorState
              title="Statement unavailable"
              description={problemMessage(statement.error)}
            />
          ) : (
            <>
              <p>
                Opening {formatAmount(statement.data?.openingBalance)} · debits{' '}
                {formatAmount(statement.data?.totalDebit)} · credits{' '}
                {formatAmount(statement.data?.totalCredit)} · closing{' '}
                {formatAmount(statement.data?.closingBalance)}
              </p>
              <DataTable
                label="Statement lines"
                rows={statement.data?.lines ?? []}
                getRowId={(r) => r.journalLineId}
                loading={statement.isPending}
                columns={[
                  { id: 'date', header: 'Date', cell: (r) => r.businessDate },
                  { id: 'entry', header: 'Entry', cell: (r) => r.entryNumber ?? '' },
                  { id: 'desc', header: 'Description', cell: (r) => r.description },
                  { id: 'party', header: 'Party', cell: (r) => r.partyName ?? '' },
                  { id: 'dr', header: 'In', align: 'right', cell: (r) => formatAmount(r.debit) },
                  { id: 'cr', header: 'Out', align: 'right', cell: (r) => formatAmount(r.credit) },
                  {
                    id: 'bal',
                    header: 'Balance',
                    align: 'right',
                    cell: (r) => formatAmount(r.balance),
                  },
                  { id: 'clr', header: 'Cleared', cell: (r) => (r.cleared ? 'Yes' : '') },
                ]}
              />
            </>
          )}
        </section>
      )}
    </PageContainer>
  );
}
