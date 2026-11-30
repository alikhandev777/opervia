import {
  isApiError,
  useGetPosShift,
  useDeleteHeldCart,
  useHoldCart,
  useListCustomers,
  useListHeldCarts,
  useListPosShifts,
  useQuotePosCart,
  useFinalizePosCheckout,
} from '@erp/api-client';
import type {
  PosCheckoutRequest,
  PosQuote,
  PosQuoteRequest,
  PosShift,
  SaleLineInput,
  SalesInvoice,
  TenderInput,
} from '@erp/contracts';
import { ExactDecimal, DECIMAL_STRING_PATTERN } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  SaleReceipt,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatAmount, newIdempotencyKey } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';
import { ProductSearch } from '../../../shared/sale-product-search.tsx';
import { SalespersonSelect } from '../../../shared/salesperson-select.tsx';

type CartLine = SaleLineInput & { label: string; key: string };
const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);
const clean = ({ label: _label, key: _key, ...line }: CartLine): SaleLineInput => line;

function CheckoutTerminal({ shift }: { shift: PosShift }) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomer] = useState('');
  const [salesperson, setSalesperson] = useState('');
  // Exchange: the sales page opens the terminal with ?exchange=<returnId> after posting a return.
  const [exchangeReturnId, setExchangeReturnId] = useState(
    () => new URLSearchParams(window.location.search).get('exchange') ?? '',
  );
  const [customerQ, setCustomerQ] = useState('');
  const [discount, setDiscount] = useState('0');
  const [notes, setNotes] = useState('');
  const [heldId, setHeldId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [quote, setQuote] = useState<PosQuote | null>(null);
  const [payment, setPayment] = useState(false);
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const [pending, setPending] = useState<PosCheckoutRequest | null>(null);
  const [receipt, setReceipt] = useState<SalesInvoice | null>(null);
  const [error, setError] = useState('');
  const scanRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLInputElement>(null);
  const customerRef = useRef<HTMLSelectElement>(null);
  const inFlight = useRef(false);
  const canDiscount = useCan('pos.discount');
  const canOverride = useCan('pos.price_override');
  const canCredit = useCan('sales.credit');
  const session = useSession();
  const qc = useQueryClient();
  const quoteCall = useQuotePosCart();
  const checkout = useFinalizePosCheckout();
  const hold = useHoldCart();
  const discard = useDeleteHeldCart();
  const customers = useListCustomers({
    status: 'ACTIVE',
    q: customerQ || undefined,
    pageSize: 100,
  });
  const held = useListHeldCarts({ registerId: shift.registerId });
  const busy =
    Boolean(pending) ||
    quoteCall.isPending ||
    checkout.isPending ||
    hold.isPending ||
    discard.isPending ||
    payment;
  const refresh = () =>
    invalidatePaths(qc, [
      '/pos/shifts',
      '/pos/held-carts',
      '/sales-invoices',
      '/inventory',
      '/journal-entries',
      '/open-items',
      '/reports',
    ]);
  const invalidateQuote = () => {
    setQuote(null);
    setError('');
    setReceipt(null);
  };
  const input = (): PosQuoteRequest => ({
    shiftId: shift.id,
    customerId: customerId || null,
    orderDiscount: discount || '0',
    lines: cart.map(clean),
  });
  function add(line: SaleLineInput, name: string) {
    invalidateQuote();
    setCart((rows) => {
      const existing = rows.find(
        (r) =>
          r.variantId === line.variantId &&
          (r.unitId ?? null) === (line.unitId ?? null) &&
          !r.unitPrice &&
          !r.discount &&
          positive(r.quantity),
      );
      return existing
        ? rows.map((r) =>
            r.key === existing.key
              ? { ...r, quantity: new ExactDecimal(r.quantity).plus(line.quantity).toFixed() }
              : r,
          )
        : [...rows, { ...line, label: name, key: newIdempotencyKey() }];
    });
  }
  function edit(key: string, change: Partial<SaleLineInput>) {
    invalidateQuote();
    setCart((rows) => rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }
  function clear() {
    setCart([]);
    setCustomer('');
    setDiscount('0');
    setNotes('');
    setHeldId(null);
    setQuote(null);
    setTenders([]);
    setLabel('');
  }
  async function getQuote(openPayment = false) {
    if (busy || !cart.length || cart.some((l) => !positive(l.quantity))) return;
    setError('');
    setQuote(null);
    try {
      const result = await quoteCall.mutateAsync({ data: input() });
      setQuote(result);
      if (openPayment) {
        setTenders([{ method: 'CASH', amount: result.totals.gross }]);
        setPayment(true);
      }
    } catch (e) {
      setError(problemMessage(e));
    }
  }
  async function holdCart() {
    if (busy || !cart.length || heldId || !label.trim()) return;
    setError('');
    try {
      await hold.mutateAsync({
        data: {
          registerId: shift.registerId,
          label: label.trim(),
          cart: {
            customerId: customerId || null,
            orderDiscount: discount || '0',
            lines: cart.map(clean),
          },
        },
      });
      clear();
      await refresh();
      toast.success('Cart held');
    } catch (e) {
      setError(problemMessage(e));
    }
  }
  async function discardHeld() {
    if (busy || !heldId || !window.confirm('Permanently discard this held draft?')) return;
    try {
      await discard.mutateAsync({ id: heldId });
      clear();
      await refresh();
    } catch (e) {
      setError(problemMessage(e));
    }
  }
  function recall(id: string) {
    if (busy || cart.length) return;
    const row = held.data?.items.find((c) => c.id === id);
    if (!row) return;
    setHeldId(row.id);
    setCart(row.cart.lines.map((l) => ({ ...l, key: newIdempotencyKey(), label: l.variantId })));
    setCustomer(row.cart.customerId ?? '');
    setDiscount(row.cart.orderDiscount ?? '0');
    setQuote(null);
    setReceipt(null);
  }
  async function finalize() {
    if (inFlight.current || !quote) return;
    inFlight.current = true;
    setError('');
    const command = pending ?? {
      ...input(),
      shiftId: shift.id,
      quoteVersion: quote.quoteVersion,
      clientCommandId: newIdempotencyKey(),
      notes: notes.trim() || null,
      overrideReason: notes.trim().length >= 3 ? notes.trim() : null,
      heldCartId: heldId,
      salespersonUserId: salesperson || null,
      exchangeReturnId: exchangeReturnId || null,
      tenders,
    };
    setPending(command);
    try {
      const result = await checkout.mutateAsync({
        data: command,
        headers: { 'Idempotency-Key': command.clientCommandId },
      });
      setReceipt(result);
      setPending(null);
      setPayment(false);
      setExchangeReturnId('');
      clear();
      await refresh();
      toast.success('Sale posted');
    } catch (e) {
      setError(problemMessage(e));
      // Only explicit business/validation rejections permit editing. Ambiguous network/server errors retain the original command.
      if (isApiError(e) && [400, 415, 422].includes(e.status)) {
        setPending(null);
        setPayment(false);
        setQuote(null);
      } else if (isApiError(e) && e.code === 'QUOTE_CHANGED') {
        setPending(null);
        setPayment(false);
        setQuote(null);
      }
    } finally {
      inFlight.current = false;
    }
  }
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        scanRef.current?.focus();
      }
      if (e.key === 'F2') {
        e.preventDefault();
        quantityRef.current?.focus();
      }
      if (e.key === 'F3') {
        e.preventDefault();
        discountRef.current?.focus();
      }
      if (e.key === 'F4') {
        e.preventDefault();
        customerRef.current?.focus();
      }
      if (e.key === 'F8') {
        e.preventDefault();
        document.getElementById('pos-hold-label')?.focus();
      }
      if (e.key === 'F9') {
        e.preventDefault();
        document.getElementById('pos-recall')?.focus();
      }
      if (e.key === 'F10' && !payment) {
        e.preventDefault();
        void getQuote(true);
      }
      if (e.key === 'F12' && payment) {
        e.preventDefault();
        document.getElementById('pos-complete')?.focus();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  });
  useEffect(() => {
    if (!pending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);
  let totalApplied: ExactDecimal | null = null;
  try {
    if (tenders.every((t) => positive(t.amount)))
      totalApplied = tenders.reduce((s, t) => s.plus(t.amount), new ExactDecimal(0));
  } catch {
    /* incomplete input */
  }
  const remainder =
    quote && totalApplied ? new ExactDecimal(quote.totals.gross).minus(totalApplied) : null;
  const cashChange = tenders.every(
    (t) => positive(t.amount) && (!t.tendered || positive(t.tendered)),
  )
    ? tenders
        .filter((t) => t.method === 'CASH')
        .reduce(
          (sum, t) => sum.plus(new ExactDecimal(t.tendered || t.amount).minus(t.amount)),
          new ExactDecimal(0),
        )
    : null;
  const paymentValid = Boolean(
    remainder &&
    remainder.gte(0) &&
    (remainder.isZero() || (canCredit && customerId)) &&
    tenders.every((t) =>
      t.method === 'CASH'
        ? !t.tendered || (positive(t.tendered) && new ExactDecimal(t.tendered).gte(t.amount))
        : Boolean(t.reference?.trim()),
    ),
  );
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(260px,1fr)_minmax(0,2fr)]">
      <div className="grid content-start gap-4">
        <ProductSearch add={add} disabled={busy} scanRef={scanRef} />
        <Card>
          <CardHeader>
            <CardTitle>Customer and held carts</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <FormField label="Find customer">
              {(c) => (
                <Input
                  {...c}
                  disabled={busy}
                  value={customerQ}
                  onChange={(e) => setCustomerQ(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="Customer (F4)">
              {(c) => (
                <NativeSelect
                  {...c}
                  ref={customerRef}
                  disabled={busy}
                  value={customerId}
                  onChange={(e) => {
                    setCustomer(e.target.value);
                    invalidateQuote();
                  }}
                >
                  <option value="">Walk-in (paid only)</option>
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
            <SalespersonSelect value={salesperson} onChange={setSalesperson} disabled={busy} />
            {exchangeReturnId && (
              <p role="status" className="rounded border p-2 text-sm">
                Exchange: this sale will be linked to the posted return. Select the same customer.{' '}
                <Button variant="ghost" disabled={busy} onClick={() => setExchangeReturnId('')}>
                  Remove link
                </Button>
              </p>
            )}
            {customers.error && (
              <ErrorState
                title="Customer lookup failed"
                description={problemMessage(customers.error)}
              />
            )}
            <Input
              id="pos-hold-label"
              aria-label="Hold cart label"
              placeholder="Cart label (F8)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              disabled={busy || !!heldId}
            />
            <Button
              disabled={busy || !cart.length || !label.trim() || !!heldId}
              onClick={() => void holdCart()}
            >
              Hold cart
            </Button>
            <NativeSelect
              id="pos-recall"
              aria-label="Recall held cart"
              disabled={busy || cart.length > 0}
              value=""
              onChange={(e) => recall(e.target.value)}
            >
              <option value="">Recall cart (F9)</option>
              {held.data?.items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
            {held.error && (
              <ErrorState title="Held carts unavailable" description={problemMessage(held.error)} />
            )}
            {heldId && (
              <p className="text-sm">
                Recalled draft is consumed only when checkout commits.{' '}
                <Button disabled={busy} variant="outline" onClick={() => void discardHeld()}>
                  Discard held draft
                </Button>
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Cart · {shift.registerCode}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {error && !payment && <ErrorState title="POS command failed" description={error} />}
          {receipt && (
            <div role="status" className="rounded border p-3">
              Posted invoice {receipt.documentNumber} · {receipt.currency}{' '}
              {formatAmount(receipt.totals.gross)}
              <SaleReceipt sale={receipt} store={session?.activeOrganization?.name ?? 'ERP'} />
            </div>
          )}
          {!cart.length && <p className="text-muted-foreground">Scan an item to start a sale.</p>}
          {cart.map((line, i) => (
            <div className="grid gap-2 rounded border p-3" key={line.key}>
              <div className="flex items-center justify-between gap-2">
                <strong>{quote?.lines[i]?.description ?? line.label}</strong>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setCart((rows) => rows.filter((r) => r.key !== line.key));
                    invalidateQuote();
                  }}
                >
                  Remove
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <FormField label="Quantity">
                  {(c) => (
                    <Input
                      {...c}
                      ref={i === 0 ? quantityRef : undefined}
                      value={line.quantity}
                      inputMode="decimal"
                      disabled={busy}
                      onChange={(e) => edit(line.key, { quantity: e.target.value })}
                    />
                  )}
                </FormField>
                {canDiscount && (
                  <FormField label="Line discount">
                    {(c) => (
                      <MoneyInput
                        {...c}
                        scale={6}
                        disabled={busy}
                        value={line.discount ?? ''}
                        onValueChange={(v) => edit(line.key, { discount: v || null })}
                      />
                    )}
                  </FormField>
                )}
                {canOverride && (
                  <FormField label="Price override">
                    {(c) => (
                      <MoneyInput
                        {...c}
                        scale={6}
                        disabled={busy}
                        value={line.unitPrice ?? ''}
                        onValueChange={(v) => edit(line.key, { unitPrice: v || null })}
                      />
                    )}
                  </FormField>
                )}
              </div>
              {quote?.lines[i] && (
                <p className="text-sm">
                  {quote.lines[i]!.unitCode} · unit {formatAmount(quote.lines[i]!.unitPrice)} · tax{' '}
                  {formatAmount(quote.lines[i]!.tax)} · gross {formatAmount(quote.lines[i]!.gross)}{' '}
                  · stock (base units) {quote.lines[i]!.available ?? 'Service'}
                </p>
              )}
            </div>
          ))}
          {canDiscount && (
            <FormField label="Order discount (F3)">
              {(c) => (
                <Input
                  {...c}
                  ref={discountRef}
                  inputMode="decimal"
                  value={discount}
                  disabled={busy}
                  onChange={(e) => {
                    setDiscount(e.target.value);
                    invalidateQuote();
                  }}
                />
              )}
            </FormField>
          )}
          <FormField label="Sale notes / required discount or price override reason">
            {(c) => (
              <Textarea
                {...c}
                value={notes}
                maxLength={500}
                disabled={busy}
                onChange={(e) => setNotes(e.target.value)}
              />
            )}
          </FormField>
          {quote && (
            <dl className="grid grid-cols-2 gap-2 border-t pt-3">
              <dt>Net</dt>
              <dd>{formatAmount(quote.totals.net)}</dd>
              <dt>Tax</dt>
              <dd>{formatAmount(quote.totals.tax)}</dd>
              <dt>Total</dt>
              <dd className="text-xl font-bold">
                {quote.currency} {formatAmount(quote.totals.gross)}
              </dd>
            </dl>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy || !cart.length}
              onClick={() => void getQuote()}
            >
              Review quote
            </Button>
            <Button disabled={busy || !cart.length} onClick={() => void getQuote(true)}>
              Payment (F10)
            </Button>
            <Button
              variant="outline"
              disabled={busy || !cart.length}
              onClick={() => {
                if (window.confirm('Discard the current unposted cart?')) {
                  clear();
                  setError('');
                }
              }}
            >
              Cancel cart
            </Button>
          </div>
        </CardContent>
      </Card>
      <Dialog
        open={payment}
        onOpenChange={(open) => {
          if (!pending && !checkout.isPending) setPayment(open);
        }}
      >
        <DialogContent
          title="Payment"
          description="Manual terminal references only. This does not charge an external payment provider."
          onEscapeKeyDown={(e) => {
            if (pending) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (pending) e.preventDefault();
          }}
        >
          {quote && (
            <p className="text-xl font-bold">
              {quote.currency} {formatAmount(quote.totals.gross)}
            </p>
          )}
          {error && <ErrorState title="Checkout failed" description={error} />}
          {pending && (
            <p role="alert">
              Do not take payment again. Retry the identical command to recover its outcome.
              Command: {pending.clientCommandId}
            </p>
          )}
          {tenders.map((t, i) => (
            <div key={i} className="grid gap-2 rounded border p-2">
              <FormField label={`Tender ${i + 1}`}>
                {(c) => (
                  <NativeSelect
                    {...c}
                    disabled={!!pending}
                    value={t.method}
                    onChange={(e) =>
                      setTenders((rows) =>
                        rows.map((r, j) =>
                          j === i
                            ? { method: e.target.value as TenderInput['method'], amount: r.amount }
                            : r,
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
              <FormField label="Applied amount">
                {(c) => (
                  <MoneyInput
                    {...c}
                    disabled={!!pending}
                    scale={6}
                    value={t.amount}
                    onValueChange={(v) =>
                      setTenders((rows) => rows.map((r, j) => (j === i ? { ...r, amount: v } : r)))
                    }
                  />
                )}
              </FormField>
              {t.method === 'CASH' ? (
                <FormField label="Cash received (optional)">
                  {(c) => (
                    <MoneyInput
                      {...c}
                      disabled={!!pending}
                      scale={6}
                      value={t.tendered ?? ''}
                      onValueChange={(v) =>
                        setTenders((rows) =>
                          rows.map((r, j) => (j === i ? { ...r, tendered: v || null } : r)),
                        )
                      }
                    />
                  )}
                </FormField>
              ) : (
                <FormField label="Confirmed transaction reference">
                  {(c) => (
                    <Input
                      {...c}
                      disabled={!!pending}
                      maxLength={80}
                      value={t.reference ?? ''}
                      onChange={(e) =>
                        setTenders((rows) =>
                          rows.map((r, j) => (j === i ? { ...r, reference: e.target.value } : r)),
                        )
                      }
                    />
                  )}
                </FormField>
              )}
              <Button
                variant="outline"
                disabled={!!pending}
                onClick={() => setTenders((rows) => rows.filter((_, j) => j !== i))}
              >
                Remove tender
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            disabled={!!pending || tenders.length >= 10}
            onClick={() =>
              setTenders((rows) => [
                ...rows,
                { method: 'CASH', amount: remainder?.gt(0) ? remainder.toFixed() : '0' },
              ])
            }
          >
            Add tender
          </Button>
          <p>
            Applied: {totalApplied?.toFixed() ?? '—'} · Credit remainder:{' '}
            {remainder?.toFixed() ?? '—'} · Change: {cashChange?.toFixed() ?? '—'}
          </p>
          <Button
            id="pos-complete"
            disabled={checkout.isPending || (!pending && !paymentValid)}
            onClick={() => void finalize()}
          >
            {pending ? 'Retry same checkout' : 'Complete sale (F12)'}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function PosTerminalPage() {
  const session = useSession();
  const allowed = useCan('pos.sell');
  const [id, setId] = useState('');
  const shifts = useListPosShifts(
    { status: 'OPEN', pageSize: 100 },
    { query: { enabled: allowed } },
  );
  const detail = useGetPosShift(id, { query: { enabled: allowed && !!id } });
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="POS selling permission is required." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="POS terminal"
        description="Online sales, authoritative quotes and manual split tenders."
      />
      {!id && (
        <FormField label="Select your open register shift">
          {(c) => (
            <NativeSelect {...c} value={id} onChange={(e) => setId(e.target.value)}>
              <option value="">Choose shift</option>
              {shifts.data?.items.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.registerCode} · {s.cashierName}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      {shifts.error && (
        <ErrorState title="Could not load shifts" description={problemMessage(shifts.error)} />
      )}
      {detail.error && (
        <ErrorState title="Could not load shift" description={problemMessage(detail.error)} />
      )}
      {detail.data &&
        (detail.data.cashierUserId !== session?.user.id || detail.data.status !== 'OPEN' ? (
          <ErrorState title="Shift unavailable" description="Use your own open shift." />
        ) : (
          <CheckoutTerminal key={id} shift={detail.data} />
        ))}
      {!id && <p>Open a register shift from Register shifts first.</p>}
    </PageContainer>
  );
}
