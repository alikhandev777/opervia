import {
  isApiError,
  useListWarehouses,
  quotePosCart,
  useDeleteHeldCart,
  useHoldCart,
  useListCustomers,
  useListHeldCarts,
  useQuotePosCart,
  useFinalizePosCheckout,
} from '@erp/api-client';
import type {
  PosCheckoutRequest,
  PosQuote,
  PosQuoteRequest,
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
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  NativeSelect,
  PageContainer,
  SaleReceipt,
  Dialog,
  DialogContent,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { formatAmount, newIdempotencyKey } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';
import { PosProductLookup, type LookupMode } from '../components/product-lookup.tsx';
import { SalespersonSelect } from '../../../shared/salesperson-select.tsx';

type CartLine = SaleLineInput & { label: string; key: string };
type PaymentMode = TenderInput['method'] | 'CREDIT' | 'SPLIT';
const paymentModes: { value: PaymentMode; label: string }[] = [
  { value: 'CASH', label: 'Cash' },
  { value: 'CARD', label: 'Card' },
  { value: 'CREDIT', label: 'Credit' },
  { value: 'BANK', label: 'Bank' },
  { value: 'WALLET', label: 'Wallet' },
  { value: 'SPLIT', label: 'Split' },
];
const positive = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gt(0);
const nonnegative = (v: string) => DECIMAL_STRING_PATTERN.test(v) && new ExactDecimal(v).gte(0);
const clean = ({ label: _label, key: _key, ...line }: CartLine): SaleLineInput => line;

function CheckoutTerminal({
  warehouseId,
  onLock,
}: {
  warehouseId: string;
  onLock: (locked: boolean) => void;
}) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lookupMode, setLookupMode] = useState<LookupMode | null>(null);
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
  const [previewStatus, setPreviewStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [previewError, setPreviewError] = useState('');
  const previewAbort = useRef<AbortController | null>(null);
  const [payment, setPayment] = useState(false);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('CASH');
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const [pending, setPending] = useState<PosCheckoutRequest | null>(null);
  const [receipt, setReceipt] = useState<SalesInvoice | null>(null);
  const [cartPage, setCartPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(3);
  const tableSpace = useRef<HTMLDivElement>(null);
  const [tenderPage, setTenderPage] = useState(0);
  useEffect(() => {
    const el = tableSpace.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setRowsPerPage(Math.max(1, Math.floor((entry.contentRect.height - 65) / 46)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const lastPage = Math.max(0, Math.ceil(cart.length / rowsPerPage) - 1);
  const visiblePage = Math.min(cartPage, lastPage);
  const activeTender = Math.min(tenderPage, Math.max(0, tenders.length - 1));
  const [error, setError] = useState('');
  const scanRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLInputElement>(null);
  const customerRef = useRef<HTMLSelectElement>(null);
  const cashReceivedRef = useRef<HTMLInputElement>(null);
  const referenceRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const scanPending = useRef(false);
  const [scanning, setScanning] = useState(false);
  const reviewInFlight = useRef(false);
  const canDiscount = useCan('pos.discount');
  const canOverride = useCan('pos.price_override');
  const canCredit = useCan('sales.credit');
  const canViewSales = useCan('sales.read');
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
  const held = useListHeldCarts({ warehouseId }, { query: { enabled: Boolean(warehouseId) } });
  useEffect(() => {
    onLock(cart.length > 0 || Boolean(pending) || payment || scanning || Boolean(lookupMode));
  }, [cart.length, pending, payment, scanning, lookupMode, onLock]);
  const busy =
    scanning ||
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
    previewAbort.current?.abort();
    setPreviewError('');
    setPreviewStatus('idle');
    setQuote(null);
    setError('');
    setReceipt(null);
  };
  const input = (): PosQuoteRequest => ({
    warehouseId,
    customerId: customerId || null,
    orderDiscount: discount || '0',
    lines: cart.map(clean),
  });
  // Automatic previews never authorize checkout. Abort superseded requests and keep checkout's fresh quote separate.
  const validCart =
    cart.length > 0 &&
    cart.length <= 300 &&
    cart.every(
      (l) =>
        positive(l.quantity) &&
        (l.unitPrice == null || nonnegative(l.unitPrice)) &&
        (l.discount == null || nonnegative(l.discount)),
    ) &&
    nonnegative(discount || '0');
  const previewPayload =
    warehouseId && validCart && !payment && !pending && !quoteCall.isPending
      ? JSON.stringify(input())
      : '';
  useEffect(() => {
    if (!previewPayload) return;
    const controller = new AbortController();
    previewAbort.current = controller;
    const timeout = window.setTimeout(() => {
      setPreviewStatus('loading');
      setPreviewError('');
      void quotePosCart(JSON.parse(previewPayload) as PosQuoteRequest, {
        signal: controller.signal,
      })
        .then((result) => {
          if (!controller.signal.aborted) {
            setQuote(result);
            setPreviewStatus('idle');
          }
        })
        .catch((e: unknown) => {
          if (!controller.signal.aborted) {
            setPreviewStatus('error');
            setPreviewError(problemMessage(e));
          }
        });
    }, 220);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [previewPayload]);
  useEffect(() => {
    scanRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!payment) return;
    if (paymentMode === 'CREDIT' || tenders.length === 0)
      document.getElementById('pos-complete')?.focus();
    else if (paymentMode === 'CASH' || paymentMode === 'SPLIT') cashReceivedRef.current?.focus();
    else referenceRef.current?.focus();
    // Focus once when starting review; do not steal focus while editing tenders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payment]);
  function add(line: SaleLineInput, name: string) {
    invalidateQuote();
    const existing = cart.findIndex(
      (r) =>
        r.variantId === line.variantId &&
        (r.unitId ?? null) === (line.unitId ?? null) &&
        !r.unitPrice &&
        !r.discount &&
        positive(r.quantity),
    );
    setCartPage(Math.floor((existing < 0 ? cart.length : existing) / rowsPerPage));
    setCart((rows) => {
      const match = rows.find(
        (r) =>
          r.variantId === line.variantId &&
          (r.unitId ?? null) === (line.unitId ?? null) &&
          !r.unitPrice &&
          !r.discount &&
          positive(r.quantity),
      );
      return match
        ? rows.map((r) =>
            r.key === match.key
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
    previewAbort.current?.abort();
    setPreviewError('');
    setPreviewStatus('idle');
    setCart([]);
    setCartPage(0);
    setTenderPage(0);
    setCustomer('');
    setDiscount('0');
    setNotes('');
    setHeldId(null);
    setQuote(null);
    setTenders([]);
    setPaymentMode('CASH');
    setLabel('');
  }
  async function getQuote(openPayment = false) {
    if (busy || scanPending.current || reviewInFlight.current || !warehouseId || !validCart) return;
    if (openPayment && paymentMode === 'CREDIT' && (!canCredit || !customerId)) {
      setError('Select a customer with credit permission before starting a credit sale.');
      customerRef.current?.focus();
      return;
    }
    reviewInFlight.current = true;
    previewAbort.current?.abort();
    setPreviewError('');
    setPreviewStatus('idle');
    setError('');
    setQuote(null);
    try {
      const result = await quoteCall.mutateAsync({ data: input() });
      setQuote(result);
      if (openPayment) {
        setTenderPage(0);
        setTenders(
          paymentMode !== 'CREDIT' && new ExactDecimal(result.totals.gross).gt(0)
            ? [
                {
                  method: paymentMode === 'SPLIT' ? 'CASH' : paymentMode,
                  amount: result.totals.gross,
                },
              ]
            : [],
        );
        setPayment(true);
      }
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      reviewInFlight.current = false;
    }
  }
  async function holdCart() {
    if (busy || !warehouseId || !validCart || heldId) return;
    setError('');
    try {
      await hold.mutateAsync({
        data: {
          warehouseId,
          label: label.trim() || `Cart ${new Date().toLocaleString()}`,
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
    invalidateQuote();
  }
  async function finalize() {
    if (inFlight.current || !quote || !warehouseId || (!pending && !paymentValid)) return;
    inFlight.current = true;
    setError('');
    const command = pending ?? {
      ...input(),
      warehouseId,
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
      requestAnimationFrame(() => scanRef.current?.focus());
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
      if (e.defaultPrevented || receipt) return;
      if (e.key === 'F1' || e.key === 'F6') {
        e.preventDefault();
        if (!busy && !scanPending.current && warehouseId)
          setLookupMode(e.key === 'F6' ? 'stock' : 'products');
        return;
      }
      // A lookup dialog owns its arrow/Enter/Escape navigation; never pay behind it.
      if (lookupMode || document.querySelector('[role="dialog"]')) return;
      if (e.repeat) return;
      if (e.key === 'F2') {
        e.preventDefault();
        if (!busy) {
          quantityRef.current?.focus();
          quantityRef.current?.select();
        }
      }
      if (e.key === 'F3') {
        e.preventDefault();
        if (!busy) {
          discountRef.current?.focus();
          discountRef.current?.select();
        }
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
      if (e.key === 'Escape' && payment && !pending && !checkout.isPending) {
        setPayment(false);
        setTenders([]);
        requestAnimationFrame(() => scanRef.current?.focus());
      } else if (e.key === 'Escape' && !busy) {
        scanRef.current?.focus();
        scanRef.current?.select();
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
    (remainder.isZero() ||
      ((paymentMode === 'CREDIT' || paymentMode === 'SPLIT') && canCredit && customerId)) &&
    tenders.every((t) =>
      t.method === 'CASH'
        ? !t.tendered || (positive(t.tendered) && new ExactDecimal(t.tendered).gte(t.amount))
        : Boolean(t.reference?.trim()),
    ),
  );
  const currency = quote?.currency ?? session?.activeOrganization?.baseCurrency ?? '';
  const zero = new ExactDecimal(0).toFixed(session?.activeOrganization?.currencyMinorUnits ?? 2);
  const shown = (v: string | undefined) => formatAmount(v ?? (cart.length ? undefined : zero));
  return (
    <div className="pos-workspace grid min-h-0 min-w-0 flex-1 gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(265px,310px)]">
      <div className="flex min-h-0 min-w-0 flex-col gap-2">
        <Card>
          <CardContent className="grid gap-2 p-2 sm:grid-cols-3">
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
          </CardContent>
        </Card>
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

        <PosProductLookup
          add={add}
          warehouseId={warehouseId}
          mode={lookupMode}
          setMode={setLookupMode}
          disabled={
            Boolean(pending) ||
            quoteCall.isPending ||
            checkout.isPending ||
            hold.isPending ||
            discard.isPending ||
            payment ||
            !warehouseId ||
            Boolean(receipt)
          }
          scanRef={scanRef}
          onScanPending={(value) => {
            scanPending.current = value;
            setScanning(value);
          }}
        />
        {error && !payment && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {previewError && !payment && (
          <p role="alert" className="text-xs text-destructive">
            {previewError}
          </p>
        )}
        <Card className="flex min-h-0 min-w-0 flex-1 flex-col">
          <CardHeader className="flex-row items-center justify-between px-2 py-1.5">
            <CardTitle>Sale items</CardTitle>
            <span className="text-xs text-muted-foreground">
              {cart.length} {cart.length === 1 ? 'line' : 'lines'} ·{' '}
              {previewStatus === 'loading' && !quote
                ? 'Updating prices…'
                : quote
                  ? 'Server-priced'
                  : 'Scan or add a product'}
            </span>
          </CardHeader>
          <div ref={tableSpace} className="min-h-0 flex-1">
            <table className="w-full table-fixed text-xs" aria-label="Sale items">
              <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-[5%] p-1 text-left">
                    #
                  </th>
                  <th scope="col" className="w-[20%] p-1 text-left">
                    Product / SKU
                  </th>
                  <th scope="col" className="w-[8%] p-1 text-left">
                    Unit
                  </th>
                  <th scope="col" className="w-[14%] p-1 text-right">
                    Sale price
                  </th>
                  <th scope="col" className="w-[11%] p-1 text-right">
                    Qty
                  </th>
                  <th scope="col" className="w-[12%] p-1 text-right">
                    Discount
                  </th>
                  <th scope="col" className="w-[9%] p-1 text-right">
                    Tax
                  </th>
                  <th scope="col" className="w-[11%] p-1 text-right">
                    Total
                  </th>
                  <th scope="col" className="w-[8%] p-1">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {!cart.length && (
                  <tr>
                    <td colSpan={9} className="p-10 text-center text-muted-foreground">
                      Scan a barcode or search for a product to start a sale.
                    </td>
                  </tr>
                )}
                {cart
                  .slice(visiblePage * rowsPerPage, (visiblePage + 1) * rowsPerPage)
                  .map((line, pageIndex) => {
                    const i = visiblePage * rowsPerPage + pageIndex;
                    const priced = quote?.lines[i];
                    return (
                      <tr
                        key={line.key}
                        className="h-[46px] border-b align-middle hover:bg-muted/30"
                      >
                        <td className="p-1 text-muted-foreground tabular-nums">{i + 1}</td>
                        <td className="p-1">
                          <p
                            className="truncate font-medium"
                            title={priced?.description ?? line.label}
                          >
                            {priced?.description ?? line.label}
                          </p>
                          {priced && (
                            <p className="truncate text-xs text-muted-foreground">
                              {priced.sku} ·{' '}
                              {priced.available === null ? 'Service' : `Stock ${priced.available}`}
                            </p>
                          )}
                        </td>
                        <td className="p-1 text-muted-foreground">{priced?.unitCode ?? '—'}</td>
                        <td className="p-1 text-right tabular-nums">
                          {canOverride ? (
                            <MoneyInput
                              aria-label={`Sale price ${i + 1}`}
                              scale={6}
                              disabled={busy}
                              value={line.unitPrice ?? ''}
                              placeholder={priced?.unitPrice ?? 'Auto'}
                              onValueChange={(v) => edit(line.key, { unitPrice: v || null })}
                            />
                          ) : (
                            formatAmount(priced?.unitPrice)
                          )}
                        </td>
                        <td className="p-1">
                          <Input
                            aria-label={`Quantity ${i + 1}`}
                            ref={pageIndex === 0 ? quantityRef : undefined}
                            value={line.quantity}
                            inputMode="decimal"
                            className="text-right tabular-nums"
                            disabled={busy}
                            onChange={(e) => edit(line.key, { quantity: e.target.value })}
                          />
                        </td>
                        <td className="p-1 text-right tabular-nums">
                          {canDiscount ? (
                            <MoneyInput
                              aria-label={`Line discount ${i + 1}`}
                              scale={6}
                              disabled={busy}
                              value={line.discount ?? ''}
                              placeholder="0"
                              onValueChange={(v) => edit(line.key, { discount: v || null })}
                            />
                          ) : (
                            formatAmount(priced?.discount)
                          )}
                        </td>
                        <td className="p-1 text-right tabular-nums">{formatAmount(priced?.tax)}</td>
                        <td className="p-1 text-right font-semibold tabular-nums">
                          {formatAmount(priced?.gross)}
                        </td>
                        <td className="p-1 text-right">
                          <Button
                            className="px-1 text-xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              setCart((rows) => rows.filter((r) => r.key !== line.key));
                              invalidateQuote();
                            }}
                          >
                            Remove
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
              <tfoot className="border-t bg-muted/30 font-medium">
                <tr>
                  <td colSpan={4} className="p-1">
                    Cart total
                  </td>
                  <td className="p-1 text-right tabular-nums">
                    {cart.every((l) => positive(l.quantity))
                      ? cart.reduce((sum, l) => sum.plus(l.quantity), new ExactDecimal(0)).toFixed()
                      : '—'}
                  </td>
                  <td className="p-1 text-right tabular-nums">{shown(quote?.totals.discount)}</td>
                  <td className="p-1 text-right tabular-nums">{shown(quote?.totals.tax)}</td>
                  <td className="p-1 text-right tabular-nums">{shown(quote?.totals.gross)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
        <div className="flex shrink-0 items-center justify-between gap-2 text-xs">
          <span>
            {cart.length} items · Page {visiblePage + 1} of {lastPage + 1}
          </span>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={visiblePage === 0}
              onClick={() => setCartPage(visiblePage - 1)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={visiblePage >= lastPage}
              onClick={() => setCartPage(visiblePage + 1)}
            >
              Next
            </Button>
          </div>
        </div>
        <Card className="shrink-0">
          <CardContent className="grid gap-1.5 p-2">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] gap-1.5">
              <Input
                id="pos-hold-label"
                aria-label="Hold cart label"
                placeholder="Hold label (F8)"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={busy || !!heldId}
              />
              <Button
                disabled={busy || !warehouseId || !validCart || !!heldId}
                onClick={() => void holdCart()}
              >
                Hold
              </Button>
              <NativeSelect
                id="pos-recall"
                aria-label="Recall held cart"
                disabled={busy || !warehouseId || cart.length > 0}
                value=""
                onChange={(e) => recall(e.target.value)}
              >
                <option value="">Recall (F9)</option>
                {held.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </NativeSelect>
              <Button
                variant="outline"
                disabled={busy || !cart.length}
                onClick={() => {
                  if (window.confirm('Discard the current unposted cart?')) {
                    clear();
                    setError('');
                    scanRef.current?.focus();
                  }
                }}
              >
                Cancel
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Sale notes / discount or override reason"
                placeholder="Sale notes / override reason"
                value={notes}
                maxLength={500}
                disabled={busy}
                onChange={(e) => setNotes(e.target.value)}
              />
              {canViewSales && (
                <Link to="/sales" className="shrink-0 text-xs text-primary underline">
                  Returns / history
                </Link>
              )}
              {heldId && (
                <Button
                  size="sm"
                  disabled={busy}
                  variant="outline"
                  onClick={() => void discardHeld()}
                >
                  Discard held
                </Button>
              )}
            </div>
            {held.error && (
              <p role="alert" className="text-xs text-destructive">
                {problemMessage(held.error)}
              </p>
            )}
          </CardContent>
        </Card>
        <Dialog
          open={!!receipt}
          onOpenChange={(open) => {
            if (!open) {
              setReceipt(null);
              requestAnimationFrame(() => scanRef.current?.focus());
            }
          }}
        >
          <DialogContent title="Sale posted" description={receipt?.documentNumber}>
            {receipt && (
              <SaleReceipt sale={receipt} store={session?.activeOrganization?.name ?? 'ERP'} />
            )}
          </DialogContent>
        </Dialog>
      </div>
      <Card className="min-h-0 min-w-0" role="region" aria-label="Sale totals and payment">
        <CardHeader className="px-3 py-1.5">
          <CardTitle>Sale summary</CardTitle>
          <p className="text-xs text-muted-foreground"> {currency}</p>
        </CardHeader>
        <CardContent className="grid gap-1.5 p-2">
          <dl className="pos-summary-lines grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
            <dt className="text-muted-foreground">Gross amount</dt>
            <dd className="text-right">{shown(quote?.totals.lineAmount)}</dd>
            <dt className="text-muted-foreground">Discount</dt>
            <dd className="text-right">{shown(quote?.totals.discount)}</dd>
            <dt className="text-muted-foreground">Net before tax</dt>
            <dd className="text-right">{shown(quote?.totals.net)}</dd>
            <dt className="text-muted-foreground">Tax</dt>
            <dd className="text-right">{shown(quote?.totals.tax)}</dd>
          </dl>
          {canDiscount && (
            <FormField label="Receipt discount (F3)">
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
          <div className="rounded-lg bg-muted px-2 py-1 text-right" aria-live="polite">
            <p className="text-sm font-medium">Net total</p>
            <p className="break-words text-3xl font-bold tracking-tight tabular-nums">
              <span className="mr-1 text-sm font-medium">{currency}</span>
              {shown(quote?.totals.gross)}
            </p>
          </div>
          <div className="pos-payment grid gap-1.5 border-t pt-1.5">
            <h2 className="text-sm font-semibold">
              Payment
              {payment ? ` · ${paymentModes.find((m) => m.value === paymentMode)?.label}` : ''}
            </h2>
            {!payment ? (
              <>
                <fieldset
                  disabled={busy}
                  className="grid grid-cols-3 gap-1"
                  aria-label="Payment method"
                >
                  {paymentModes.map(({ value, label: modeLabel }) => (
                    <label
                      key={value}
                      className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded border px-1 py-1 text-xs focus-within:ring-2 focus-within:ring-ring ${paymentMode === value ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border'} ${busy || (value === 'CREDIT' && !canCredit) ? 'cursor-not-allowed opacity-50' : ''}`}
                    >
                      <input
                        type="radio"
                        name="pos-payment-method"
                        value={value}
                        checked={paymentMode === value}
                        disabled={value === 'CREDIT' && !canCredit}
                        onChange={() => {
                          setPaymentMode(value);
                          setError('');
                        }}
                        className="h-3 w-3 shrink-0 accent-primary"
                      />
                      {modeLabel}
                    </label>
                  ))}
                </fieldset>
                {paymentMode === 'CREDIT' && !customerId && (
                  <p className="text-xs text-muted-foreground">
                    Select a customer (F4) for credit.
                  </p>
                )}
                <Button
                  disabled={busy || !warehouseId || !validCart}
                  onClick={() => void getQuote(true)}
                >
                  Payment (F10)
                </Button>
              </>
            ) : (
              <>
                {paymentMode === 'CREDIT' ? (
                  <p className="text-xs text-muted-foreground">
                    No payment collected. The full amount becomes customer credit.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">Record confirmed payments only.</p>
                )}
                {error && (
                  <p role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                )}
                {pending && (
                  <p role="alert">
                    Do not take payment again. Retry the identical command to recover its outcome.
                    Command: {pending.clientCommandId}
                  </p>
                )}
                {tenders.map((t, i) =>
                  i === activeTender ? (
                    <div key={i} className="pos-tender grid grid-cols-2 gap-1 rounded border p-1.5">
                      <FormField label={`Tender ${i + 1}`}>
                        {(c) => (
                          <NativeSelect
                            {...c}
                            disabled={!!pending || paymentMode !== 'SPLIT'}
                            value={t.method}
                            onChange={(e) =>
                              setTenders((rows) =>
                                rows.map((r, j) =>
                                  j === i
                                    ? {
                                        method: e.target.value as TenderInput['method'],
                                        amount: r.amount,
                                      }
                                    : r,
                                ),
                              )
                            }
                          >
                            {(['CASH', 'CARD', 'BANK', 'WALLET'] as const).map((m) => (
                              <option key={m} value={m}>
                                {m === 'CASH'
                                  ? 'Cash'
                                  : m === 'CARD'
                                    ? 'Card'
                                    : m === 'BANK'
                                      ? 'Bank transfer'
                                      : 'Mobile wallet'}
                              </option>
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
                              setTenders((rows) =>
                                rows.map((r, j) => (j === i ? { ...r, amount: v } : r)),
                              )
                            }
                          />
                        )}
                      </FormField>
                      {t.method === 'CASH' ? (
                        <FormField className="col-span-2" label="Cash received (optional)">
                          {(c) => (
                            <MoneyInput
                              {...c}
                              ref={cashReceivedRef}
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
                        <FormField className="col-span-2" label="Confirmed transaction reference">
                          {(c) => (
                            <Input
                              {...c}
                              ref={referenceRef}
                              disabled={!!pending}
                              maxLength={80}
                              value={t.reference ?? ''}
                              onChange={(e) =>
                                setTenders((rows) =>
                                  rows.map((r, j) =>
                                    j === i ? { ...r, reference: e.target.value } : r,
                                  ),
                                )
                              }
                            />
                          )}
                        </FormField>
                      )}
                      {paymentMode === 'SPLIT' && (
                        <Button
                          className="col-span-2"
                          size="sm"
                          variant="outline"
                          disabled={!!pending}
                          onClick={() => setTenders((rows) => rows.filter((_, j) => j !== i))}
                        >
                          Remove tender
                        </Button>
                      )}
                    </div>
                  ) : null,
                )}
                {tenders.length > 1 && (
                  <div className="flex items-center justify-between text-xs">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={activeTender === 0}
                      onClick={() => setTenderPage(activeTender - 1)}
                    >
                      Prev
                    </Button>
                    <span>
                      Tender {activeTender + 1}/{tenders.length}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={activeTender === tenders.length - 1}
                      onClick={() => setTenderPage(activeTender + 1)}
                    >
                      Next
                    </Button>
                  </div>
                )}
                {paymentMode === 'SPLIT' && (
                  <div className="flex gap-1">
                    <Button
                      className="flex-1"
                      size="sm"
                      variant="outline"
                      disabled={!!pending || tenders.length >= 10}
                      onClick={() => {
                        setTenderPage(tenders.length);
                        setTenders((rows) => [
                          ...rows,
                          { method: 'CASH', amount: remainder?.gt(0) ? remainder.toFixed() : '0' },
                        ]);
                      }}
                    >
                      Add split payment
                    </Button>
                    {canCredit && customerId && (
                      <Button
                        className="flex-1"
                        size="sm"
                        variant="outline"
                        disabled={!!pending}
                        onClick={() => {
                          setTenders([]);
                          setPaymentMode('CREDIT');
                        }}
                      >
                        Full credit
                      </Button>
                    )}
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-0.5 border-t pt-1 text-xs tabular-nums">
                  <dt>Applied</dt>
                  <dd className="text-right">{formatAmount(totalApplied?.toFixed())}</dd>
                  <dt>Credit remainder</dt>
                  <dd className="text-right">{formatAmount(remainder?.toFixed())}</dd>
                  <dt className="font-semibold">Change</dt>
                  <dd className="text-right text-lg font-bold">
                    {formatAmount(cashChange?.gte(0) ? cashChange.toFixed() : undefined)}
                  </dd>
                </dl>
                <div className="flex gap-1">
                  <Button
                    className="flex-1"
                    id="pos-complete"
                    disabled={checkout.isPending || (!pending && !paymentValid)}
                    onClick={() => void finalize()}
                  >
                    {pending ? 'Retry same checkout' : 'Complete sale (F12)'}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!!pending || checkout.isPending}
                    onClick={() => {
                      setPayment(false);
                      setTenders([]);
                    }}
                  >
                    Back
                  </Button>
                </div>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function PosTerminalPage() {
  const allowed = useCan('pos.sell');
  const session = useSession();
  const warehouses = useListWarehouses(
    { status: 'ACTIVE', pageSize: 200, branchId: session?.activeBranch?.id },
    { query: { enabled: allowed } },
  );
  const [selected, setSelected] = useState('');
  const [locationLocked, setLocationLocked] = useState(false);
  const options =
    warehouses.data?.items.filter(
      (w) => !session?.activeBranch || w.branchId === session.activeBranch.id,
    ) ?? [];
  const warehouseId = options.some((w) => w.id === selected)
    ? selected
    : options.length === 1 && warehouses.data?.total === 1
      ? options[0]!.id
      : '';
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="POS selling permission is required." />
      </PageContainer>
    );
  return (
    <div className="pos-terminal flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2">
      <header className="flex shrink-0 items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Point of sale</h1>
        {(options.length > 1 || (options.length > 0 && !warehouseId)) && (
          <NativeSelect
            aria-label="Selling warehouse"
            disabled={locationLocked}
            className="h-8 max-w-56"
            value={warehouseId}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Choose warehouse</option>
            {options.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </NativeSelect>
        )}
        {options.length === 1 && (
          <span className="text-xs text-muted-foreground">{options[0]!.name}</span>
        )}
      </header>
      {warehouses.error ? (
        <ErrorState
          title="Warehouse lookup failed"
          description={problemMessage(warehouses.error)}
        />
      ) : !warehouseId ? (
        <p role="status" className="text-sm text-muted-foreground">
          {warehouses.isPending
            ? 'Loading selling locations…'
            : options.length
              ? 'Choose the selling warehouse.'
              : 'No active warehouse is available in your scope.'}
        </p>
      ) : null}
      <CheckoutTerminal key={warehouseId} warehouseId={warehouseId} onLock={setLocationLocked} />
    </div>
  );
}
