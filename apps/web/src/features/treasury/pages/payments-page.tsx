import {
  isApiError,
  useCreateCreditAllocation,
  useCreatePartyOpeningBalance,
  useCreatePayment,
  useListCustomers,
  useListFinancialAccounts,
  useListOpenItems,
  useListPayments,
  useListVendors,
} from '@erp/api-client';
import type { CreatePaymentRequest, PaymentDirection } from '@erp/contracts';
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
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const DIRECTIONS: { value: PaymentDirection; label: string }[] = [
  { value: 'CUSTOMER_RECEIPT', label: 'Customer receipt' },
  { value: 'CUSTOMER_REFUND', label: 'Customer refund' },
  { value: 'VENDOR_PAYMENT', label: 'Vendor payment' },
  { value: 'VENDOR_REFUND', label: 'Vendor refund' },
];
const LEDGER_PATHS = [
  '/payments',
  '/open-items',
  '/financial-accounts',
  '/journal-entries',
  '/reports',
  '/credit-allocations',
];
const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);

function PartySelect({
  kind,
  value,
  onChange,
  disabled,
}: {
  kind: 'AR' | 'AP';
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const customers = useListCustomers({ pageSize: 100 }, { query: { enabled: kind === 'AR' } });
  const vendors = useListVendors({ pageSize: 100 }, { query: { enabled: kind === 'AP' } });
  const items =
    kind === 'AR'
      ? (customers.data?.items ?? []).filter((c) => !c.isWalkIn)
      : (vendors.data?.items ?? []);
  return (
    <FormField label={kind === 'AR' ? 'Customer' : 'Vendor'}>
      {(c) => (
        <NativeSelect
          {...c}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Select</option>
          {items.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </FormField>
  );
}

/** New receipt/payment/refund with open-item allocations (unallocated becomes an advance). */
function PaymentForm({ onDone }: { onDone: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const accounts = useListFinancialAccounts();
  const mutation = useCreatePayment();
  const [direction, setDirection] = useState<PaymentDirection>('CUSTOMER_RECEIPT');
  const [partyId, setPartyId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(() => todayIn(session?.activeOrganization?.timezone));
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ key: string; body: CreatePaymentRequest } | null>(null);
  const [error, setError] = useState('');
  const kind = direction.startsWith('CUSTOMER') ? 'AR' : 'AP';
  const refund = direction.endsWith('REFUND');
  const items = useListOpenItems(
    { kind, partyId, status: 'OPEN', pageSize: 200 },
    { query: { enabled: !!partyId } },
  );
  const eligible = (items.data?.items ?? []).filter((i) =>
    refund
      ? new ExactDecimal(i.outstandingAmount).lt(0)
      : new ExactDecimal(i.outstandingAmount).gt(0),
  );
  const allocations = Object.entries(alloc)
    .filter(([, v]) => positive(v))
    .map(([openItemId, v]) => ({ openItemId, amount: v }));
  const allocated = allocations.reduce((s, a) => s.plus(a.amount), new ExactDecimal(0));
  const valid =
    !!partyId &&
    !!accountId &&
    positive(amount) &&
    allocated.lte(amount) &&
    (!refund || allocated.eq(amount));
  function autoAllocate() {
    if (!positive(amount)) return;
    let left = new ExactDecimal(amount);
    const next: Record<string, string> = {};
    for (const i of eligible) {
      const room = new ExactDecimal(i.outstandingAmount).abs();
      const take = ExactDecimal.min(left, room);
      if (take.gt(0)) next[i.id] = take.toFixed();
      left = left.minus(take);
    }
    setAlloc(next);
  }
  async function submit() {
    if (mutation.isPending || (!pending && !valid)) return;
    setError('');
    const cmd = pending ?? {
      key: newIdempotencyKey(),
      body: {
        direction,
        partyId,
        financialAccountId: accountId,
        businessDate: date,
        amount,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        allocations,
      },
    };
    setPending(cmd);
    try {
      const p = await mutation.mutateAsync({
        data: cmd.body,
        headers: { 'Idempotency-Key': cmd.key },
      });
      setPending(null);
      toast.success(`${p.documentNumber} posted`);
      await invalidatePaths(qc, LEDGER_PATHS);
      onDone();
    } catch (e) {
      setError(problemMessage(e));
      if (isApiError(e) && [400, 409, 415, 422].includes(e.status)) setPending(null);
    }
  }
  const busy = mutation.isPending || !!pending;
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>New receipt or payment</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && <ErrorState title="Payment rejected or unresolved" description={error} />}
        {pending && <p role="alert">Outcome unknown. Retry posts at most once.</p>}
        <div className="grid gap-2 sm:grid-cols-3">
          <FormField label="Type">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={busy}
                value={direction}
                onChange={(e) => {
                  setDirection(e.target.value as PaymentDirection);
                  setPartyId('');
                  setAlloc({});
                }}
              >
                {DIRECTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <PartySelect
            kind={kind}
            value={partyId}
            disabled={busy}
            onChange={(id) => {
              setPartyId(id);
              setAlloc({});
            }}
          />
          <FormField label="Cash / bank account">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={busy}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                <option value="">Select account</option>
                {accounts.data?.items
                  .filter((a) => a.status === 'ACTIVE')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name} ({formatAmount(a.balance)})
                    </option>
                  ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Date">
            {(c) => (
              <Input
                {...c}
                type="date"
                disabled={busy}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Amount">
            {(c) => (
              <MoneyInput
                {...c}
                scale={6}
                disabled={busy}
                value={amount}
                onValueChange={setAmount}
              />
            )}
          </FormField>
          <FormField label="Reference">
            {(c) => (
              <Input
                {...c}
                maxLength={80}
                disabled={busy}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            )}
          </FormField>
        </div>
        {partyId && (
          <section className="grid gap-2" aria-label="Allocations">
            <div className="flex items-center gap-2">
              <strong>{refund ? 'Credits to refund' : 'Open items to settle'}</strong>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !positive(amount)}
                onClick={autoAllocate}
              >
                Allocate oldest first
              </Button>
            </div>
            {eligible.length === 0 && (
              <p className="text-sm text-muted-foreground">No eligible items.</p>
            )}
            {eligible.map((i) => (
              <div key={i.id} className="grid items-end gap-2 sm:grid-cols-4">
                <span>{i.documentNumber}</span>
                <span>Due {i.dueDate}</span>
                <span>Outstanding {formatAmount(i.outstandingAmount)}</span>
                <FormField label={`Allocate ${i.documentNumber}`}>
                  {(c) => (
                    <MoneyInput
                      {...c}
                      scale={6}
                      disabled={busy}
                      value={alloc[i.id] ?? ''}
                      onValueChange={(v) => setAlloc((a) => ({ ...a, [i.id]: v }))}
                    />
                  )}
                </FormField>
              </div>
            ))}
            <p>
              Allocated {formatAmount(allocated.toFixed())}
              {!refund && positive(amount) && allocated.lt(amount)
                ? ` · ${formatAmount(new ExactDecimal(amount).minus(allocated).toFixed())} stays as an advance`
                : ''}
            </p>
          </section>
        )}
        <FormField label="Notes">
          {(c) => (
            <Textarea
              {...c}
              maxLength={500}
              disabled={busy}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          )}
        </FormField>
        <div className="flex gap-2">
          <Button
            disabled={mutation.isPending || (!pending && !valid)}
            onClick={() => void submit()}
          >
            {pending ? 'Retry same payment' : 'Post'}
          </Button>
          <Button variant="outline" disabled={mutation.isPending} onClick={onDone}>
            Close
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** Applies a credit item against an outstanding item of the same party (no money moves). */
function CreditAllocationForm() {
  const session = useSession();
  const qc = useQueryClient();
  const mutation = useCreateCreditAllocation();
  const [kind, setKind] = useState<'AR' | 'AP'>('AR');
  const [partyId, setPartyId] = useState('');
  const [debit, setDebit] = useState('');
  const [credit, setCredit] = useState('');
  const [amount, setAmount] = useState('');
  const items = useListOpenItems(
    { kind, partyId, status: 'OPEN', pageSize: 200 },
    { query: { enabled: !!partyId } },
  );
  const rows = items.data?.items ?? [];
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Apply credit to an open item</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-3">
        <FormField label="Ledger">
          {(c) => (
            <NativeSelect
              {...c}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as 'AR' | 'AP');
                setPartyId('');
              }}
            >
              <option value="AR">Customer (AR)</option>
              <option value="AP">Vendor (AP)</option>
            </NativeSelect>
          )}
        </FormField>
        <PartySelect kind={kind} value={partyId} onChange={setPartyId} />
        <FormField label="Amount">
          {(c) => <MoneyInput {...c} scale={6} value={amount} onValueChange={setAmount} />}
        </FormField>
        <FormField label="Outstanding item">
          {(c) => (
            <NativeSelect {...c} value={debit} onChange={(e) => setDebit(e.target.value)}>
              <option value="">Select</option>
              {rows
                .filter((i) => new ExactDecimal(i.outstandingAmount).gt(0))
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.documentNumber} · {formatAmount(i.outstandingAmount)}
                  </option>
                ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Credit item">
          {(c) => (
            <NativeSelect {...c} value={credit} onChange={(e) => setCredit(e.target.value)}>
              <option value="">Select</option>
              {rows
                .filter((i) => new ExactDecimal(i.outstandingAmount).lt(0))
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.documentNumber} · {formatAmount(i.outstandingAmount)}
                  </option>
                ))}
            </NativeSelect>
          )}
        </FormField>
        <Button
          className="self-end"
          disabled={mutation.isPending || !debit || !credit || !positive(amount)}
          onClick={() =>
            mutation.mutate(
              {
                data: {
                  debitItemId: debit,
                  creditItemId: credit,
                  amount,
                  businessDate: todayIn(session?.activeOrganization?.timezone),
                },
                headers: { 'Idempotency-Key': newIdempotencyKey() },
              },
              {
                onSuccess: () => {
                  toast.success('Credit applied');
                  setAmount('');
                  setDebit('');
                  setCredit('');
                  void invalidatePaths(qc, LEDGER_PATHS);
                },
                onError: (e) => toast.error(problemMessage(e)),
              },
            )
          }
        >
          Apply credit
        </Button>
      </CardContent>
    </Card>
  );
}

/** Customer/vendor opening balance posted against opening equity with its open item. */
function OpeningBalanceForm() {
  const session = useSession();
  const qc = useQueryClient();
  const mutation = useCreatePartyOpeningBalance();
  const [kind, setKind] = useState<'AR' | 'AP'>('AR');
  const [partyId, setPartyId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => todayIn(session?.activeOrganization?.timezone));
  const [due, setDue] = useState('');
  const [reference, setReference] = useState('');
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Opening balance</CardTitle>
        <p className="text-sm text-muted-foreground">
          Positive = owed (customer owes us / we owe the vendor). Negative = advance or credit. One
          per party and reference.
        </p>
      </CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-3">
        <FormField label="Ledger">
          {(c) => (
            <NativeSelect
              {...c}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as 'AR' | 'AP');
                setPartyId('');
              }}
            >
              <option value="AR">Customer (AR)</option>
              <option value="AP">Vendor (AP)</option>
            </NativeSelect>
          )}
        </FormField>
        <PartySelect kind={kind} value={partyId} onChange={setPartyId} />
        <FormField label="Amount">
          {(c) => (
            <Input
              {...c}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="Date">
          {(c) => (
            <Input {...c} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          )}
        </FormField>
        <FormField label="Due date">
          {(c) => <Input {...c} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}
        </FormField>
        <FormField label="Reference">
          {(c) => (
            <Input
              {...c}
              maxLength={80}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          )}
        </FormField>
        <Button
          className="w-fit"
          disabled={mutation.isPending || !partyId || !/^-?\d+(\.\d+)?$/.test(amount)}
          onClick={() =>
            mutation.mutate(
              {
                data: {
                  kind,
                  partyId,
                  amount,
                  businessDate: date,
                  dueDate: due || null,
                  reference: reference.trim() || null,
                },
                headers: { 'Idempotency-Key': newIdempotencyKey() },
              },
              {
                onSuccess: (item) => {
                  toast.success(`${item.documentNumber} posted`);
                  setAmount('');
                  setReference('');
                  void invalidatePaths(qc, LEDGER_PATHS);
                },
                onError: (e) => toast.error(problemMessage(e)),
              },
            )
          }
        >
          Post opening balance
        </Button>
      </CardContent>
    </Card>
  );
}

export function PaymentsPage() {
  const allowed = useCan('treasury.read');
  const canPay = useCan('treasury.payment');
  const canOpening = useCan('accounting.opening_balance');
  const [panel, setPanel] = useState<'payment' | 'credit' | 'opening' | null>(null);
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState('');
  const list = useListPayments(
    { page, pageSize: 25, direction: (direction || undefined) as PaymentDirection | undefined },
    { query: { enabled: allowed } },
  );
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view payments." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Receipts and payments"
        description="Customer receipts and refunds, vendor payments and refunds, allocated to open items. Unallocated amounts stay as advances."
        actions={
          <div className="flex flex-wrap gap-2">
            {canPay && <Button onClick={() => setPanel('payment')}>New receipt / payment</Button>}
            {canPay && (
              <Button variant="outline" onClick={() => setPanel('credit')}>
                Apply credit
              </Button>
            )}
            {canOpening && (
              <Button variant="outline" onClick={() => setPanel('opening')}>
                Opening balance
              </Button>
            )}
          </div>
        }
      />
      {panel === 'payment' && <PaymentForm onDone={() => setPanel(null)} />}
      {panel === 'credit' && <CreditAllocationForm />}
      {panel === 'opening' && <OpeningBalanceForm />}
      <FormField label="Type" className="mb-2 w-60">
        {(c) => (
          <NativeSelect
            {...c}
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All types</option>
            {DIRECTIONS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      {list.error ? (
        <ErrorState title="Payments unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Payments"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'doc', header: 'Number', cell: (r) => r.documentNumber },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            {
              id: 'type',
              header: 'Type',
              cell: (r) => DIRECTIONS.find((d) => d.value === r.direction)?.label ?? r.direction,
            },
            { id: 'party', header: 'Party', cell: (r) => r.partyName },
            { id: 'account', header: 'Account', cell: (r) => r.financialAccountName },
            { id: 'amount', header: 'Amount', align: 'right', cell: (r) => formatAmount(r.amount) },
            {
              id: 'allocated',
              header: 'Allocated',
              align: 'right',
              cell: (r) => formatAmount(r.allocatedAmount),
            },
            { id: 'ref', header: 'Reference', cell: (r) => r.reference ?? '' },
          ]}
        />
      )}
    </PageContainer>
  );
}
