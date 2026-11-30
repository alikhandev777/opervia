import {
  isApiError,
  useCreateSalesInvoice,
  useListCustomers,
  useListWarehouses,
} from '@erp/api-client';
import type {
  CreateSalesInvoiceRequest,
  SaleLineInput,
  SalesInvoice,
  TenderInput,
} from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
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
import { useRef, useState } from 'react';
import { newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { ProductSearch } from '../../../shared/sale-product-search.tsx';
import { SalespersonSelect } from '../../../shared/salesperson-select.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

type Line = SaleLineInput & { key: string; label: string };
const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);
const NON_CASH = ['CARD', 'BANK', 'WALLET'] as const;

/**
 * Back-office (non-POS) sale, posted immediately: the server prices, taxes, issues stock FEFO and
 * posts AR/COGS. Cash belongs to register shifts, so only confirmed card/bank/wallet receipts or
 * customer credit are accepted here.
 */
export function BackOfficeSaleForm({
  exchangeReturnId,
  onPosted,
  onCancel,
}: {
  exchangeReturnId?: string | null;
  onPosted: (invoice: SalesInvoice) => void;
  onCancel: () => void;
}) {
  const session = useSession();
  const canCredit = useCan('sales.credit');
  const scanRef = useRef<HTMLInputElement | null>(null);
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const customers = useListCustomers({ pageSize: 100 });
  const [warehouseId, setWarehouseId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [salesperson, setSalesperson] = useState('');
  const [businessDate, setBusinessDate] = useState(() =>
    todayIn(session?.activeOrganization?.timezone),
  );
  const [lines, setLines] = useState<Line[]>([]);
  const [orderDiscount, setOrderDiscount] = useState('0');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const [pending, setPending] = useState<CreateSalesInvoiceRequest | null>(null);
  const [error, setError] = useState('');
  const mutation = useCreateSalesInvoice();
  const qc = useQueryClient();
  const busy = mutation.isPending;
  const valid =
    !!warehouseId &&
    lines.length > 0 &&
    lines.every(
      (l) => positive(l.quantity) && (!l.discount || DECIMAL_STRING_PATTERN.test(l.discount)),
    ) &&
    DECIMAL_STRING_PATTERN.test(orderDiscount || '0') &&
    tenders.every((t) => positive(t.amount) && !!t.reference?.trim()) &&
    (tenders.length > 0 || (canCredit && !!customerId));

  async function submit() {
    if (busy || (!pending && !valid)) return;
    setError('');
    const cmd: CreateSalesInvoiceRequest = pending ?? {
      clientCommandId: newIdempotencyKey(),
      warehouseId,
      businessDate,
      customerId: customerId || null,
      salespersonUserId: salesperson || null,
      exchangeReturnId: exchangeReturnId || null,
      orderDiscount: orderDiscount || '0',
      notes: notes.trim() || null,
      overrideReason: reason.trim().length >= 3 ? reason.trim() : null,
      lines: lines.map(({ key: _k, label: _l, ...line }) => line),
      tenders,
    };
    setPending(cmd);
    try {
      const invoice = await mutation.mutateAsync({
        data: cmd,
        headers: { 'Idempotency-Key': cmd.clientCommandId },
      });
      setPending(null);
      onPosted(invoice);
      await invalidatePaths(qc, [
        '/sales-invoices',
        '/sales-returns',
        '/inventory',
        '/journal-entries',
        '/open-items',
        '/reports',
      ]);
    } catch (e) {
      setError(problemMessage(e));
      if (isApiError(e) && [400, 415, 422].includes(e.status)) setPending(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {exchangeReturnId ? 'Exchange sale (linked to return)' : 'New back-office sale'}
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Posted immediately at server prices and tax. Any unpaid remainder is customer credit
          (requires a credit customer within limit). Cash sales belong to a POS shift.
        </p>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && <ErrorState title="Sale rejected or unresolved" description={error} />}
        {pending && (
          <p role="alert">
            Outcome unknown. Retry the same command (it never posts twice):{' '}
            {pending.clientCommandId}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-4">
          <FormField label="Warehouse">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={busy || !!pending}
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
              >
                <option value="">Select warehouse</option>
                {warehouses.data?.items.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Customer">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={busy || !!pending}
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">Walk-in (paid in full)</option>
                {customers.data?.items
                  .filter((x) => !x.isWalkIn)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} · {x.name}
                    </option>
                  ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Business date">
            {(c) => (
              <Input
                {...c}
                type="date"
                disabled={busy || !!pending}
                value={businessDate}
                onChange={(e) => setBusinessDate(e.target.value)}
              />
            )}
          </FormField>
          <SalespersonSelect
            value={salesperson}
            onChange={setSalesperson}
            disabled={busy || !!pending}
          />
        </div>
        <ProductSearch
          disabled={busy || !!pending}
          scanRef={scanRef}
          add={(line, label) =>
            setLines((rows) => [...rows, { ...line, label, key: newIdempotencyKey() }])
          }
        />
        {lines.map((l) => (
          <div key={l.key} className="grid items-end gap-2 rounded border p-2 sm:grid-cols-4">
            <strong>{l.label}</strong>
            <FormField label={`Quantity ${l.label}`}>
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  disabled={busy || !!pending}
                  value={l.quantity}
                  onChange={(e) =>
                    setLines((rows) =>
                      rows.map((r) => (r.key === l.key ? { ...r, quantity: e.target.value } : r)),
                    )
                  }
                />
              )}
            </FormField>
            <FormField label={`Line discount ${l.label}`}>
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  disabled={busy || !!pending}
                  value={l.discount ?? ''}
                  onValueChange={(v) =>
                    setLines((rows) =>
                      rows.map((r) => (r.key === l.key ? { ...r, discount: v || null } : r)),
                    )
                  }
                />
              )}
            </FormField>
            <Button
              variant="outline"
              disabled={busy || !!pending}
              onClick={() => setLines((rows) => rows.filter((r) => r.key !== l.key))}
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="grid gap-2 sm:grid-cols-2">
          <FormField label="Order discount">
            {(c) => (
              <MoneyInput
                {...c}
                scale={6}
                disabled={busy || !!pending}
                value={orderDiscount}
                onValueChange={setOrderDiscount}
              />
            )}
          </FormField>
          <FormField label="Discount / price override reason">
            {(c) => (
              <Input
                {...c}
                maxLength={300}
                disabled={busy || !!pending}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </FormField>
        </div>
        {tenders.map((t, i) => (
          <div key={i} className="grid items-end gap-2 rounded border p-2 sm:grid-cols-4">
            <FormField label="Receipt method">
              {(c) => (
                <NativeSelect
                  {...c}
                  disabled={busy || !!pending}
                  value={t.method}
                  onChange={(e) =>
                    setTenders((rows) =>
                      rows.map((x, j) =>
                        j === i ? { ...x, method: e.target.value as TenderInput['method'] } : x,
                      ),
                    )
                  }
                >
                  {NON_CASH.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Amount">
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  disabled={busy || !!pending}
                  value={t.amount}
                  onValueChange={(v) =>
                    setTenders((rows) => rows.map((x, j) => (j === i ? { ...x, amount: v } : x)))
                  }
                />
              )}
            </FormField>
            <FormField label="Confirmed reference">
              {(c) => (
                <Input
                  {...c}
                  maxLength={80}
                  disabled={busy || !!pending}
                  value={t.reference ?? ''}
                  onChange={(e) =>
                    setTenders((rows) =>
                      rows.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)),
                    )
                  }
                />
              )}
            </FormField>
            <Button
              variant="outline"
              disabled={busy || !!pending}
              onClick={() => setTenders((rows) => rows.filter((_, j) => j !== i))}
            >
              Remove receipt
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          disabled={busy || !!pending || tenders.length >= 10}
          onClick={() => setTenders((rows) => [...rows, { method: 'CARD', amount: '' }])}
        >
          Add confirmed receipt
        </Button>
        <FormField label="Notes">
          {(c) => (
            <Textarea
              {...c}
              maxLength={500}
              disabled={busy || !!pending}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          )}
        </FormField>
        <div className="flex gap-2">
          <Button disabled={busy || (!pending && !valid)} onClick={() => void submit()}>
            {pending ? 'Retry same sale' : 'Post sale'}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            Close
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
