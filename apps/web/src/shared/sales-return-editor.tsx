import {
  isApiError,
  useCreateSalesReturn,
  useListPosShifts,
  useVoidSalesInvoice,
} from '@erp/api-client';
import type {
  CreateSalesReturnRequest,
  SalesInvoice,
  SalesReturn,
  TenderInput,
} from '@erp/contracts';
import { ExactDecimal, DECIMAL_STRING_PATTERN } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  NativeSelect,
  Textarea,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatAmount, newIdempotencyKey } from './format.ts';
import { problemMessage } from './forms.ts';
import { invalidatePaths, useCan } from './session.tsx';

const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);
export function ReturnEditor({
  invoice,
  onPosted,
  mode = 'RETURN',
  onBusyChange,
}: {
  invoice: SalesInvoice;
  onPosted: (result: SalesReturn) => void;
  /** VOID reverses every remaining line (restocked) as one linked posted void. */
  mode?: 'RETURN' | 'VOID';
  onBusyChange?: (busy: boolean) => void;
}) {
  const isVoid = mode === 'VOID';
  const [lines, setLines] = useState(
    invoice.lines.map((l) => ({ invoiceLineId: l.id, quantity: '', restock: true })),
  );
  const [reason, setReason] = useState('');
  const [shiftId, setShiftId] = useState('');
  // A void starts from the original tenders; card/bank/wallet refunds still need a confirmed reference.
  const [refunds, setRefunds] = useState<TenderInput[]>(() =>
    isVoid && invoice.returnStatus === 'NONE'
      ? invoice.tenders.map((t) => ({ method: t.method, amount: t.amount.replace(/.?0+$/, '') }))
      : [],
  );
  const [error, setError] = useState('');
  const [pending, setPending] = useState<CreateSalesReturnRequest | null>(null);
  const inFlight = useRef(false);
  const shiftless = invoice.channel === 'POS';
  const shiftAllowed = useCan('pos.shift') && !shiftless;
  const shifts = useListPosShifts(
    { status: 'OPEN', pageSize: 100 },
    { query: { enabled: shiftAllowed } },
  );
  const returnMutation = useCreateSalesReturn();
  const voidMutation = useVoidSalesInvoice();
  const mutation = isVoid ? voidMutation : returnMutation;
  const qc = useQueryClient();
  const busy = Boolean(pending) || mutation.isPending;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    if (!pending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);
  const valid =
    reason.trim().length >= (isVoid ? 3 : 1) &&
    (isVoid || lines.some((l) => positive(l.quantity))) &&
    lines.every(
      (l, index) =>
        !l.quantity ||
        (positive(l.quantity) &&
          new ExactDecimal(l.quantity).lte(
            new ExactDecimal(invoice.lines[index]!.quantity).minus(
              invoice.lines[index]!.returnedQuantity,
            ),
          )),
    ) &&
    refunds.every(
      (r) =>
        positive(r.amount) &&
        (r.method === 'CASH' ? shiftless || !!shiftId : !!r.reference?.trim()),
    );
  async function submit() {
    if (inFlight.current || (!pending && !valid)) return;
    if (
      !pending &&
      !window.confirm(
        isVoid
          ? 'Void this sale? Every remaining line is reversed and restocked, with the entered confirmed refunds.'
          : 'Post a permanent return and the entered confirmed refunds?',
      )
    )
      return;
    inFlight.current = true;
    setError('');
    const cmd = pending ?? {
      clientCommandId: newIdempotencyKey(),
      invoiceId: invoice.id,
      reason: reason.trim(),
      shiftId: shiftId || null,
      lines: lines.filter((l) => positive(l.quantity)),
      refunds,
    };
    setPending(cmd);
    try {
      const headers = { 'Idempotency-Key': cmd.clientCommandId };
      const result = isVoid
        ? await voidMutation.mutateAsync({
            id: invoice.id,
            data: {
              clientCommandId: cmd.clientCommandId,
              reason: cmd.reason,
              shiftId: cmd.shiftId,
              refunds: cmd.refunds,
            },
            headers,
          })
        : await returnMutation.mutateAsync({ data: cmd, headers });
      setPending(null);
      onPosted(result);
      await invalidatePaths(qc, [
        '/sales-invoices',
        '/sales-returns',
        '/inventory',
        '/pos/shifts',
        '/journal-entries',
        '/open-items',
        '/reports',
      ]);
    } catch (e) {
      setError(problemMessage(e));
      if (isApiError(e) && [400, 415, 422].includes(e.status)) setPending(null);
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{isVoid ? 'Void posted sale' : 'Post return / credit note'}</CardTitle>
        <p className="text-sm text-muted-foreground">
          The server reduces outstanding AR first, then records the entered refunds and any
          remaining customer credit. Manual refunds must already be confirmed; this screen does not
          send money.
        </p>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && <ErrorState title="Return rejected or unresolved" description={error} />}
        {pending && (
          <p role="alert">
            Do not refund again. Retry the same command to recover the outcome:{' '}
            {pending.clientCommandId}
          </p>
        )}
        {isVoid && (
          <p>
            All remaining quantities are reversed at their original price, tax and cost and
            restocked to the original lots. The original invoice stays unchanged and is shown as
            voided.
          </p>
        )}
        {!isVoid &&
          invoice.lines.map((l, i) => (
            <div className="grid gap-2 rounded border p-3" key={l.id}>
              <strong>{l.description}</strong>
              <p>
                Sold {l.quantity} · already returned {l.returnedQuantity} · original gross{' '}
                {formatAmount(l.gross)}
              </p>
              <FormField label={`Return quantity ${l.sku}`}>
                {(c) => (
                  <Input
                    {...c}
                    inputMode="decimal"
                    disabled={busy || new ExactDecimal(l.quantity).eq(l.returnedQuantity)}
                    value={lines[i]!.quantity}
                    onChange={(e) =>
                      setLines((rows) =>
                        rows.map((r, j) => (j === i ? { ...r, quantity: e.target.value } : r)),
                      )
                    }
                  />
                )}
              </FormField>
              <label>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={lines[i]!.restock}
                  onChange={(e) =>
                    setLines((rows) =>
                      rows.map((r, j) => (j === i ? { ...r, restock: e.target.checked } : r)),
                    )
                  }
                />{' '}
                Resaleable / restock original lot
              </label>
            </div>
          ))}
        <FormField label={isVoid ? 'Void reason' : 'Return reason'}>
          {(c) => (
            <Textarea
              {...c}
              disabled={busy}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </FormField>
        {!shiftless && (
          <FormField label="Register shift (required for cash refund)">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={busy}
                value={shiftId}
                onChange={(e) => setShiftId(e.target.value)}
              >
                <option value="">No shift</option>
                {shifts.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.registerCode} · {s.cashierName}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        )}
        {refunds.map((r, i) => (
          <div className="grid gap-2 rounded border p-2" key={i}>
            <FormField label="Refund method">
              {(c) => (
                <NativeSelect
                  {...c}
                  disabled={busy}
                  value={r.method}
                  onChange={(e) =>
                    setRefunds((rows) =>
                      rows.map((x, j) =>
                        j === i
                          ? { method: e.target.value as TenderInput['method'], amount: x.amount }
                          : x,
                      ),
                    )
                  }
                >
                  {(['CASH', 'CARD', 'BANK', 'WALLET'] as const).map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Refund amount">
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  disabled={busy}
                  value={r.amount}
                  onValueChange={(v) =>
                    setRefunds((rows) => rows.map((x, j) => (j === i ? { ...x, amount: v } : x)))
                  }
                />
              )}
            </FormField>
            {r.method !== 'CASH' && (
              <FormField label="Confirmed refund reference">
                {(c) => (
                  <Input
                    {...c}
                    maxLength={80}
                    disabled={busy}
                    value={r.reference ?? ''}
                    onChange={(e) =>
                      setRefunds((rows) =>
                        rows.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)),
                      )
                    }
                  />
                )}
              </FormField>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setRefunds((rows) => rows.filter((_, j) => j !== i))}
            >
              Remove refund
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          disabled={busy || refunds.length >= 10}
          onClick={() => setRefunds((rows) => [...rows, { method: 'CASH', amount: '' }])}
        >
          Add confirmed refund
        </Button>
        <Button disabled={mutation.isPending || (!pending && !valid)} onClick={() => void submit()}>
          {pending
            ? `Retry same ${isVoid ? 'void' : 'return'}`
            : isVoid
              ? 'Post void'
              : 'Post return'}
        </Button>
      </CardContent>
    </Card>
  );
}
