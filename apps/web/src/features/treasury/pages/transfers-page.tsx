import {
  useCreateFundTransfer,
  useListFinancialAccounts,
  useListFundTransfers,
} from '@erp/api-client';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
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
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);

/** Deposits, withdrawals, float moves and card/wallet merchant settlements (never revenue). */
export function TransfersPage() {
  const allowed = useCan('treasury.read');
  const canTransfer = useCan('treasury.transfer');
  const session = useSession();
  const qc = useQueryClient();
  const accounts = useListFinancialAccounts({ query: { enabled: allowed } });
  const [page, setPage] = useState(1);
  const list = useListFundTransfers({ page, pageSize: 25 }, { query: { enabled: allowed } });
  const mutation = useCreateFundTransfer();
  const [kind, setKind] = useState<'TRANSFER' | 'SETTLEMENT'>('TRANSFER');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('0');
  const [date, setDate] = useState(() => todayIn(session?.activeOrganization?.timezone));
  const [reference, setReference] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view transfers." />
      </PageContainer>
    );
  const active = (accounts.data?.items ?? []).filter((a) => a.status === 'ACTIVE');
  const sources =
    kind === 'SETTLEMENT'
      ? active.filter((a) => a.kind === 'CARD_CLEARING' || a.kind === 'WALLET_CLEARING')
      : active;
  const targets = kind === 'SETTLEMENT' ? active.filter((a) => a.kind === 'BANK') : active;
  const net =
    positive(amount) && DECIMAL_STRING_PATTERN.test(fee || '0')
      ? new ExactDecimal(amount).minus(fee || '0').toFixed()
      : '';
  return (
    <PageContainer>
      <PageHeader
        title="Transfers and settlements"
        description="Move funds between cash, bank and wallet accounts, or settle card/wallet clearing into the bank net of merchant fees."
      />
      {canTransfer && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New transfer</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-4">
            <FormField label="Type">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value as typeof kind);
                    setFrom('');
                    setTo('');
                  }}
                >
                  <option value="TRANSFER">Transfer / deposit</option>
                  <option value="SETTLEMENT">Merchant settlement</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField label="From">
              {(c) => (
                <NativeSelect {...c} value={from} onChange={(e) => setFrom(e.target.value)}>
                  <option value="">Select</option>
                  {sources.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name} ({formatAmount(a.balance)})
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="To">
              {(c) => (
                <NativeSelect {...c} value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">Select</option>
                  {targets
                    .filter((a) => a.id !== from)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Date">
              {(c) => (
                <Input {...c} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              )}
            </FormField>
            <FormField label="Gross amount">
              {(c) => <MoneyInput {...c} scale={6} value={amount} onValueChange={setAmount} />}
            </FormField>
            <FormField label="Fee">
              {(c) => <MoneyInput {...c} scale={6} value={fee} onValueChange={setFee} />}
            </FormField>
            <FormField label="Reference / batch">
              {(c) => (
                <Input
                  {...c}
                  maxLength={80}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              )}
            </FormField>
            <div className="grid content-end gap-1">
              <span className="text-sm">Destination receives {net ? formatAmount(net) : '—'}</span>
              <Button
                disabled={mutation.isPending || !from || !to || !positive(amount)}
                onClick={() =>
                  mutation.mutate(
                    {
                      data: {
                        kind,
                        fromAccountId: from,
                        toAccountId: to,
                        businessDate: date,
                        amount,
                        fee: fee || '0',
                        reference: reference.trim() || null,
                      },
                      headers: { 'Idempotency-Key': key },
                    },
                    {
                      onSuccess: (t) => {
                        toast.success(`${t.documentNumber} posted`);
                        setAmount('');
                        setFee('0');
                        setReference('');
                        setKey(newIdempotencyKey());
                        void invalidatePaths(qc, [
                          '/fund-transfers',
                          '/financial-accounts',
                          '/journal-entries',
                          '/reports',
                        ]);
                      },
                      onError: (e) => toast.error(problemMessage(e)),
                    },
                  )
                }
              >
                Post transfer
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {list.error ? (
        <ErrorState title="Transfers unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Fund transfers"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'doc', header: 'Number', cell: (r) => r.documentNumber },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'kind', header: 'Type', cell: (r) => r.kind },
            { id: 'from', header: 'From', cell: (r) => r.fromAccountName },
            { id: 'to', header: 'To', cell: (r) => r.toAccountName },
            { id: 'amount', header: 'Gross', align: 'right', cell: (r) => formatAmount(r.amount) },
            { id: 'fee', header: 'Fee', align: 'right', cell: (r) => formatAmount(r.fee) },
            { id: 'net', header: 'Net', align: 'right', cell: (r) => formatAmount(r.netAmount) },
            { id: 'ref', header: 'Reference', cell: (r) => r.reference ?? '' },
          ]}
        />
      )}
    </PageContainer>
  );
}
