import {
  useClosePosShift,
  useGetPosShift,
  useListAccounts,
  useListPosShifts,
  useListRegisters,
  useOpenPosShift,
  useRecordCashEvent,
} from '@erp/api-client';
import type { CashEventRequest, PosShift } from '@erp/contracts';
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
import { useForm } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { formatAmount, newIdempotencyKey } from '../../../shared/format.ts';
import { applyServerErrors, fieldError, problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const validCash = (v: string) =>
  DECIMAL_STRING_PATTERN.test(v) && !v.startsWith('-')
    ? undefined
    : 'Enter a nonnegative decimal amount.';

/** Retry an unchanged command with the same key; an edited payload is a new command. */
function useCommandKey() {
  const last = useRef<{ signature: string; key: string } | null>(null);
  return {
    get: (payload: unknown) => {
      const signature = JSON.stringify(payload);
      if (last.current?.signature !== signature)
        last.current = { signature, key: newIdempotencyKey() };
      return { 'Idempotency-Key': last.current.key };
    },
    clear: () => {
      last.current = null;
    },
  };
}

function useRefreshShifts() {
  const queryClient = useQueryClient();
  return () =>
    invalidatePaths(queryClient, ['/pos/shifts', '/journal-entries', '/reports', '/audit-events']);
}

function OpenShift({ onOpen }: { onOpen: (id: string) => void }) {
  const canReadLocations = useCan('organization.read');
  const registers = useListRegisters(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { enabled: canReadLocations } },
  );
  const open = useOpenPosShift();
  const refresh = useRefreshShifts();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { registerId: '', openingFloat: '0' },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      try {
        const shift = await open.mutateAsync({ data: value });
        await refresh();
        onOpen(shift.id);
        formApi.reset();
        toast.success('Shift opened');
      } catch (e) {
        setError(applyServerErrors(formApi, e));
      }
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Open register shift</CardTitle>
      </CardHeader>
      <CardContent>
        {!canReadLocations ? (
          <p className="text-sm text-muted-foreground">
            Register selection requires organization.read. Ask an administrator to grant register
            access.
          </p>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void form.handleSubmit();
            }}
          >
            {registers.error ? (
              <ErrorState
                title="Could not load registers"
                description={problemMessage(registers.error)}
              />
            ) : null}
            {error ? <ErrorState title="Could not open shift" description={error} /> : null}
            <form.Field
              name="registerId"
              validators={{ onSubmit: ({ value }) => (value ? undefined : 'Select a register.') }}
            >
              {(f) => (
                <FormField label="Register" error={fieldError(f.state.meta.errors)}>
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={f.state.value}
                      onChange={(e) => f.handleChange(e.target.value)}
                      disabled={registers.isPending}
                    >
                      <option value="">Select register</option>
                      {registers.data?.items.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.code} — {r.name}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="openingFloat"
              validators={{ onSubmit: ({ value }) => validCash(value) }}
            >
              {(f) => (
                <FormField
                  label="Existing cash in drawer"
                  error={fieldError(f.state.meta.errors)}
                  hint="A count only. Record actual cash transfers separately."
                >
                  {(c) => (
                    <MoneyInput
                      {...c}
                      scale={6}
                      value={f.state.value}
                      onValueChange={f.handleChange}
                    />
                  )}
                </FormField>
              )}
            </form.Field>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(busy) => (
                <Button type="submit" disabled={busy || open.isPending || registers.isPending}>
                  {busy ? 'Opening…' : 'Open shift'}
                </Button>
              )}
            </form.Subscribe>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

const DENOMINATIONS = ['5000', '1000', '500', '100', '50', '20', '10', '5', '2', '1'];

/** Cash count helper: notes/coins by denomination plus loose change, summed exactly. */
function DenominationCount({ onUse }: { onUse: (total: string) => void }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [loose, setLoose] = useState('');
  const whole = (v: string) => /^d{1,6}$/.test(v);
  const total = DENOMINATIONS.reduce(
    (sum, d) => (whole(counts[d] ?? '') ? sum.plus(new ExactDecimal(d).times(counts[d]!)) : sum),
    DECIMAL_STRING_PATTERN.test(loose) ? new ExactDecimal(loose) : new ExactDecimal(0),
  );
  return (
    <fieldset className="grid gap-2 rounded border p-2">
      <legend className="px-1 text-sm font-medium">Denomination count</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {DENOMINATIONS.map((d) => (
          <FormField key={d} label={`× ${d}`}>
            {(c) => (
              <Input
                {...c}
                inputMode="numeric"
                value={counts[d] ?? ''}
                onChange={(e) => setCounts((x) => ({ ...x, [d]: e.target.value }))}
              />
            )}
          </FormField>
        ))}
      </div>
      <FormField label="Loose coins / other amount">
        {(c) => <MoneyInput {...c} scale={6} value={loose} onValueChange={setLoose} />}
      </FormField>
      <div className="flex items-center gap-2">
        <span>Total {formatAmount(total.toFixed())}</span>
        <Button type="button" variant="outline" onClick={() => onUse(total.toFixed())}>
          Use as counted cash
        </Button>
      </div>
    </fieldset>
  );
}

function CloseShift({ shift }: { shift: PosShift }) {
  const close = useClosePosShift();
  const refresh = useRefreshShifts();
  const key = useCommandKey();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { countedCash: '', notes: '' },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      const data = {
        version: shift.version,
        countedCash: value.countedCash,
        notes: value.notes.trim() || null,
      };
      try {
        await close.mutateAsync({ id: shift.id, data, headers: key.get(data) });
        key.clear();
        await refresh();
        toast.success('Shift closed');
      } catch (e) {
        setError(applyServerErrors(formApi, e));
      }
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Close shift</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void form.handleSubmit();
          }}
        >
          {error ? <ErrorState title="Could not close shift" description={error} /> : null}
          <DenominationCount onUse={(total) => form.setFieldValue('countedCash', total)} />
          <form.Field name="countedCash" validators={{ onSubmit: ({ value }) => validCash(value) }}>
            {(f) => (
              <FormField label="Counted drawer cash" error={fieldError(f.state.meta.errors)}>
                {(c) => (
                  <MoneyInput
                    {...c}
                    scale={6}
                    value={f.state.value}
                    onValueChange={f.handleChange}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <form.Field name="notes">
            {(f) => (
              <FormField
                label="Reconciliation notes"
                hint="A variance requires a reason and journal posting permission."
                error={fieldError(f.state.meta.errors)}
              >
                {(c) => (
                  <Textarea
                    {...c}
                    maxLength={500}
                    value={f.state.value}
                    onChange={(e) => f.handleChange(e.target.value)}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(busy) => (
              <Button type="submit" disabled={busy || close.isPending}>
                {busy ? 'Closing…' : 'Confirm and close shift'}
              </Button>
            )}
          </form.Subscribe>
        </form>
      </CardContent>
    </Card>
  );
}

function CashEvent({ shift }: { shift: PosShift }) {
  const accounts = useListAccounts({ status: 'ACTIVE', postingOnly: true, pageSize: 200 });
  const cash = useRecordCashEvent();
  const refresh = useRefreshShifts();
  const key = useCommandKey();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      type: 'PAY_IN' as CashEventRequest['type'],
      amount: '',
      accountId: '',
      reason: '',
    },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      const data = { ...value, reason: value.reason.trim() };
      try {
        await cash.mutateAsync({ id: shift.id, data, headers: key.get(data) });
        key.clear();
        formApi.reset();
        await refresh();
        toast.success('Cash movement posted');
      } catch (e) {
        setError(applyServerErrors(formApi, e));
      }
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cash movement</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void form.handleSubmit();
          }}
        >
          {error ? <ErrorState title="Could not post cash movement" description={error} /> : null}
          {accounts.error ? (
            <ErrorState
              title="Could not load accounts"
              description={problemMessage(accounts.error)}
            />
          ) : null}
          <form.Field name="type">
            {(f) => (
              <FormField label="Direction">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={f.state.value}
                    onChange={(e) => f.handleChange(e.target.value as CashEventRequest['type'])}
                  >
                    <option value="PAY_IN">Pay in</option>
                    <option value="PAY_OUT">Pay out</option>
                  </NativeSelect>
                )}
              </FormField>
            )}
          </form.Field>
          <form.Field name="amount" validators={{ onSubmit: ({ value }) => validCash(value) }}>
            {(f) => (
              <FormField label="Amount" error={fieldError(f.state.meta.errors)}>
                {(c) => (
                  <MoneyInput
                    {...c}
                    scale={6}
                    value={f.state.value}
                    onValueChange={f.handleChange}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.values.type}>
            {(type) => (
              <form.Field
                name="accountId"
                validators={{
                  onSubmit: ({ value }) => (value ? undefined : 'Choose a counter account.'),
                }}
              >
                {(f) => (
                  <FormField
                    label="Counter account"
                    error={fieldError(f.state.meta.errors)}
                    hint="Must be distinct from the configured drawer account."
                  >
                    {(c) => (
                      <NativeSelect
                        {...c}
                        value={f.state.value}
                        onChange={(e) => f.handleChange(e.target.value)}
                      >
                        <option value="">Select account</option>
                        {accounts.data?.items
                          .filter(
                            (a) =>
                              !a.isControl &&
                              ((a.accountType === 'ASSET' &&
                                ['CASH', 'BANK'].includes(a.subtype ?? '')) ||
                                (type === 'PAY_OUT' && a.accountType === 'EXPENSE')),
                          )
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} — {a.name}
                            </option>
                          ))}
                      </NativeSelect>
                    )}
                  </FormField>
                )}
              </form.Field>
            )}
          </form.Subscribe>
          <form.Field
            name="reason"
            validators={{
              onSubmit: ({ value }) => (value.trim().length >= 3 ? undefined : 'Enter a reason.'),
            }}
          >
            {(f) => (
              <FormField label="Reason" error={fieldError(f.state.meta.errors)}>
                {(c) => (
                  <Textarea
                    {...c}
                    maxLength={300}
                    value={f.state.value}
                    onChange={(e) => f.handleChange(e.target.value)}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(busy) => (
              <Button type="submit" disabled={busy || cash.isPending || accounts.isPending}>
                {busy ? 'Posting…' : 'Post cash movement'}
              </Button>
            )}
          </form.Subscribe>
        </form>
      </CardContent>
    </Card>
  );
}

function ShiftDetails({ shift }: { shift: PosShift }) {
  const session = useSession();
  const canJournal = useCan('journal.post');
  const canCash = useCan('pos.cash');
  const canAccounts = useCan('accounting.account.read');
  const canClose = shift.cashierUserId === session?.user.id || canJournal;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>
            {shift.registerCode} — {shift.status}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {shift.cashierName} · {shift.businessDate}
          </p>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ['Opening float', shift.openingFloat],
              ['Expected cash', shift.expectedCash],
              ['Counted cash', shift.countedCash],
              ['Variance', shift.variance],
              ['Cash applied', shift.totals.cash],
              ['Card', shift.totals.card],
              ['Bank', shift.totals.bank],
              ['Wallet', shift.totals.wallet],
              ['Customer credit', shift.totals.credit],
              ['Cash refunds', shift.totals.cashRefunds],
              ['Pay-ins', shift.totals.payIns],
              ['Pay-outs', shift.totals.payOuts],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-mono text-lg">{formatAmount(value)}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      <DataTable
        label="Cash movement history"
        rows={shift.cashEvents}
        getRowId={(r) => r.id}
        columns={[
          { id: 'type', header: 'Direction', cell: (r) => r.type },
          { id: 'amount', header: 'Amount', cell: (r) => formatAmount(r.amount) },
          { id: 'reason', header: 'Reason', cell: (r) => r.reason },
        ]}
      />
      {shift.status === 'OPEN' && (
        <div className="grid gap-4 lg:grid-cols-2">
          {canClose && <CloseShift key={shift.id} shift={shift} />}
          {canCash && canJournal && canAccounts && <CashEvent key={shift.id} shift={shift} />}
        </div>
      )}
    </div>
  );
}

export function ShiftsPage() {
  const canShift = useCan('pos.shift');
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState(1);
  const list = useListPosShifts({ page, pageSize: 25 }, { query: { enabled: canShift } });
  const detail = useGetPosShift(selected, { query: { enabled: canShift && Boolean(selected) } });
  if (!canShift)
    return (
      <PageContainer>
        <ErrorState
          title="Permission required"
          description="You do not have permission to manage register shifts."
        />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Register shifts"
        description="Open, reconcile and close cash drawers. Use the POS terminal for sales."
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          <OpenShift onOpen={setSelected} />
          {list.error ? (
            <ErrorState title="Could not load shifts" description={problemMessage(list.error)} />
          ) : (
            <DataTable
              label="Register shifts"
              rows={list.data?.items ?? []}
              loading={list.isPending}
              getRowId={(r) => r.id}
              onRowClick={(r) => setSelected(r.id)}
              pagination={{
                page,
                pageSize: 25,
                total: list.data?.total ?? 0,
                onPageChange: setPage,
              }}
              columns={[
                {
                  id: 'register',
                  header: 'Register',
                  cell: (r) => (
                    <span
                      className={r.id === selected ? 'font-semibold text-primary' : 'font-medium'}
                      aria-current={r.id === selected ? 'true' : undefined}
                    >
                      {r.registerCode}
                    </span>
                  ),
                },
                { id: 'status', header: 'Status', cell: (r) => r.status },
                { id: 'date', header: 'Date', cell: (r) => r.businessDate },
              ]}
            />
          )}
        </div>
        {selected ? (
          detail.error ? (
            <ErrorState title="Could not load shift" description={problemMessage(detail.error)} />
          ) : detail.data ? (
            <ShiftDetails key={selected} shift={detail.data} />
          ) : (
            <p role="status">Loading shift…</p>
          )
        ) : (
          <p className="text-sm text-muted-foreground">Select a shift to see its report.</p>
        )}
      </div>
    </PageContainer>
  );
}
