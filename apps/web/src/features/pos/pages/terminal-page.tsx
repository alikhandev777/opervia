import {
  getSalesInvoice,
  getGetSalesInvoiceQueryKey,
  listSalesInvoices,
  useGetSalesInvoice,
  useGetSalesReturn,
  useVoidSalesInvoice,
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
  VoidSalesInvoiceRequest,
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatAmount, formatQuantity, newIdempotencyKey } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';
import { PosProductLookup, type LookupMode } from '../components/product-lookup.tsx';
import { PostedCorrectionDialog } from '../components/posted-correction-dialog.tsx';
import { SalespersonSelect } from '../../../shared/salesperson-select.tsx';
import { readDraft, writeDraft, type CartLine, type DraftPaymentMode } from '../draft-storage.ts';

type PaymentMode = DraftPaymentMode;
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
const clean = ({
  label: _label,
  key: _key,
  catalogPrice: _price,
  ...line
}: CartLine): SaleLineInput => line;

function quoteProblem(error: unknown): string {
  const message =
    isApiError(error) && error.code === 'WALK_IN_MISSING'
      ? 'Walk-in customer is not configured. Ask an administrator to repair the paid-only walk-in profile, or select an active customer (F4).'
      : problemMessage(error);
  const traceId = isApiError(error) ? error.problem?.traceId : undefined;
  return traceId ? `${message} (Reference: ${traceId})` : message;
}

type PricingSnapshot = {
  customerId: string;
  lines: Map<string, { input: CartLine; priced: PosQuote['lines'][number] }>;
};

function pricingSnapshot(result: PosQuote, cart: CartLine[], customerId: string): PricingSnapshot {
  const lines: PricingSnapshot['lines'] = new Map();
  cart.forEach((line, i) => {
    const priced = result.lines[i];
    if (priced) lines.set(line.key, { input: line, priced });
  });
  return { customerId, lines };
}

const absolute = (v: string) => new ExactDecimal(v).abs().toFixed();
function receiptCart(invoice: SalesInvoice): CartLine[] {
  return invoice.lines.map((line) => ({ key: line.id, label: line.description,
    variantId: line.variantId, unitId: line.unitId, quantity: absolute(line.quantity),
    unitPrice: line.unitPrice, catalogPrice: line.unitPrice, discount: line.catalogDiscountName ? null : absolute(line.discount) }));
}
function receiptQuote(invoice: SalesInvoice): PosQuote {
  return { currency: invoice.currency, businessDate: invoice.businessDate, quoteVersion: '',
    lines: invoice.lines.map((line) => ({ variantId: line.variantId, sku: line.sku, description: line.description,
      unitId: line.unitId, unitCode: line.unitCode, quantity: absolute(line.quantity),
      listPrice: line.unitPrice, unitPrice: line.unitPrice, discount: absolute(line.discount),
      ...(line.catalogDiscountName ? { catalogDiscountName: line.catalogDiscountName } : {}),
      orderDiscountShare: absolute(line.orderDiscountShare), net: absolute(line.net), tax: absolute(line.tax),
      gross: absolute(line.gross), available: null })),
    totals: { lineAmount: absolute(invoice.totals.lineAmount), discount: absolute(invoice.totals.discount),
      net: absolute(invoice.totals.net), tax: absolute(invoice.totals.tax), gross: absolute(invoice.totals.gross) } };
}
type PostedCorrection = { command: VoidSalesInvoiceRequest; replacement: boolean };

function CheckoutTerminal({
  warehouseId,
  onLock,
  draftKey,
  historyInvoice,
}: {
  draftKey: string;
  historyInvoice?: SalesInvoice | undefined;
  warehouseId: string;
  onLock: (locked: boolean) => void;
}) {
  const [initial] = useState(() => readDraft(draftKey, warehouseId));
  const [returnMode, setReturnMode] = useState(() => initial?.pending?.returnMode ?? initial?.returnMode ?? false);
  const [returnInvoiceId, setReturnInvoiceId] = useState(initial?.pending?.returnInvoiceId ?? initial?.returnInvoiceId ?? '');
  const [returnInvoiceNumber, setReturnInvoiceNumber] = useState(initial?.returnInvoiceNumber ?? '');
  const [loadingReturnInvoice, setLoadingReturnInvoice] = useState(false);
  const returnLookupInFlight = useRef(false);
  const restoredInvoiceId = useRef('');
  const returnInvoiceNumberRef = useRef<HTMLInputElement>(null);
  // Do not discard an uncertain command from the previous inline-return implementation.
  const [legacyPending] = useState(() => {
    try { return Boolean(draftKey && sessionStorage.getItem(`${draftKey}:return-pending`)); } catch { return false; }
  });
  const [cart, setCart] = useState<CartLine[]>(initial?.cart ?? []);
  const [lookupMode, setLookupMode] = useState<LookupMode | null>(null);
  const [customerId, setCustomer] = useState(initial?.customerId ?? '');
  const [salesperson, setSalesperson] = useState(initial?.salesperson ?? '');
  // Exchange: the sales page opens the terminal with ?exchange=<returnId> after posting a return.
  const [exchangeReturnId, setExchangeReturnId] = useState(
    () =>
      initial?.exchangeReturnId ??
      new URLSearchParams(window.location.search).get('exchange') ??
      '',
  );
  const [customerQ, setCustomerQ] = useState('');
  const [discount, setDiscount] = useState(initial?.discount ?? '0');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [heldId, setHeldId] = useState<string | null>(initial?.heldId ?? null);
  const [heldRevision, setHeldRevision] = useState<string | null>(initial?.heldRevision ?? null);
  const [label, setLabel] = useState(initial?.label ?? '');
  const [quote, setQuote] = useState<PosQuote | null>(null);
  // Display-only snapshot. A changed cart always invalidates the authoritative quote.
  const [lastPricing, setLastPricing] = useState<PricingSnapshot | null>(null);
  const [previewStatus, setPreviewStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [previewError, setPreviewError] = useState('');
  const previewAbort = useRef<AbortController | null>(null);
  const [payment, setPayment] = useState(Boolean(initial?.pending));
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(initial?.paymentMode ?? 'CASH');
  const [tenders, setTenders] = useState<TenderInput[]>(initial?.pending?.tenders ?? []);
  const [pending, setPending] = useState<PosCheckoutRequest | null>(initial?.pending ?? null);
  const [receipt, setReceipt] = useState<SalesInvoice | null>(null);
  const [correction, setCorrection] = useState<PostedCorrection | null>(null);
  const [correctionDialog, setCorrectionDialog] = useState<{ invoiceId: string; replacement: boolean } | null>(null);
  const updateButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const correctionInFlight = useRef(false);
  const handledHistoryId = useRef('');
  const [lastInvoiceId, setLastInvoiceId] = useState(() => {
    try {
      return draftKey ? (sessionStorage.getItem(`${draftKey}:last-invoice`) ?? '') : '';
    } catch {
      return '';
    }
  });
  const [printEnabled, setPrintEnabled] = useState(() => {
    try {
      return !draftKey || sessionStorage.getItem(`${draftKey}:print`) !== 'off';
    } catch {
      return true;
    }
  });
  const [printing, setPrinting] = useState<SalesInvoice | null>(null);
  const [openingInvoice, setOpeningInvoice] = useState(false);
  const printStarted = useRef<string | null>(null);
  const reopenInFlight = useRef(false);
  useEffect(() => {
    if (!draftKey) return;
    try {
      sessionStorage.setItem(`${draftKey}:print`, printEnabled ? 'on' : 'off');
    } catch {
      /* storage unavailable */
    }
  }, [draftKey, printEnabled]);
  useEffect(() => {
    if (!printing || printStarted.current === printing.id) return;
    const finished = () => setPrinting(null);
    window.addEventListener('afterprint', finished);
    const fallback = window.setTimeout(finished, 120_000);
    const frame = requestAnimationFrame(() => {
      if (printStarted.current === printing.id) return;
      printStarted.current = printing.id;
      try {
        window.print();
      } catch {
        toast.error(
          'Invoice saved, but printing could not start. Reopen the last invoice to reprint.',
        );
        finished();
      }
      // Keep the receipt available until afterprint. Browsers differ on whether print() blocks.
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      window.removeEventListener('afterprint', finished);
    };
  }, [printing]);
  const [storageError, setStorageError] = useState(false);
  const [error, setError] = useState('');
  const scanRef = useRef<HTMLInputElement>(null);
  const cartScrollRef = useRef<HTMLDivElement>(null);
  const previousCartLength = useRef(cart.length);
  useEffect(() => {
    // Reveal appended lines without moving the workspace or jumping on quantity changes.
    if (cart.length > previousCartLength.current && cartScrollRef.current) {
      cartScrollRef.current.scrollTop = cartScrollRef.current.scrollHeight;
    }
    previousCartLength.current = cart.length;
  }, [cart.length]);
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
  const canReturn = useCan('sales.return');
  const canVoid = useCan('sales.void') && canReturn;
  const navigate = useNavigate();
  const session = useSession();
  const qc = useQueryClient();
  const originalInvoiceQuery = useGetSalesInvoice(returnInvoiceId, {
    query: { enabled: returnMode && canViewSales && Boolean(returnInvoiceId) },
  });
  const originalInvoice = originalInvoiceQuery.data;
  const originalInvoiceReady = Boolean(returnMode && originalInvoice && originalInvoice.id === returnInvoiceId &&
    originalInvoice.documentNumber.toUpperCase() === returnInvoiceNumber.trim().toUpperCase() &&
    originalInvoice.warehouseId === warehouseId && originalInvoice.channel === 'POS' &&
    !originalInvoice.voided && !originalInvoice.documentNumber.startsWith('RC-') && originalInvoice.returnStatus !== 'FULL' &&
    new ExactDecimal(originalInvoice.totals.gross).gt(0) && new ExactDecimal(originalInvoice.creditAmount).isZero());
  const linkedReturn = returnMode && Boolean(returnInvoiceId);
  const invoiceSelectionReady = !returnMode ||
    (!returnInvoiceId && !returnInvoiceNumber.trim()) || originalInvoiceReady;
  // Restore the source invoice number and original customer when recalling a held return.
  useEffect(() => {
    if (!returnInvoiceId) restoredInvoiceId.current = '';
    if (returnMode && originalInvoice && originalInvoice.id === returnInvoiceId && restoredInvoiceId.current !== returnInvoiceId) {
      restoredInvoiceId.current = returnInvoiceId;
      if (!returnInvoiceNumber.trim()) setReturnInvoiceNumber(originalInvoice.documentNumber);
      setCustomer(originalInvoice.isWalkIn ? '' : originalInvoice.customerId);
      setSalesperson(originalInvoice.salespersonUserId ?? '');
    }
  }, [returnMode, originalInvoice, returnInvoiceId, returnInvoiceNumber]);
  const quoteCall = useQuotePosCart();
  const checkout = useFinalizePosCheckout();
  const voidPosted = useVoidSalesInvoice();
  const historicalReturn = useGetSalesReturn(receipt?.id ?? '', {
    query: { enabled: Boolean(receipt && new ExactDecimal(receipt.totals.gross).lt(0) &&
      receipt.posReturnCancellationEligible !== true && canViewSales) },
  });
  const postedIsReturn = Boolean(receipt && new ExactDecimal(receipt.totals.gross).lt(0));
  const postedCanReverse = Boolean(receipt && canVoid && !receipt.voided &&
    (postedIsReturn ? receipt.posReturnCancellationEligible === true :
      !receipt.shiftId && !receipt.documentNumber.startsWith('RC-') && receipt.returnStatus === 'NONE' &&
      new ExactDecimal(receipt.creditAmount).isZero() && receipt.tenders.length > 0 &&
      receipt.tenders.every((t) => t.method === 'CASH') && new ExactDecimal(receipt.paidTotal).eq(receipt.totals.gross) && !receipt.exchangeReturnId));
  const postedCanReplace = postedCanReverse && canOverride && canDiscount && (!postedIsReturn || canReturn);
  const postedCorrectionHint = !receipt ? '' : receipt.voided ? 'Original reversed; retained for audit.'
    : correction ? 'Retry the same correction; do not refund or collect cash again.'
    : !canVoid ? 'Update/Delete require Sales return and Sales void permissions. Ask an administrator.'
    : postedCanReverse ? (postedCanReplace ? 'Delete reverses this invoice. Update reverses it and starts a replacement draft.'
        : 'Delete is available. Update also requires POS price override and discount permissions.')
    : postedIsReturn && receipt.posReturnCancellationEligible === undefined
      ? 'Return eligibility is missing. Restart the API with the latest patch and reopen this invoice.'
    : postedIsReturn ? 'Only standalone, fully cash-refunded, restocked POS returns can be corrected here.'
    : 'This posted sale needs its original correction workflow (e.g. linked returns, non-cash payment or legacy shift).';
  const correctionStorageKey = (id: string) => `${draftKey}:correction:${id}`;
  const hold = useHoldCart();
  const discard = useDeleteHeldCart();
  const customers = useListCustomers({
    status: 'ACTIVE',
    q: customerQ || undefined,
    pageSize: 100,
  });
  const held = useListHeldCarts({ warehouseId }, { query: { enabled: Boolean(warehouseId) } });
  useEffect(() => {
    onLock(
      cart.length > 0 ||
        Boolean(pending) ||
        payment ||
        loadingReturnInvoice ||
        scanning ||
        Boolean(lookupMode) ||
        Boolean(receipt) ||
        openingInvoice ||
        Boolean(printing),
    );
  }, [
    cart.length,
    pending,
    payment,
    loadingReturnInvoice,
    scanning,
    lookupMode,
    receipt,
    openingInvoice,
    printing,
    onLock,
  ]);
  // Drafts survive refresh within this browser tab, scoped to the signed-in user and location.
  // Never restore a quote as authority. An uncertain checkout retains its exact command/key.
  const draft = {
    returnMode,
    returnInvoiceId,
    returnInvoiceNumber,
    cart,
    customerId,
    salesperson,
    exchangeReturnId,
    discount,
    notes,
    heldId,
    heldRevision,
    label,
    paymentMode,
    pending,
  };
  useEffect(() => {
    // Historical invoices are never persisted as a new draft or eligible for checkout.
    if (!draftKey || receipt) return;
    setStorageError(
      !writeDraft(draftKey, {
        returnMode,
        returnInvoiceId,
        returnInvoiceNumber,
        cart,
        customerId,
        salesperson,
        exchangeReturnId,
        discount,
        notes,
        heldId,
        heldRevision,
        label,
        paymentMode,
        pending,
      }),
    );
  }, [
    draftKey,
    receipt,
    returnMode,
    returnInvoiceId,
    returnInvoiceNumber,
    cart,
    customerId,
    salesperson,
    exchangeReturnId,
    discount,
    notes,
    heldId,
    heldRevision,
    label,
    paymentMode,
    pending,
  ]);
  const busy =
    legacyPending ||
    voidPosted.isPending ||
    loadingReturnInvoice ||
    scanning ||
    openingInvoice ||
    Boolean(printing) ||
    Boolean(receipt) ||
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
      '/sales-returns',
      '/accounts',
      '/dashboard',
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
    ...(returnMode ? { returnMode: true, ...(returnInvoiceId ? { returnInvoiceId } : {}) } : {}),
    warehouseId,
    customerId: customerId || null,
    orderDiscount: discount || '0',
    lines: cart.map((line) => linkedReturn ? { variantId: line.variantId, unitId: line.unitId, quantity: line.quantity } : clean(line)),
  });
  // Automatic previews never authorize checkout. Abort superseded requests and keep checkout's fresh quote separate.
  const validCart =
    !receipt &&
    invoiceSelectionReady &&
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
    warehouseId && validCart && !legacyPending && !payment && !pending && !quoteCall.isPending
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
            setLastPricing(pricingSnapshot(result, cart, customerId));
            setPreviewStatus('idle');
          }
        })
        .catch((e: unknown) => {
          if (!controller.signal.aborted) {
            setPreviewStatus('error');
            setPreviewError(quoteProblem(e));
          }
        });
    }, 220);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [previewPayload, cart, customerId]);
  useEffect(() => {
    scanRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!payment) return;
    if (pending || paymentMode === 'CREDIT' || tenders.length === 0)
      document.getElementById('pos-complete')?.focus();
    else if (paymentMode === 'CASH' || paymentMode === 'SPLIT') cashReceivedRef.current?.focus();
    else referenceRef.current?.focus();
    // Focus once when starting review; do not steal focus while editing tenders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payment]);
  async function loadReturnInvoice() {
    if (busy || returnLookupInFlight.current || !returnMode || !canViewSales || !warehouseId) return;
    const number = returnInvoiceNumber.trim();
    if (!number) return; // Blank is an unlinked return, not a missing required field.
    if (heldId) { setError('Finish or cancel the held draft before changing its original invoice.'); return; }
    returnLookupInFlight.current = true;
    setLoadingReturnInvoice(true);
    invalidateQuote();
    try {
      // q is a general search: accept only the exact document number, across result pages.
      let page = 1;
      let result = await listSalesInvoices({ q: number, channel: 'POS', pageSize: 200, page });
      const findExact = () => result.items.find((row) => row.documentNumber.toUpperCase() === number.toUpperCase() && new ExactDecimal(row.grossTotal).gt(0));
      let match = findExact();
      while (!match && page * result.pageSize < result.total) {
        result = await listSalesInvoices({ q: number, channel: 'POS', pageSize: 200, page: ++page });
        match = findExact();
      }
      if (!match) throw new Error('Original invoice number not found. Enter the complete number from the receipt.');
      const invoice = await getSalesInvoice(match.id);
      if (invoice.warehouseId !== warehouseId || invoice.channel !== 'POS') throw new Error('This invoice belongs to another warehouse. Open that warehouse first.');
      if (invoice.voided || invoice.documentNumber.startsWith('RC-') || invoice.returnStatus === 'FULL') throw new Error('This invoice was already fully returned or voided.');
      if (new ExactDecimal(invoice.creditAmount).gt(0)) throw new Error('Use Sales history to return credit invoices.');
      // Preserve the selected items and quantities. Only the original invoice's pricing
      // and unit are authoritative; do not add unrelated items from the invoice.
      const matchedLines = new Set<string>();
      const repriced = cart.map((line): CartLine => {
        const matches = invoice.lines.filter((source) => source.variantId === line.variantId &&
          (!line.unitId || source.unitId === line.unitId) &&
          new ExactDecimal(source.quantity).gt(source.returnedQuantity));
        if (matches.length !== 1)
          throw new Error(`${line.label} does not match one remaining invoice line. Remove it or use Returns / history for repeated lines.`);
        const source = matches[0]!;
        const maximum = new ExactDecimal(source.quantity).minus(source.returnedQuantity);
        if (!positive(line.quantity) || new ExactDecimal(line.quantity).gt(maximum))
          throw new Error(`${line.label}: only ${maximum.toFixed()} unit(s) remain returnable. Correct the quantity.`);
        if (matchedLines.has(source.id))
          throw new Error(`${line.label}: combine the duplicate cart lines before loading this invoice.`);
        matchedLines.add(source.id);
        return { key: line.key, label: source.description, variantId: source.variantId,
          unitId: source.unitId, quantity: line.quantity, catalogPrice: source.unitPrice };
      });
      qc.setQueryData(getGetSalesInvoiceQueryKey(invoice.id), invoice);
      restoredInvoiceId.current = invoice.id;
      setCart(repriced);
      setLastPricing(null);
      setDiscount('0');
      setCustomerQ('');
      setCustomer(invoice.isWalkIn ? '' : invoice.customerId);
      setSalesperson(invoice.salespersonUserId ?? '');
      const methods = [...new Set(invoice.tenders.map((t) => t.method))];
      setPaymentMode(methods.length === 1 ? methods[0]! : 'SPLIT');
      setReturnInvoiceId(invoice.id);
      setReturnInvoiceNumber(invoice.documentNumber);
      requestAnimationFrame(() => scanRef.current?.focus());
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      returnLookupInFlight.current = false;
      setLoadingReturnInvoice(false);
    }
  }
  function changeReturnInvoiceNumber(value: string) {
    setReturnInvoiceNumber(value);
    invalidateQuote();
    // Clearing a linked invoice explicitly switches back to current-price returns.
    // Drop historical price snapshots so they cannot be mistaken for current rates.
    if (!value.trim() && returnInvoiceId) {
      setReturnInvoiceId('');
      restoredInvoiceId.current = '';
      setLastPricing(null);
      setDiscount('0');
      setCart((rows) => rows.map((line) => ({ ...line, unitPrice: null, discount: null, catalogPrice: null })));
    }
  }
  function add(line: SaleLineInput, name: string, catalogPrice: string | null) {
    invalidateQuote();
    if (originalInvoiceReady && originalInvoice) {
      const matches = originalInvoice.lines.filter((l) => l.variantId === line.variantId &&
        (!line.unitId || line.unitId === l.unitId) && new ExactDecimal(l.quantity).gt(l.returnedQuantity));
      if (matches.length !== 1) { setError('Product does not match one remaining original invoice line. For repeated lines, use Returns / history.'); return; }
      const source = matches[0]!;
      const maximum = new ExactDecimal(source.quantity).minus(source.returnedQuantity);
      const current = cart.find((r) => r.variantId === source.variantId && r.unitId === source.unitId);
      if (current && !positive(current.quantity)) { setError('Correct the existing return quantity before scanning again.'); return; }
      if (new ExactDecimal(current?.quantity || '0').plus(line.quantity).gt(maximum)) {
        setError(`Only ${maximum.toFixed()} unit(s) remain returnable for this invoice line.`); return;
      }
      setCart((rows) => {
        const existing = rows.find((r) => r.variantId === source.variantId && r.unitId === source.unitId);
        if (existing && !positive(existing.quantity)) return rows;
        const quantity = new ExactDecimal(existing?.quantity || '0').plus(line.quantity);
        // Keep queued scans visible; the server rejects excess quantities, never silently refunds them.
        return existing ? rows.map((row) => row.key === existing.key ? { ...row, quantity: quantity.toFixed() } : row)
          : [...rows, { variantId: source.variantId, unitId: source.unitId, quantity: line.quantity,
            key: newIdempotencyKey(), label: source.description, catalogPrice: source.unitPrice }];
      });
      return;
    }
    const existing = cart.findIndex(
      (r) =>
        r.variantId === line.variantId &&
        (r.unitId ?? null) === (line.unitId ?? null) &&
        r.unitPrice == null &&
        !r.discount &&
        positive(r.quantity),
    );
    if (existing < 0 && cart.length >= 300) {
      setError('A sale may contain at most 300 lines.');
      return;
    }
    setCart((rows) => {
      const match = rows.find(
        (r) =>
          r.variantId === line.variantId &&
          (r.unitId ?? null) === (line.unitId ?? null) &&
          r.unitPrice == null &&
          !r.discount &&
          positive(r.quantity),
      );
      return match
        ? rows.map((r) =>
            r.key === match.key
              ? {
                  ...r,
                  catalogPrice: catalogPrice ?? r.catalogPrice,
                  quantity: new ExactDecimal(r.quantity).plus(line.quantity).toFixed(),
                }
              : r,
          )
        : [...rows, { ...line, label: name, key: newIdempotencyKey(), catalogPrice }];
    });
  }
  function edit(key: string, change: Partial<SaleLineInput>) {
    invalidateQuote();
    setCart((rows) => rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }
  function clear() {
    setReceipt(null);
    setCorrection(null);
    setCorrectionDialog(null);
    previewAbort.current?.abort();
    setPreviewError('');
    setPreviewStatus('idle');
    writeDraft(draftKey, null);
    setCart([]);
    setReturnInvoiceId('');
    setReturnInvoiceNumber('');
    setExchangeReturnId('');
    setCustomer('');
    setDiscount('0');
    setNotes('');
    setHeldId(null);
    setHeldRevision(null);
    setQuote(null);
    setLastPricing(null);
    setTenders([]);
    setPaymentMode('CASH');
    setLabel('');
  }
  async function getQuote(openPayment = false) {
    if (busy || scanPending.current || reviewInFlight.current || !warehouseId || !validCart) return;
    if (openPayment && paymentMode === 'CREDIT' && (returnMode || !canCredit || !customerId)) {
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
      setLastPricing(pricingSnapshot(result, cart, customerId));
      if (openPayment) {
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
      setError(quoteProblem(e));
    } finally {
      reviewInFlight.current = false;
    }
  }
  async function holdCart(update = false) {
    if (
      busy ||
      scanPending.current ||
      reviewInFlight.current ||
      inFlight.current ||
      !warehouseId ||
      !validCart ||
      (update ? !heldId || !heldRevision : Boolean(heldId))
    )
      return;
    setError('');
    try {
      const saved = await hold.mutateAsync({
        data: {
          warehouseId,
          ...(update && heldId && heldRevision
            ? { replaceHeldCartId: heldId, expectedRevision: heldRevision }
            : {}),
          label: label.trim() || `Cart ${new Date().toLocaleString()}`,
          cart: {
            ...(returnMode ? { returnMode: true, ...(returnInvoiceId ? { returnInvoiceId } : {}) } : {}),
            customerId: customerId || null,
            orderDiscount: discount || '0',
            lines: cart.map((line) => linkedReturn ? { variantId: line.variantId, unitId: line.unitId, quantity: line.quantity } : clean(line)),
          },
        },
      });
      if (update) {
        setHeldRevision(saved.revision);
        setLabel(saved.label);
      } else clear();
      await refresh();
      toast.success(update ? 'Held draft updated' : 'Cart held');
    } catch (e) {
      setError(problemMessage(e));
    }
  }
  async function discardHeld() {
    if (busy || !heldId || !heldRevision || !window.confirm('Permanently discard this held draft?'))
      return;
    try {
      await discard.mutateAsync({ id: heldId, params: { expectedRevision: heldRevision } });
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
    if (row.cart.returnMode && !canReturn) { setError('Sales return permission is required.'); return; }
    setReturnMode(Boolean(row.cart.returnMode));
    setReturnInvoiceId(row.cart.returnInvoiceId ?? '');
    setReturnInvoiceNumber('');
    setPaymentMode('CASH');
    setHeldId(row.id);
    setHeldRevision(row.revision);
    setLabel(row.label);
    setCart(row.cart.lines.map((l) => ({ ...l, key: newIdempotencyKey(), label: l.variantId })));
    setCustomer(row.cart.customerId ?? '');
    setDiscount(row.cart.orderDiscount ?? '0');
    invalidateQuote();
  }
  async function finalize(prepared?: { quote: PosQuote; tenders: TenderInput[] }) {
    if (receipt || legacyPending || inFlight.current || !warehouseId || (!pending && !prepared && (!quote || !paymentValid)))
      return;
    if (!pending && heldId && !heldRevision) {
      setError(
        'This held draft predates revision tracking. Cancel the local cart and recall the saved draft before posting.',
      );
      return;
    }
    inFlight.current = true;
    setError('');
    const command = pending ?? {
      ...input(),
      warehouseId,
      quoteVersion: (prepared?.quote ?? quote!).quoteVersion,
      clientCommandId: newIdempotencyKey(),
      notes: notes.trim() || null,
      overrideReason: notes.trim().length >= 3 ? notes.trim() : null,
      heldCartId: heldId,
      ...(heldId && heldRevision ? { heldCartRevision: heldRevision } : {}),
      salespersonUserId: salesperson || null,
      exchangeReturnId: exchangeReturnId || null,
      tenders: prepared?.tenders ?? tenders,
    };
    // Persist BEFORE the network request so refreshing after a lost response cannot create a new sale.
    if (!writeDraft(draftKey, { ...draft, pending: command })) {
      setError(
        'Unable to save a valid checkout for recovery. Check the sale inputs and browser storage before completing payment.',
      );
      inFlight.current = false;
      return;
    }
    setPending(command);
    setPayment(true);
    try {
      const result = await checkout.mutateAsync({
        data: command,
        headers: { 'Idempotency-Key': command.clientCommandId },
      });
      writeDraft(draftKey, null);
      setLastInvoiceId(result.id);
      try {
        if (draftKey) sessionStorage.setItem(`${draftKey}:last-invoice`, result.id);
      } catch {
        /* the sale is committed even if browser storage is unavailable */
      }
      if (printEnabled) setPrinting(result);
      setPending(null);
      setPayment(false);
      setExchangeReturnId('');
      clear();
      await refresh();
      toast.success(`${command.returnMode ? 'Return saved' : 'Sale saved'} · ${result.documentNumber}`);
      requestAnimationFrame(() => scanRef.current?.focus());
    } catch (e) {
      setError(problemMessage(e));
      // Only explicit business/validation rejections permit editing. Ambiguous network/server errors retain the original command.
      if (isApiError(e) && [400, 415, 422].includes(e.status)) {
        setPending(null);
        setPayment(false);
        setQuote(null);
      } else if (isApiError(e) && ['QUOTE_CHANGED', 'STALE_VERSION'].includes(e.code)) {
        setPending(null);
        setPayment(false);
        setQuote(null);
      }
    } finally {
      inFlight.current = false;
    }
  }
  function createInvoice() {
    if (receipt) {
      if (correction || voidPosted.isPending || printing) return;
      closePosted();
      return;
    }
    if (busy || !warehouseId || inFlight.current || reviewInFlight.current || scanPending.current)
      return;
    if (
      cart.length &&
      !window.confirm(
        'Start a new invoice and discard unsaved changes? Held invoices remain saved.',
      )
    )
      return;
    clear();
    setError('');
    setExchangeReturnId('');
    scanRef.current?.focus();
  }
  function deleteInvoice() {
    if (receipt) { void reversePosted(false); return; }
    if (busy || !cart.length || inFlight.current || reviewInFlight.current || scanPending.current)
      return;
    if (heldId) {
      void discardHeld();
      return;
    }
    if (window.confirm('Delete the current unposted invoice?')) createInvoiceAfterConfirmation();
  }
  function createInvoiceAfterConfirmation() {
    clear();
    setError('');
    setExchangeReturnId('');
    scanRef.current?.focus();
  }
  function showPosted(invoice: SalesInvoice) {
    if (invoice.warehouseId !== warehouseId || invoice.channel !== 'POS') {
      setError('Invoice is outside this terminal location.');
      return;
    }
    if (cart.length || pending || heldId || exchangeReturnId || returnInvoiceId || returnInvoiceNumber.trim() || payment || legacyPending || inFlight.current || scanPending.current) {
      setError('Finish or cancel your existing draft before opening a posted invoice.');
      return;
    }
    previewAbort.current?.abort();
    setError('');
    setPreviewError('');
    setPreviewStatus('idle');
    setReceipt(invoice);
    setCart(receiptCart(invoice));
    setQuote(receiptQuote(invoice));
    setLastPricing(null);
    setReturnMode(new ExactDecimal(invoice.totals.gross).lt(0));
    setReturnInvoiceId('');
    setReturnInvoiceNumber('');
    setCustomer(invoice.isWalkIn ? '' : invoice.customerId);
    setSalesperson(invoice.salespersonUserId ?? '');
    setNotes(invoice.notes ?? '');
    setDiscount(invoice.lines.reduce((sum, l) => sum.plus(absolute(l.orderDiscountShare)), new ExactDecimal(0)).toFixed());
    const methods = [...new Set(invoice.tenders.map((t) => t.method))];
    setPaymentMode(methods.length > 1 ? 'SPLIT' : methods[0] ?? 'CREDIT');
    setLastInvoiceId(invoice.id);
    try {
      sessionStorage.setItem(`${draftKey}:last-invoice`, invoice.id);
      const raw = sessionStorage.getItem(correctionStorageKey(invoice.id));
      setCorrection(raw ? JSON.parse(raw) as PostedCorrection : null);
    } catch { setCorrection(null); }
  }
  useEffect(() => {
    if (historyInvoice && handledHistoryId.current !== historyInvoice.id) {
      handledHistoryId.current = historyInvoice.id;
      showPosted(historyInvoice);
    } else if (historyInvoice && receipt?.id === historyInvoice.id) {
      // A fresh read can replace cached invoice data. Keep the displayed immutable
      // lines, but refresh cancellation eligibility and void status.
      setReceipt(historyInvoice);
    }
    // Opening a history document is an explicit one-time action, not a live quote.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyInvoice]);
  function closePosted() {
    clear();
    setReturnMode(false);
    setSalesperson('');
    setError('');
    if (historyInvoice) void navigate({ to: '/pos-terminal', search: {}, replace: true });
    requestAnimationFrame(() => scanRef.current?.focus());
  }
  async function reopenLastInvoice() {
    if (busy || !lastInvoiceId || !canViewSales || reopenInFlight.current || lookupMode ||
        scanPending.current || reviewInFlight.current || inFlight.current) return;
    reopenInFlight.current = true;
    setOpeningInvoice(true);
    try { showPosted(await getSalesInvoice(lastInvoiceId)); }
    catch (e) { setError(problemMessage(e)); }
    finally { reopenInFlight.current = false; setOpeningInvoice(false); }
  }
  async function reversePosted(replacement: boolean, reason?: string) {
    if (!receipt || correctionInFlight.current || printing || !canVoid) return;
    if (!correction && !(replacement ? postedCanReplace : postedCanReverse)) return;
    const invoice = receipt;
    let operation = correction;
    if (!operation) {
      if (reason === undefined) {
        setCorrectionDialog({ invoiceId: invoice.id, replacement });
        return;
      }
      if (reason.length < 3 || reason.length > 300) return;
      setCorrectionDialog(null);
      operation = { replacement, command: { clientCommandId: newIdempotencyKey(), reason,
        refunds: postedIsReturn ? [] : [{ method: 'CASH', amount: absolute(invoice.paidTotal) }] } };
      try { sessionStorage.setItem(correctionStorageKey(invoice.id), JSON.stringify(operation)); }
      catch { setError('Cannot persist this correction for retry. Check browser storage before continuing.'); return; }
      setCorrection(operation);
    }
    correctionInFlight.current = true;
    setError('');
    try {
      await voidPosted.mutateAsync({ id: invoice.id, data: operation.command,
        headers: { 'Idempotency-Key': operation.command.clientCommandId } });
      try { sessionStorage.removeItem(correctionStorageKey(invoice.id)); } catch { /* posted */ }
      closePosted();
      if (operation.replacement) {
        setReturnMode(postedIsReturn);
        setCart(receiptCart(invoice).map((line) => ({ ...line, key: newIdempotencyKey() })));
        setCustomer(invoice.isWalkIn ? '' : invoice.customerId);
        setSalesperson(invoice.salespersonUserId ?? '');
        setDiscount(invoice.lines.reduce((sum,l) => sum.plus(absolute(l.orderDiscountShare)), new ExactDecimal(0)).toFixed());
        setNotes(`Correction of ${invoice.documentNumber}: ${operation.command.reason}`);
        toast.success('Original reversed. Edit the new draft and Save to post the replacement.');
      } else toast.success(`${invoice.documentNumber} reversed. Inventory and cash updated.`);
      await refresh();
    } catch (e) {
      setError(problemMessage(e));
      // Explicit validation rejections are safe to edit; uncertain outcomes keep the same key.
      if (isApiError(e) && ([400, 403, 404, 415, 422].includes(e.status) || e.code === 'ALREADY_REVERSED')) {
        try { sessionStorage.removeItem(correctionStorageKey(invoice.id)); } catch { /* unavailable */ }
        setCorrection(null);
        if (e.code === 'ALREADY_REVERSED') {
          try { setReceipt(await getSalesInvoice(invoice.id)); await refresh(); } catch { /* reload from history */ }
        }
      }
    } finally { correctionInFlight.current = false; }
  }
  function updateInvoice() {
    if (receipt) void reversePosted(true);
    else void holdCart(true);
  }
  async function saveInvoice() {
    // Both the keyboard and the button use this same checkout path. Never start a
    // second command while a quote, scan, print or checkout is still in flight.
    if (inFlight.current || reviewInFlight.current || checkout.isPending) return;
    if (receipt || lookupMode || openingInvoice) return;
    if (scanPending.current || loadingReturnInvoice || printing) {
      toast.error('Wait for the current scan, invoice lookup or print to finish before saving.');
      return;
    }
    if (legacyPending) {
      setError('Recover the previous unresolved return before saving another invoice.');
      return;
    }
    if (payment) {
      if (!pending && (!quote || !paymentValid)) {
        setError('Review the payment amounts and required references before saving.');
        return;
      }
      await finalize();
      return;
    }
    if (busy) {
      toast.error('Another invoice operation is in progress. Try Save again when it finishes.');
      return;
    }
    if (!warehouseId || !validCart) {
      setError(!invoiceSelectionReady
        ? 'Load the entered original invoice number or clear it before saving.'
        : !cart.length
          ? 'Add at least one product before saving.'
          : 'Check the warehouse, quantities, prices and discounts before saving.');
      return;
    }
    // Cash Save confirms the exact displayed total. Do not depend on the debounced
    // preview having finished: request an authoritative quote immediately.
    // Other payment methods still require the operator to review their tenders.
    if (paymentMode !== 'CASH') {
      await getQuote(true);
      return;
    }
    const displayedQuote = quote;
    const displayedEstimate = estimatedTotal;
    reviewInFlight.current = true;
    previewAbort.current?.abort();
    setPreviewStatus('idle');
    setPreviewError('');
    setError('');
    try {
      const current = await quoteCall.mutateAsync({ data: input() });
      setQuote(current);
      setLastPricing(pricingSnapshot(current, cart, customerId));
      const prepared: TenderInput[] = new ExactDecimal(current.totals.gross).gt(0)
        ? [{ method: 'CASH', amount: current.totals.gross, tendered: current.totals.gross }]
        : [];
      setTenders(prepared);
      if (displayedQuote
        ? current.quoteVersion !== displayedQuote.quoteVersion
        : displayedEstimate == null || !new ExactDecimal(current.totals.gross).eq(displayedEstimate)) {
        setPayment(true);
        setError('Confirm the updated server total before saving.');
        return;
      }
      await finalize({ quote: current, tenders: prepared });
    } catch (e) {
      setError(quoteProblem(e));
    } finally {
      reviewInFlight.current = false;
    }
  }
  useEffect(() => {
    // Capture Ctrl+S before inputs or other bubbling handlers can consume it.
    // Prevent the browser's Save Page dialog even when checkout is blocked.
    const saveShortcut = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || e.isComposing) return;
      // A product lookup or read-only receipt must never post the cart behind it.
      if (receipt || lookupMode || document.querySelector('[role="dialog"][data-state="open"]')) return;
      void saveInvoice();
    };
    window.addEventListener('keydown', saveShortcut, true);
    return () => window.removeEventListener('keydown', saveShortcut, true);
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.defaultPrevented || correctionDialog) return;
      if (receipt) {
        if (e.key === 'Escape' && !correction && !voidPosted.isPending && !printing) {
          e.preventDefault(); closePosted(); return;
        }
        if (
          e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          !e.shiftKey &&
          ['d', 'x', 'u'].includes(e.key.toLowerCase())
        ) {
          e.preventDefault();
          if (!e.repeat && e.key.toLowerCase() === 'u') updateInvoice();
          if (!e.repeat && e.key.toLowerCase() === 'd') deleteInvoice();
        }
        return;
      }
      if (e.key === 'F1' || e.key === 'F6') {
        e.preventDefault();
        if (!busy && !scanPending.current && warehouseId)
          setLookupMode(e.key === 'F6' ? 'stock' : 'products');
        return;
      }
      // A lookup dialog owns its arrow/Enter/Escape navigation; never pay behind it.
      if (lookupMode || document.querySelector('[role="dialog"]')) return;
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.shiftKey &&
        ['d', 'x', 'u'].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        if (e.repeat) return;
        switch (e.key.toLowerCase()) {
          case 'd':
            deleteInvoice();
            break;
          case 'x':
            void reopenLastInvoice();
            break;
          case 'u':
            void holdCart(true);
            break;
        }
        return;
      }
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
    if (!pending && !correction) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending, correction]);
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
    (!returnMode || (remainder.isZero() && quote && new ExactDecimal(quote.totals.gross).gt(0) && cashChange?.isZero())) &&
    (remainder.isZero() ||
      ((paymentMode === 'CREDIT' || paymentMode === 'SPLIT') && canCredit && customerId)) &&
    tenders.every((t) =>
      t.method === 'CASH'
        ? !t.tendered || (positive(t.tendered) && new ExactDecimal(t.tendered).gte(t.amount))
        : Boolean(t.reference?.trim()),
    ),
  );
  const currency = quote?.currency ?? session?.activeOrganization?.baseCurrency ?? '';
  const minorUnits = session?.activeOrganization?.currencyMinorUnits ?? 2;
  const zero = new ExactDecimal(0).toFixed(minorUnits);
  const remembered = (line: CartLine) => {
    const entry = lastPricing?.lines.get(line.key);
    return entry &&
      entry.input.variantId === line.variantId &&
      (entry.input.unitId ?? null) === (line.unitId ?? null)
      ? entry
      : undefined;
  };
  const estimatedPrice = (line: CartLine) => {
    if (originalInvoiceReady) return originalInvoice?.lines.find((l) => l.variantId === line.variantId && l.unitId === line.unitId)?.unitPrice ?? line.catalogPrice;
    const entry = remembered(line);
    // A price from a different customer or an old manual override is not a retail estimate.
    return lastPricing?.customerId === customerId && entry && entry.input.unitPrice == null
      ? entry.priced.unitPrice
      : line.catalogPrice;
  };
  const estimates = cart.map((line) => {
    const price = linkedReturn ? estimatedPrice(line) : line.unitPrice ?? estimatedPrice(line);
    if (
      !price ||
      !nonnegative(price) ||
      !positive(line.quantity) ||
      !nonnegative(line.discount || '0')
    )
      return null;
    const gross = new ExactDecimal(price).times(line.quantity);
    const reduction = new ExactDecimal(line.discount || '0');
    return reduction.gt(gross) ? null : { gross, reduction, net: gross.minus(reduction) };
  });
  const estimate =
    validCart && !linkedReturn && estimates.every((line) => line !== null)
      ? estimates.reduce(
          (sum, line) => ({
            gross: sum.gross.plus(line!.gross),
            discount: sum.discount.plus(line!.reduction),
          }),
          { gross: new ExactDecimal(0), discount: new ExactDecimal(discount || '0') },
        )
      : null;
  const estimateValid = estimate && estimate.gross.gte(estimate.discount) ? estimate : null;
  const estimatedTotal = estimateValid?.gross.minus(estimateValid.discount).toFixed(minorUnits);
  const signed = (value: string | undefined) =>
    value != null && returnMode && !new ExactDecimal(value).isZero()
      ? (value.startsWith('-') ? value.slice(1) : `-${value}`) : value;
  const shown = (v: string | undefined, fallback?: string) =>
    formatAmount(signed(v ?? fallback ?? (cart.length ? undefined : zero)));
  const returnToggle = canReturn && (
    <label className="flex shrink-0 items-center gap-2 self-start rounded border px-3 py-1 text-sm font-medium">
      <input type="checkbox" checked={returnMode}
        disabled={busy || !warehouseId || !!heldId || !!lookupMode || !!exchangeReturnId}
        title={heldId || exchangeReturnId ? 'Finish or clear the current invoice first' : undefined}
        onChange={(e) => {
          if (cart.length && !window.confirm('Switch transaction mode and clear the current cart?')) return;
          clear();
          setReturnMode(e.target.checked);
          setPaymentMode('CASH');
          setLastPricing(null);
          invalidateQuote();
          const checked = e.target.checked;
          requestAnimationFrame(() => checked ? returnInvoiceNumberRef.current?.focus() : scanRef.current?.focus());
        }} />
      Return mode
    </label>
  );
  return (
    <div className="pos-workspace grid min-h-0 min-w-0 flex-1 gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(265px,310px)]">
      {receipt && correctionDialog?.invoiceId === receipt.id && (
        <PostedCorrectionDialog
          documentNumber={receipt.documentNumber}
          cashAmount={`${receipt.currency} ${formatAmount(absolute(receipt.paidTotal))}`}
          isReturn={postedIsReturn}
          replacement={correctionDialog.replacement}
          onCancel={() => setCorrectionDialog(null)}
          onConfirm={(reason) => void reversePosted(correctionDialog.replacement, reason)}
          restoreFocus={() => (correctionDialog.replacement ? updateButton : deleteButton).current?.focus()}
        />
      )}
      <div className="pos-cart-column flex min-h-0 min-w-0 flex-col gap-2">
        {receipt && <div className="flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-sm" role="status">
          <strong>{receipt.documentNumber} · {receipt.voided ? 'VOIDED' : receipt.documentNumber.startsWith('RC-') ? 'Cancellation receipt' : 'Posted'}</strong>
          <span>{receipt.businessDate} · {receipt.customerName}</span>
          {postedIsReturn && historicalReturn.data?.invoiceNumber && <span>Original: {historicalReturn.data.invoiceNumber}</span>}
          <Button size="sm" variant="outline" disabled={Boolean(printing) || voidPosted.isPending} onClick={() => { printStarted.current = null; setPrinting(receipt); }}>Reprint</Button>
          {!postedIsReturn && canReturn && !receipt.voided && receipt.returnStatus !== 'FULL' && !receipt.documentNumber.startsWith('RC-') && !correction && (
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/sales', search: { invoice: receipt.id, correction: 'RETURN' } })}>Return items</Button>
          )}
          {!postedIsReturn && canVoid && !postedCanReverse && !receipt.voided && receipt.returnStatus !== 'FULL' && !receipt.documentNumber.startsWith('RC-') && !correction && (
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/sales', search: { invoice: receipt.id, correction: 'VOID' } })}>Advanced void</Button>
          )}
          {correction && <span className="text-destructive">Correction unresolved. Use Update or Delete to retry the same command.</span>}
        </div>}
        <Card>
          <CardContent className="grid gap-2 p-2 sm:grid-cols-3">
            <FormField label="Find customer">
              {(c) => (
                <Input
                  {...c}
                  disabled={busy || linkedReturn}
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
                  disabled={busy || linkedReturn}
                  value={customerId}
                  onChange={(e) => {
                    setCustomer(e.target.value);
                    invalidateQuote();
                  }}
                >
                  <option value="">Walk-in (paid only)</option>
                  {receipt && !receipt.isWalkIn && !customers.data?.items.some((c) => c.id === receipt.customerId) &&
                    <option value={receipt.customerId}>{receipt.customerName}</option>}
                  {linkedReturn && originalInvoice && !originalInvoice.isWalkIn &&
                    !customers.data?.items.some((c) => c.id === originalInvoice.customerId) &&
                    <option value={originalInvoice.customerId}>{originalInvoice.customerName}</option>}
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
            <SalespersonSelect value={salesperson} onChange={setSalesperson} disabled={busy || linkedReturn} />
            {returnMode && !receipt && (
              <FormField label="Original invoice number" className="sm:col-span-3">
                {(c) => (
                  <div className="flex gap-2">
                    <Input {...c} ref={returnInvoiceNumberRef} maxLength={100} aria-label="Original invoice number"
                      className="min-w-0 flex-1" placeholder="Enter invoice number (optional)"
                      value={returnInvoiceNumber} disabled={busy || !!heldId || !canViewSales}
                      onChange={(e) => changeReturnInvoiceNumber(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void loadReturnInvoice(); } }} />
                    <Button disabled={busy || !!heldId || !canViewSales || !returnInvoiceNumber.trim()} onClick={() => void loadReturnInvoice()}>
                      {loadingReturnInvoice ? 'Loading…' : 'Load'}
                    </Button>
                  </div>
                )}
              </FormField>
            )}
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
          minorUnits={minorUnits}
          mode={lookupMode}
          setMode={setLookupMode}
          disabled={
            legacyPending ||
            loadingReturnInvoice ||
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
        {returnMode && !invoiceSelectionReady && !loadingReturnInvoice && !pending && (
          <p role="status" className="text-xs text-muted-foreground">Load the entered invoice number or clear it to use current prices. You can continue adding products.</p>
        )}
        {returnMode && originalInvoiceQuery.error && !pending && (
          <p role="alert" className="text-xs text-destructive">Original invoice could not be loaded: {problemMessage(originalInvoiceQuery.error)}</p>
        )}
        {legacyPending && (
          <p role="alert" className="text-xs text-destructive">A previous return has an unresolved outcome. Recover it using the previous POS version before starting another invoice.</p>
        )}
        {storageError && (
          <p role="alert" className="text-xs text-destructive">
            Draft cannot be saved in this browser. Do not refresh.
          </p>
        )}
        {error && !payment && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {previewError && !payment && (
          <p role="alert" className="text-xs text-destructive">
            {previewError}{' '}
            <button
              type="button"
              className="underline"
              disabled={busy || !validCart}
              onClick={() => void getQuote()}
            >
              Retry quotation
            </button>
          </p>
        )}
        <Card className="pos-cart-card flex min-h-0 min-w-0 flex-1 flex-col">
          <CardHeader className="shrink-0 flex-row items-center justify-between px-2 py-1.5">
            <CardTitle>Sale items</CardTitle>
            <span className="text-xs text-muted-foreground">
              {cart.length} {cart.length === 1 ? 'line' : 'lines'} ·{' '}
              {previewStatus === 'error'
                ? 'Prices not confirmed'
                : quote
                  ? 'Server-priced'
                  : cart.length
                    ? 'Confirming prices…'
                    : 'Scan or add a product'}
            </span>
          </CardHeader>
          <div
            ref={cartScrollRef}
            className="pos-cart-scroll scrollbar-hidden min-h-0 min-w-0 flex-1"
            role="region"
            aria-label="Scrollable sale items"
            tabIndex={0}
          >
            <table className="pos-cart-table w-full table-fixed text-xs" aria-label="Sale items">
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
                {cart.map((line, i) => {
                  const priced = quote?.lines[i];
                  const metadata = priced ?? remembered(line)?.priced;
                  const price = priced?.unitPrice ?? estimatedPrice(line);
                  const automaticPrice =
                    price != null && nonnegative(price)
                      ? new ExactDecimal(price).toFixed(
                          Math.max(minorUnits, new ExactDecimal(price).decimalPlaces()),
                        )
                      : '';
                  const estimated = !priced && line.unitPrice == null && !!automaticPrice;
                  return (
                    <tr key={line.key} className="h-9 border-b align-middle hover:bg-muted/30">
                      <td className="p-1 text-muted-foreground tabular-nums">{i + 1}</td>
                      <td className="p-1">
                        <p
                          className="truncate font-medium"
                          title={metadata?.description ?? line.label}
                        >
                          {metadata?.description ?? line.label}
                        </p>
                        <p className="pos-cart-meta truncate text-xs text-muted-foreground">
                          {metadata
                            ? receipt ? metadata.sku : `${metadata.sku} · ${metadata.available === null ? 'Service' : `${priced ? 'Stock' : 'Last stock'} ${formatQuantity(metadata.available)}`}`
                            : '\u00a0'}
                        </p>
                      </td>
                      <td className="p-1 text-muted-foreground">{metadata?.unitCode ?? '—'}</td>
                      <td
                        className="p-1 text-right tabular-nums"
                        title={
                          estimated ? 'Catalog estimate — server quotation required' : 'Sale price'
                        }
                      >
                        {canOverride ? (
                          <MoneyInput
                            aria-label={`Sale price ${i + 1}`}
                            scale={6}
                            disabled={busy || linkedReturn}
                            className="[&>input]:h-7 [&>input]:px-1.5"
                            value={linkedReturn ? automaticPrice : line.unitPrice ?? automaticPrice}
                            placeholder="—"
                            onValueChange={(v) => edit(line.key, { unitPrice: v })}
                            onBlur={() => {
                              if (line.unitPrice === '') edit(line.key, { unitPrice: null });
                            }}
                          />
                        ) : (
                          formatAmount(linkedReturn ? automaticPrice : line.unitPrice ?? (automaticPrice || undefined))
                        )}
                        {estimated && <span className="sr-only">Estimate</span>}
                      </td>
                      <td className="p-1">
                        <Input
                          aria-label={`Quantity ${i + 1}`}
                          ref={i === 0 ? quantityRef : undefined}
                          value={line.quantity}
                          inputMode="decimal"
                          className="h-7 text-right tabular-nums"
                          disabled={busy}
                          onChange={(e) => edit(line.key, { quantity: e.target.value })}
                        />
                      </td>
                      <td className="p-1 text-right tabular-nums">
                        {priced?.catalogDiscountName ? (
                          <><span>{formatAmount(priced.discount)}</span><small className="block text-muted-foreground">{priced.catalogDiscountName}</small></>
                        ) : canDiscount ? (
                          <MoneyInput
                            aria-label={`Line discount ${i + 1}`}
                            scale={6}
                            disabled={busy || linkedReturn}
                            value={linkedReturn ? priced?.discount ?? '' : line.discount ?? ''}
                            placeholder="0"
                            onValueChange={(v) => edit(line.key, { discount: v || null })}
                          />
                        ) : (
                          formatAmount(priced?.discount)
                        )}
                      </td>
                      <td className="p-1 text-right tabular-nums">{shown(priced?.tax)}</td>
                      <td
                        className="p-1 text-right font-semibold tabular-nums"
                        title={
                          priced
                            ? 'Confirmed line total'
                            : 'Estimated line total; tax and receipt discount not confirmed'
                        }
                      >
                        {shown(priced?.gross, linkedReturn ? undefined : estimates[i]?.net.toFixed(minorUnits))}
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
                {/* Fill short carts without stretching actual product rows. Hidden from assistive technology. */}
                <tr className="pos-cart-spacer" aria-hidden="true">
                  <td colSpan={9} />
                </tr>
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
                  <td className="p-1 text-right tabular-nums">
                    {shown(quote?.totals.discount, estimateValid?.discount.toFixed(minorUnits))}
                  </td>
                  <td className="p-1 text-right tabular-nums">{shown(quote?.totals.tax)}</td>
                  <td className="p-1 text-right tabular-nums">
                    {shown(quote?.totals.gross, estimatedTotal)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
        <Card className="shrink-0">
          <CardContent className="grid gap-1.5 p-2">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] gap-1.5">
              <Input
                id="pos-hold-label"
                aria-label="Hold cart label"
                placeholder="Hold label (F8)"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={busy}
                maxLength={100}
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
                disabled={receipt ? !!correction || voidPosted.isPending || !!printing : busy || !cart.length}
                onClick={() => {
                  if (receipt) { closePosted(); return; }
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
              {canViewSales && !correction && (
                <Link to="/sales" className="shrink-0 text-xs text-primary underline">
                  Returns / history
                </Link>
              )}
            </div>
            <div
              className="flex flex-wrap items-center gap-1 border-t pt-1"
              role="group"
              aria-label="Invoice actions"
            >
              <Button
                size="sm"
                variant="outline"
                disabled={receipt ? !!correction || voidPosted.isPending || !!printing : busy || !warehouseId}
                onClick={createInvoice}
              >
                Create
              </Button>
              <Button
                size="sm"
                disabled={
                  payment ? checkout.isPending || (!pending && !paymentValid) : busy || !validCart
                }
                aria-keyshortcuts="Control+S Meta+S"
                onClick={() => void saveInvoice()}
              >
                Save (Ctrl+S)
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={receipt ? voidPosted.isPending || !!printing || !(correction || postedCanReplace) : busy || !validCart || !heldId || !heldRevision}
                ref={updateButton}
                onClick={updateInvoice}
              >
                Update (Ctrl+U)
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={receipt ? voidPosted.isPending || !!printing || !(correction || postedCanReverse) : busy || !cart.length || Boolean(heldId && !heldRevision)}
                ref={deleteButton}
                onClick={deleteInvoice}
              >
                Delete (Ctrl+D)
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !lastInvoiceId || !canViewSales}
                onClick={() => void reopenLastInvoice()}
              >
                Last invoice (Ctrl+X)
              </Button>
              <label className="ml-auto flex items-center gap-1 whitespace-nowrap text-xs">
                <input
                  type="checkbox"
                  checked={printEnabled}
                  disabled={
                    Boolean(pending) ||
                    quoteCall.isPending ||
                    checkout.isPending ||
                    Boolean(printing)
                  }
                  onChange={(e) => setPrintEnabled(e.target.checked)}
                />{' '}
                Print
              </label>
              <span className="basis-full text-[10px] text-muted-foreground">
                {paymentMode === 'CASH' && !payment
                  ? (returnMode ? 'Save confirms exact cash refunded; use F10 to review refund.' : 'Save confirms exact cash received; use F10 to enter cash/change.')
                  : 'Review payment before saving.'}{' '}
                {receipt ? postedCorrectionHint : 'Update/Delete apply to unposted drafts or reopened eligible invoices.'}
              </span>
            </div>
            {held.error && (
              <p role="alert" className="text-xs text-destructive">
                Held carts could not be loaded: {quoteProblem(held.error)}{' '}
                <button type="button" className="underline" onClick={() => void held.refetch()}>
                  Retry
                </button>
              </p>
            )}
          </CardContent>
        </Card>
        {printing &&
          createPortal(
            <div className="pos-auto-print" aria-hidden="true">
              <SaleReceipt sale={printing} store={session?.activeOrganization?.name ?? 'ERP'} duplicate={receipt?.id === printing.id} />
            </div>,
            document.body,
          )}
      </div>
      <Card
        className="pos-summary min-h-0 min-w-0"
        role="region"
        aria-label="Sale totals and payment"
      >
        <CardHeader className="px-3 py-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <CardTitle>Sale summary</CardTitle>
            {returnToggle}
          </div>
          <p className="text-xs text-muted-foreground"> {currency}</p>
        </CardHeader>
        <CardContent className="grid gap-1.5 p-2">
          <dl className="pos-summary-lines grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
            <dt className="text-muted-foreground">Gross amount</dt>
            <dd className="text-right">
              {shown(quote?.totals.lineAmount, estimateValid?.gross.toFixed(minorUnits))}
            </dd>
            <dt className="text-muted-foreground">Discount</dt>
            <dd className="text-right">
              {shown(quote?.totals.discount, estimateValid?.discount.toFixed(minorUnits))}
            </dd>
            <dt className="text-muted-foreground">
              {quote || !cart.length ? 'Net before tax' : 'Subtotal after discount'}
            </dt>
            <dd className="text-right">{shown(quote?.totals.net, estimatedTotal)}</dd>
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
                  value={linkedReturn && quote ? quote.lines.reduce((sum, line) => sum.plus(line.orderDiscountShare), new ExactDecimal(0)).toFixed(minorUnits) : discount}
                  disabled={busy || linkedReturn}
                  onChange={(e) => {
                    setDiscount(e.target.value);
                    invalidateQuote();
                  }}
                />
              )}
            </FormField>
          )}
          <div
            className="pos-net-total rounded-lg bg-muted px-2 py-1 text-right"
            aria-live="polite"
          >
            <p className="text-sm font-medium">
              {!quote && cart.length ? 'Estimated total' : 'Net total'}
            </p>
            <p className="pos-total-status text-[10px] text-muted-foreground">
              {!quote && cart.length > 0
                ? 'Tax and final price not confirmed'
                : quote
                  ? receipt ? 'Posted invoice' : 'Server confirmed'
                  : '\u00a0'}
            </p>
            <p className="break-words text-3xl font-bold tracking-tight tabular-nums">
              <span className="mr-1 text-sm font-medium">{currency}</span>
              {shown(quote?.totals.gross, estimatedTotal)}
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
                      className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded border px-1 py-1 text-xs focus-within:ring-2 focus-within:ring-ring ${paymentMode === value ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border'} ${busy || (value === 'CREDIT' && (!canCredit || returnMode)) ? 'cursor-not-allowed opacity-50' : ''}`}
                    >
                      <input
                        type="radio"
                        name="pos-payment-method"
                        value={value}
                        checked={paymentMode === value}
                        disabled={value === 'CREDIT' && (!canCredit || returnMode)}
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
                    Do not repeat payment or refund. Retry the identical command to recover its outcome.
                    Command: {pending.clientCommandId}
                  </p>
                )}
                {tenders.map((t, i) => (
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
                      <FormField className="col-span-2" label={returnMode ? "Cash refund (optional)" : "Cash received (optional)"}>
                        {(c) => (
                          <MoneyInput
                            {...c}
                            ref={cashReceivedRef}
                            disabled={!!pending || returnMode}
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
                ))}
                {paymentMode === 'SPLIT' && (
                  <div className="flex gap-1">
                    <Button
                      className="flex-1"
                      size="sm"
                      variant="outline"
                      disabled={!!pending || tenders.length >= 10}
                      onClick={() => {
                        setTenders((rows) => [
                          ...rows,
                          { method: 'CASH', amount: remainder?.gt(0) ? remainder.toFixed() : '0' },
                        ]);
                      }}
                    >
                      Add split payment
                    </Button>
                    {!returnMode && canCredit && customerId && (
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
                  <dd className="text-right">{formatAmount(signed(totalApplied?.toFixed()))}</dd>
                  <dt>Credit remainder</dt>
                  <dd className="text-right">{formatAmount(signed(remainder?.toFixed()))}</dd>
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
                    {pending ? 'Retry same checkout' : returnMode ? 'Complete return (F12)' : 'Complete sale (F12)'}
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

export function PosTerminalPage({ historyInvoiceId }: { historyInvoiceId?: string | undefined } = {}) {
  const allowed = useCan('pos.sell');
  const canViewSales = useCan('sales.read');
  const historical = useGetSalesInvoice(historyInvoiceId ?? '', { query: {
    enabled: allowed && canViewSales && Boolean(historyInvoiceId),
    refetchOnMount: 'always',
  } });
  const session = useSession();
  const warehouses = useListWarehouses(
    { status: 'ACTIVE', pageSize: 200, branchId: session?.activeBranch?.id },
    { query: { enabled: allowed } },
  );
  const scope =
    session?.activeOrganization && session.user.id
      ? `erp:pos:v1:${session.user.id}:${session.activeOrganization.id}:${session.activeBranch?.id ?? 'all'}`
      : '';
  const [selected, setSelected] = useState(() => {
    try {
      return scope ? (sessionStorage.getItem(`${scope}:warehouse`) ?? '') : '';
    } catch {
      return '';
    }
  });
  const [locationLocked, setLocationLocked] = useState(false);
  const options =
    warehouses.data?.items.filter(
      (w) => !session?.activeBranch || w.branchId === session.activeBranch.id,
    ) ?? [];
  const historicalWarehouse = historical.data?.channel === 'POS' && options.some((w) => w.id === historical.data?.warehouseId)
    ? historical.data.warehouseId : '';
  useEffect(() => {
    if (!historicalWarehouse || locationLocked) return;
    setSelected(historicalWarehouse);
    try { if (scope) sessionStorage.setItem(`${scope}:warehouse`, historicalWarehouse); } catch { /* unavailable */ }
  }, [historicalWarehouse, locationLocked, scope]);
  const warehouseId = historicalWarehouse || (options.some((w) => w.id === selected)
    ? selected
    : options.length === 1 && warehouses.data?.total === 1
      ? options[0]!.id
      : '');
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
            disabled={locationLocked || Boolean(historyInvoiceId)}
            className="h-8 max-w-56"
            value={warehouseId}
            onChange={(e) => {
              setSelected(e.target.value);
              try {
                if (scope) sessionStorage.setItem(`${scope}:warehouse`, e.target.value);
              } catch {
                /* unavailable */
              }
            }}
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
      {historyInvoiceId && (historical.error ? <ErrorState title="Invoice could not be opened" description={problemMessage(historical.error)} />
        : historical.isPending ? <p role="status">Loading posted invoice…</p>
        : !historicalWarehouse ? <p role="alert">This invoice is not in an active POS warehouse in your scope.</p> : null)}
      {historyInvoiceId && !historicalWarehouse ? (
        <Link to="/pos-terminal" search={{}} className="text-sm text-primary underline">Back to POS</Link>
      ) : <CheckoutTerminal
        key={`${scope}:${warehouseId}`}
        draftKey={scope && warehouseId ? `${scope}:${warehouseId}` : ''}
        warehouseId={warehouseId}
        historyInvoice={historicalWarehouse && warehouseId === historicalWarehouse ? historical.data : undefined}
        onLock={setLocationLocked}
      />}
    </div>
  );
}
