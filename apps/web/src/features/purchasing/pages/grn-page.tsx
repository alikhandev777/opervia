import {
  cancelGoodsReceipt,
  createGoodsReceipt,
  getGoodsReceipt,
  getPurchaseOrder,
  getPriceSheet,
  postGoodsReceipt,
  updateGoodsReceipt,
  useListGoodsReceipts,
  useListPurchaseOrders,
  useListVendors,
  useListWarehouses,
} from '@erp/api-client';
import type { GoodsReceipt, ProductLookupEntry, SaveGoodsReceiptRequest } from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  cn,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogTrigger,
  FormField,
  Input,
  SearchableSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  ClipboardList,
  ListChecks,
  FilePlus,
  Plus,
  Pause,
  Pencil,
  Save,
  ScanLine,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import {
  ProductLookupDialog,
  useProductLookupIndex,
} from '../../../shared/product-lookup-dialog.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';
import { GrnBarcodePrint } from './grn-barcode-print.tsx';
import { SavedGrnList } from './saved-grn-list.tsx';
import { PurchasingNumberField } from './purchasing-number-field.tsx';

type Line = {
  key: string;
  variantId: string;
  sku: string;
  name: string;
  unitId: string | null;
  quantity: string;
  unitPrice: string;
  /** Discount per unit as a percentage of the unit price, and as an amount; kept in step. */
  discPct: string;
  discUnit: string;
  /**
   * Typed tax: % of the net amount, per unit, and line total, kept in step. `taxBy` is the one the
   * user typed last, so changing quantity, price or discount recalculates the other two from it.
   */
  taxPct: string;
  taxUnit: string;
  taxTotal: string;
  taxBy: 'PCT' | 'UNIT' | 'TOTAL';
  lotNumber: string;
  expiryDate: string;
  /** Set when the row came from a purchase order: the order line and its quantity still to receive. */
  poLineId?: string | null;
  onOrder?: string | null;
};
type Form = {
  dirty?: boolean;
  purchaseOrderId?: string | null;
  purchaseOrderNumber?: string | null;
  docId: string | null;
  version: number | null;
  documentNumber: string | null;
  /** DRAFT while editable; a POSTED or CANCELLED GRN opened from the list is view only. */
  status?: string;
  vendorId: string;
  warehouseId: string;
  businessDate: string;
  reference: string;
  lines: Line[];
};
type Columns = { discount: boolean; tax: boolean; lots: boolean };

const isDec = (v: string) => DECIMAL_STRING_PATTERN.test(v) && !v.startsWith('-');
const D = (v: string) => new ExactDecimal(isDec(v) ? v : '0');
const trim6 = (d: ExactDecimal) => d.toDecimalPlaces(6, ExactDecimal.ROUND_HALF_UP).toFixed();
const pct2 = (d: ExactDecimal) => d.toDecimalPlaces(2, ExactDecimal.ROUND_HALF_UP).toFixed();

const lineAmount = (l: Line) => D(l.quantity).times(D(l.unitPrice));
const lineDiscount = (l: Line) => D(l.quantity).times(D(l.discUnit));
const lineValid = (l: Line) =>
  isDec(l.quantity) &&
  D(l.quantity).gt(0) &&
  isDec(l.unitPrice) &&
  (!l.discUnit || (isDec(l.discUnit) && D(l.discUnit).lte(D(l.unitPrice))));

/** Discount amount from a percentage (and back), whenever price, % or amount changes. */
function withDiscPct(l: Line, pct: string): Line {
  const discUnit =
    isDec(pct) && isDec(l.unitPrice) ? trim6(D(l.unitPrice).times(D(pct)).div(100)) : l.discUnit;
  return { ...l, discPct: pct, discUnit: pct === '' ? '' : discUnit };
}
function withDiscUnit(l: Line, unit: string): Line {
  const price = D(l.unitPrice);
  const discPct = isDec(unit) && price.gt(0) ? pct2(D(unit).div(price).times(100)) : '';
  return { ...l, discUnit: unit, discPct: unit === '' ? '' : discPct };
}

const lineNet = (l: Line) => lineAmount(l).minus(lineDiscount(l));
const taxValid = (l: Line) => [l.taxPct, l.taxUnit, l.taxTotal].every((v) => v === '' || isDec(v));
const lineTax = (l: Line) => D(l.taxTotal);

/** Recomputes the two tax fields the user did not type from the one they did. */
function resyncTax(l: Line, minorUnits: number): Line {
  const qty = D(l.quantity);
  const net = lineNet(l);
  const money = (d: ExactDecimal) =>
    d.toDecimalPlaces(minorUnits, ExactDecimal.ROUND_HALF_UP).toFixed();
  const unitOf = (total: ExactDecimal) => (qty.gt(0) ? trim6(total.div(qty)) : '');
  const pctOf = (total: ExactDecimal) => (net.gt(0) ? pct2(total.div(net).times(100)) : '');
  if (l.taxBy === 'PCT') {
    if (!isDec(l.taxPct)) return { ...l, taxUnit: '', taxTotal: '' };
    const total = D(money(net.times(D(l.taxPct)).div(100)));
    return { ...l, taxTotal: total.toFixed(minorUnits), taxUnit: unitOf(total) };
  }
  if (l.taxBy === 'UNIT') {
    if (!isDec(l.taxUnit)) return { ...l, taxPct: '', taxTotal: '' };
    const total = D(money(D(l.taxUnit).times(qty)));
    return { ...l, taxTotal: total.toFixed(minorUnits), taxPct: pctOf(total) };
  }
  if (!isDec(l.taxTotal)) return { ...l, taxPct: '', taxUnit: '' };
  return { ...l, taxPct: pctOf(D(l.taxTotal)), taxUnit: unitOf(D(l.taxTotal)) };
}

const emptyForm = (date: string): Form => ({
  docId: null,
  version: null,
  documentNumber: null,
  vendorId: '',
  warehouseId: '',
  businessDate: date,
  reference: '',
  purchaseOrderId: null,
  purchaseOrderNumber: null,
  lines: [],
});

function fromDoc(doc: GoodsReceipt, minorUnits: number): Form {
  return {
    docId: doc.id,
    version: doc.version,
    documentNumber: doc.documentNumber,
    status: doc.status,
    vendorId: doc.vendorId,
    warehouseId: doc.warehouseId,
    businessDate: doc.businessDate,
    reference: doc.reference ?? '',
    purchaseOrderId: doc.purchaseOrderId,
    purchaseOrderNumber: doc.purchaseOrderNumber,
    lines: doc.lines.map((l) => {
      const line = withDiscUnit(
        {
          key: crypto.randomUUID(),
          variantId: l.variantId,
          sku: l.sku,
          name: l.description,
          unitId: l.unitId,
          quantity: new ExactDecimal(l.receivedQuantity).toFixed(),
          unitPrice: new ExactDecimal(l.unitPrice).toFixed(),
          discPct: '',
          discUnit: '',
          taxPct: '',
          taxUnit: '',
          taxTotal:
            l.taxAmount != null && !new ExactDecimal(l.taxAmount).isZero()
              ? new ExactDecimal(l.taxAmount).toFixed()
              : '',
          taxBy: 'TOTAL',
          lotNumber: l.lotNumber ?? '',
          expiryDate: l.expiryDate ?? '',
          poLineId: l.purchaseOrderLineId,
        },
        new ExactDecimal(l.discount || '0').isZero() ? '' : new ExactDecimal(l.discount).toFixed(),
      );
      return resyncTax(line, minorUnits);
    }),
  };
}

/** Browser storage for the GRN being typed, so leaving for "New product"/"New vendor" loses nothing. */
export function useStored<T>(key: string, initial: () => T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = key ? localStorage.getItem(key) : null;
      return raw ? (JSON.parse(raw) as T) : initial();
    } catch {
      return initial();
    }
  });
  useEffect(() => {
    if (key) localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue] as const;
}

/**
 * Goods receipt (GRN) entry: vendor and warehouse, scan or type products already in the catalog,
 * quantities and prices, optional discount / tax / lot columns (toggled in the header), a bulk
 * discount and tax %, typed tax per row (claimable input tax), then Create, Update, Hold, Post or Delete.
 */
export function GrnPage({
  openId,
  showSaved = false,
}: { openId?: string; showSaved?: boolean } = {}) {
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canRead = useCan('purchasing.read');
  const canReceive = useCan('purchasing.receive');
  const minorUnits = session?.activeOrganization?.currencyMinorUnits ?? 2;
  const scope =
    session?.activeOrganization?.id && session.user.id
      ? `${session.activeOrganization.id}.${session.user.id}`
      : '';
  const today = todayIn(session?.activeOrganization?.timezone);

  // v2: lines carry typed tax (taxPct / taxUnit / taxTotal) instead of a tax group.
  const [form, setForm] = useStored<Form>(scope && `erp.purchasing.grn-form.v2.${scope}`, () =>
    emptyForm(today),
  );
  const [cols, setCols] = useStored<Columns>(
    scope && `erp.purchasing.grn-columns.${scope}`,
    () => ({
      discount: true,
      tax: true,
      lots: false,
    }),
  );
  const [scan, setScan] = useState('');
  const [lookup, setLookup] = useState<string | null>(null);
  const [bulkDisc, setBulkDisc] = useState('');
  const [bulkTax, setBulkTax] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [heldOpen, setHeldOpen] = useState(false);
  const [poOpen, setPoOpen] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const vendors = useListVendors({ status: 'ACTIVE', pageSize: 200 });
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const index = useProductLookupIndex();
  const held = useListGoodsReceipts(
    { status: 'DRAFT', pageSize: 50 },
    { query: { enabled: heldOpen } },
  );
  // Orders that can still be received: approved, or partly received.
  const approvedPos = useListPurchaseOrders(
    { status: 'APPROVED', pageSize: 100 },
    { query: { enabled: poOpen } },
  );
  const partialPos = useListPurchaseOrders(
    { status: 'PARTIALLY_RECEIVED', pageSize: 100 },
    { query: { enabled: poOpen } },
  );
  const openPos = [...(approvedPos.data?.items ?? []), ...(partialPos.data?.items ?? [])].sort(
    (a, b) => b.businessDate.localeCompare(a.businessDate),
  );

  // Exact barcode / SKU matches from the cached catalog index: scanning never calls the API.
  const codes = useMemo(() => {
    const map = new Map<string, { entry: ProductLookupEntry; unitId: string | null }>();
    for (const entry of index.data?.items ?? []) {
      map.set(entry.sku.toLowerCase(), { entry, unitId: null });
      for (const b of entry.barcodes) map.set(b.barcode.toLowerCase(), { entry, unitId: b.unitId });
    }
    return map;
  }, [index.data]);

  const editForm = (change: (f: Form) => Form) => setForm((f) => ({ ...change(f), dirty: true }));
  const set = (patch: Partial<Form>) => editForm((f) => ({ ...f, ...patch }));
  const setLine = (key: string, change: (l: Line) => Line) =>
    editForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? change(l) : l)) }));

  /** Prefill empty unit prices with the product's cost price, when the user may see it. */
  async function prefillCosts(variantIds: string[]) {
    if (!variantIds.length) return;
    try {
      const sheet = await getPriceSheet({ variantIds: variantIds.slice(0, 1000).join(',') });
      const cost = new Map(sheet.items.map((r) => [r.variantId, r.referenceCost]));
      editForm((f) => ({
        ...f,
        lines: f.lines.map((l) => {
          const c = cost.get(l.variantId);
          return l.unitPrice === '' && c
            ? withDiscPct({ ...l, unitPrice: new ExactDecimal(c).toFixed() }, l.discPct)
            : l;
        }),
      }));
    } catch {
      // Prices stay blank for the user to enter.
    }
  }

  function addProducts(picks: { entry: ProductLookupEntry; unitId: string | null }[]) {
    let stock = picks.filter((p) => p.entry.productType === 'STOCK');
    if (stock.length < picks.length)
      toast.warning('Service products are not received into stock and were skipped.');
    // A GRN against a purchase order can only receive that order's products.
    const po = form.purchaseOrderId;
    if (po) {
      const onPo = stock.filter((p) => form.lines.some((l) => l.variantId === p.entry.variantId));
      if (onPo.length < stock.length)
        toast.warning(
          `Not on purchase order ${form.purchaseOrderNumber ?? ''}: ${stock
            .filter((p) => !onPo.includes(p))
            .map((p) => p.entry.sku)
            .join(', ')}`,
        );
      stock = onPo;
    }
    const fresh: string[] = [];
    editForm((f) => {
      const lines = [...f.lines];
      for (const { entry, unitId } of stock) {
        const at = lines.findIndex(
          (l) => l.variantId === entry.variantId && (po ? true : l.unitId === unitId),
        );
        if (at >= 0) {
          // Scanning a product again adds one more to its row.
          lines[at] = { ...lines[at]!, quantity: trim6(D(lines[at]!.quantity).plus(1)) };
          continue;
        }
        fresh.push(entry.variantId);
        lines.push({
          key: crypto.randomUUID(),
          variantId: entry.variantId,
          sku: entry.sku,
          name: entry.productName,
          unitId,
          quantity: '1',
          unitPrice: '',
          discPct: bulkDisc && isDec(bulkDisc) ? bulkDisc : '',
          discUnit: '',
          taxPct: bulkTax && isDec(bulkTax) ? bulkTax : '',
          taxUnit: '',
          taxTotal: '',
          taxBy: 'PCT',
          lotNumber: '',
          expiryDate: '',
        });
      }
      return { ...f, lines };
    });
    void prefillCosts(fresh);
  }

  /** Fills the GRN from a purchase order: its vendor, warehouse and the quantities still to receive. */
  const loadPo = (id: string) =>
    void run(async () => {
      const po = await getPurchaseOrder(id);
      const lines: Line[] = [];
      for (const l of po.lines) {
        const left = ExactDecimal.max(
          0,
          new ExactDecimal(l.orderedQuantity).minus(l.receivedQuantity),
        );
        if (left.isZero()) continue;
        const line = withDiscUnit(
          {
            key: crypto.randomUUID(),
            variantId: l.variantId,
            sku: l.sku,
            name: l.description,
            unitId: l.unitId,
            quantity: left.toFixed(),
            unitPrice: new ExactDecimal(l.unitPrice).toFixed(),
            discPct: '',
            discUnit: '',
            taxPct: bulkTax && isDec(bulkTax) ? bulkTax : '',
            taxUnit: '',
            taxTotal: '',
            taxBy: 'PCT',
            lotNumber: '',
            expiryDate: '',
            poLineId: l.id,
            onOrder: left.toFixed(),
          },
          new ExactDecimal(l.discount || '0').isZero()
            ? ''
            : new ExactDecimal(l.discount).toFixed(),
        );
        lines.push(resyncTax(line, minorUnits));
      }
      if (!lines.length)
        throw new Error(`Purchase order ${po.documentNumber} has nothing left to receive.`);
      editForm((f) => ({
        ...f,
        vendorId: po.vendorId,
        warehouseId: po.warehouseId,
        businessDate: f.businessDate < po.businessDate ? today : f.businessDate,
        purchaseOrderId: po.id,
        purchaseOrderNumber: po.documentNumber,
        lines,
      }));
      setPoOpen(false);
      toast.success(
        `Purchase order ${po.documentNumber} loaded — check quantities and post the GRN.`,
      );
      requestAnimationFrame(() => scanRef.current?.focus());
    });
  const unlinkPo = () =>
    editForm((f) => ({
      ...f,
      purchaseOrderId: null,
      purchaseOrderNumber: null,
      lines: f.lines.map((l) => ({ ...l, poLineId: null, onOrder: null })),
    }));

  function submitScan() {
    const code = scan.trim();
    if (!code) {
      setLookup('');
      return;
    }
    const hit = codes.get(code.toLowerCase());
    if (hit) {
      addProducts([hit]);
      setScan('');
    } else setLookup(code);
  }

  function applyBulkDiscount() {
    if (!isDec(bulkDisc) || D(bulkDisc).gt(100)) return;
    editForm((f) => ({
      ...f,
      lines: f.lines.map((l) => resyncTax(withDiscPct(l, bulkDisc), minorUnits)),
    }));
  }
  function applyBulkTax() {
    if (!isDec(bulkTax)) return;
    editForm((f) => ({
      ...f,
      lines: f.lines.map((l) => resyncTax({ ...l, taxPct: bulkTax, taxBy: 'PCT' }, minorUnits)),
    }));
  }
  /** Any change to quantity, price or discount also recalculates the row's tax. */
  const editLine = (key: string, change: (l: Line) => Line) =>
    setLine(key, (l) => resyncTax(change(l), minorUnits));
  const setTax = (key: string, field: 'taxPct' | 'taxUnit' | 'taxTotal', value: string) =>
    editLine(key, (l) => ({
      ...l,
      [field]: value,
      taxBy: field === 'taxPct' ? 'PCT' : field === 'taxUnit' ? 'UNIT' : 'TOTAL',
    }));

  // --- Totals ----------------------------------------------------------------------------------
  const money = (d: ExactDecimal | null) => (d ? formatAmount(d.toFixed(minorUnits)) : '—');
  const totals = form.lines.reduce(
    (t, l) => ({
      amount: t.amount.plus(lineAmount(l)),
      discount: t.discount.plus(lineDiscount(l)),
      tax: t.tax.plus(lineTax(l)),
    }),
    { amount: new ExactDecimal(0), discount: new ExactDecimal(0), tax: new ExactDecimal(0) },
  );

  // --- Saving ----------------------------------------------------------------------------------
  const readOnly = !canReceive || (!!form.status && form.status !== 'DRAFT');
  const ready =
    !readOnly &&
    canReceive &&
    !!form.vendorId &&
    !!form.warehouseId &&
    !!form.businessDate &&
    form.lines.length > 0 &&
    form.lines.every((l) => lineValid(l) && taxValid(l));
  const isNew = !form.docId;

  function payload(): SaveGoodsReceiptRequest {
    return {
      vendorId: form.vendorId,
      warehouseId: form.warehouseId,
      businessDate: form.businessDate,
      reference: form.reference.trim() || null,
      purchaseOrderId: form.purchaseOrderId ?? null,
      lines: form.lines.map((l) => ({
        variantId: l.variantId,
        purchaseOrderLineId: form.purchaseOrderId ? (l.poLineId ?? null) : null,
        unitId: l.unitId,
        receivedQuantity: l.quantity,
        rejectedQuantity: '0',
        bonusQuantity: '0',
        unitPrice: l.unitPrice,
        discount: l.discUnit && isDec(l.discUnit) ? l.discUnit : '0',
        // Always the typed tax (blank = none): booked as claimable input tax, not stock cost.
        taxAmount: lineTax(l).toFixed(minorUnits),
        lotNumber: l.lotNumber.trim() || null,
        expiryDate: l.expiryDate || null,
      })),
    };
  }

  async function persist(): Promise<GoodsReceipt> {
    const doc =
      form.docId && form.version !== null
        ? await updateGoodsReceipt(form.docId, { ...payload(), version: form.version })
        : await createGoodsReceipt(payload());
    setForm((f) => ({
      ...f,
      dirty: false,
      docId: doc.id,
      version: doc.version,
      documentNumber: doc.documentNumber,
    }));
    return doc;
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      await invalidatePaths(queryClient, [
        '/goods-receipts',
        '/purchasing/next-number',
        '/purchase-orders',
        '/inventory',
        '/reports',
        '/journal-entries',
        '/products',
      ]);
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const reset = () => {
    setForm(emptyForm(today));
    setScan('');
    setError('');
    requestAnimationFrame(() => scanRef.current?.focus());
  };
  const save = () => {
    if (ready)
      void run(
        async () =>
          void (await persist(), toast.success(isNew ? 'GRN created as draft' : 'GRN updated')),
      );
  };
  const hold = () => {
    if (ready)
      void run(async () => {
        const held = await persist();
        toast.success(`GRN ${held.documentNumber ?? ''} held — reopen it from “Held GRNs”.`);
        reset();
      });
  };
  const post = () => {
    if (ready)
      void run(async () => {
        const draft = await persist();
        const doc = await postGoodsReceipt(
          draft.id,
          { version: draft.version },
          { 'Idempotency-Key': newIdempotencyKey() },
        );
        toast.success(`GRN ${doc.documentNumber ?? ''} posted — stock received.`);
        reset();
      });
  };
  const remove = () =>
    void run(async () => {
      if (form.docId && form.version !== null)
        await cancelGoodsReceipt(form.docId, { version: form.version });
      toast.success(form.docId ? 'Draft GRN deleted' : 'GRN cleared');
      setConfirmDelete(false);
      reset();
    });
  const open = (id: string) =>
    void run(async () => {
      setForm(fromDoc(await getGoodsReceipt(id), minorUnits));
      setHeldOpen(false);
    });

  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  function selectReceipt(id: string) {
    if (form.docId === id) return;
    const hasEdits =
      form.dirty ??
      (!form.docId && !!(form.lines.length || form.reference || form.vendorId || form.warehouseId));
    if (canReceive && hasEdits) setPendingOpen(id);
    else open(id);
  }
  const openFromLink = useEffectEvent((id: string) => {
    if (canRead) selectReceipt(id);
    void navigate({ to: '/grn', search: {}, replace: true });
  });
  useEffect(() => {
    if (openId) openFromLink(openId);
  }, [openId]);

  const setSavedOpen = (visible: boolean) =>
    void navigate({ to: '/grn', search: visible ? { saved: true } : {}, replace: true });
  const savedPicker = canRead && (
    <Dialog open={showSaved} onOpenChange={setSavedOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={busy}>
          <ListChecks aria-hidden="true" /> Saved GRNs
        </Button>
      </DialogTrigger>
      {showSaved && (
        <SavedGrnList
          onSelect={(id) => {
            setSavedOpen(false);
            selectReceipt(id);
          }}
        />
      )}
    </Dialog>
  );

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      !canReceive ||
      showSaved ||
      (e.target instanceof Element && e.target.closest('[role="dialog"]'))
    )
      return;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const k = e.code;
    if (e.key === 'F1' && !readOnly) {
      e.preventDefault();
      setLookup(scan.trim());
    } else if (ctrl && k === 'KeyS') {
      e.preventDefault();
      save();
    } else if (ctrl && k === 'KeyU' && !isNew) {
      e.preventDefault();
      save();
    } else if (ctrl && k === 'KeyD') {
      e.preventDefault();
      if (!readOnly && (form.lines.length || form.docId)) setConfirmDelete(true);
    } else if ((ctrl && k === 'KeyN') || (e.altKey && !e.ctrlKey && k === 'KeyN')) {
      e.preventDefault();
      reset();
    } else if (e.altKey && !e.ctrlKey && k === 'KeyH') {
      e.preventDefault();
      hold();
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener, { capture: true });
    return () => window.removeEventListener('keydown', listener, { capture: true });
  }, []);

  if (!canReceive && (!canRead || !form.docId))
    return (
      <PageContainer>
        <PageHeader
          title="Goods receipt (GRN)"
          actions={savedPicker}
          description={canRead ? undefined : 'You need purchasing access to view goods receipts.'}
        />
        {error && <p role="alert">{error}</p>}
      </PageContainer>
    );

  return (
    <PageContainer className="flex min-h-full flex-col pt-4 pb-0 md:h-full md:min-h-0 md:overflow-hidden">
      <PageHeader
        title={
          (form.documentNumber
            ? `GRN ${form.documentNumber}`
            : form.docId
              ? 'Draft GRN'
              : 'New GRN') +
          (form.purchaseOrderNumber ? ` · against PO ${form.purchaseOrderNumber}` : '') +
          (readOnly ? ` · ${form.status === 'POSTED' ? 'Posted' : 'Cancelled'}` : '')
        }
        description={
          !canReceive ? (
            'View only'
          ) : readOnly ? (
            <span className="text-xs">
              View only: a {form.status === 'POSTED' ? 'posted' : 'cancelled'} GRN cannot be
              changed. Press New to start another.
            </span>
          ) : form.purchaseOrderId ? (
            <button type="button" className="text-xs underline" onClick={unlinkPo}>
              Remove the purchase order link (receive without order)
            </button>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <fieldset className="flex items-center gap-3 rounded-md border px-3 py-1.5 text-sm">
              <legend className="sr-only">Columns</legend>
              {(
                [
                  ['discount', 'Discount'],
                  ['tax', 'Tax'],
                  ['lots', 'Lot / expiry'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    checked={cols[key]}
                    onChange={(e) => setCols((c) => ({ ...c, [key]: e.target.checked }))}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            {savedPicker}
            <Button variant="outline" disabled={readOnly} onClick={() => setPoOpen(true)}>
              <ClipboardList aria-hidden="true" /> Load PO
            </Button>
            <Button variant="outline" onClick={() => setHeldOpen(true)}>
              <Pause aria-hidden="true" /> Held GRNs
            </Button>
          </div>
        }
      />

      <Card className="@container mb-3 min-w-0 shrink-0">
        <CardContent className="grid grid-cols-1 items-end gap-x-3 gap-y-4 @min-[32rem]:grid-cols-2 @min-[60rem]:grid-cols-5">
          <fieldset disabled={readOnly} className="contents">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-1">
              <div className="min-w-0 flex-1">
                <FormField label="Vendor">
                  {(c) => (
                    <SearchableSelect
                      {...c}
                      required
                      disabled={readOnly || !!form.purchaseOrderId}
                      placeholder="Select vendor"
                      value={form.vendorId}
                      options={(vendors.data?.items ?? []).map((v) => ({
                        value: v.id,
                        label: v.name + ' ? ' + v.code,
                      }))}
                      onValueChange={(vendorId) => set({ vendorId })}
                    />
                  )}
                </FormField>
              </div>
              <Button
                variant="outline"
                size="icon"
                title="New vendor"
                aria-label="New vendor"
                onClick={() => void navigate({ to: '/parties/vendors' })}
              >
                <UserPlus aria-hidden="true" />
              </Button>
            </div>
            <FormField label="Warehouse">
              {(c) => (
                <SearchableSelect
                  {...c}
                  required
                  disabled={readOnly || !!form.purchaseOrderId}
                  placeholder="Select warehouse"
                  value={form.warehouseId}
                  options={(warehouses.data?.items ?? []).map((w) => ({
                    value: w.id,
                    label: w.name + ' ? ' + w.code,
                  }))}
                  onValueChange={(warehouseId) => set({ warehouseId })}
                />
              )}
            </FormField>
            <PurchasingNumberField
              documentType="GOODS_RECEIPT"
              businessDate={form.businessDate}
              savedNumber={form.docId ? form.documentNumber : undefined}
            />
            <FormField label="Date">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  required
                  value={form.businessDate}
                  onChange={(e) => set({ businessDate: e.target.value })}
                />
              )}
            </FormField>
            <FormField
              label="Delivery note / reference"
              className="@min-[32rem]:col-span-2 @min-[60rem]:col-span-1"
            >
              {(c) => (
                <Input
                  {...c}
                  maxLength={100}
                  value={form.reference}
                  onChange={(e) => set({ reference: e.target.value })}
                />
              )}
            </FormField>
          </fieldset>
          <div className="col-span-full flex min-w-0 flex-wrap items-end gap-2 @min-[60rem]:col-span-3">
            <fieldset disabled={readOnly} className="flex min-w-0 flex-[1_1_14rem] items-end gap-1">
              <FormField label="Scan or enter product" className="min-w-0 flex-1">
                {(control) => (
                  <div className="relative">
                    <ScanLine
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-2.5 left-2.5 size-4 text-muted-foreground"
                    />
                    <Input
                      {...control}
                      ref={scanRef}
                      autoFocus
                      autoComplete="off"
                      className="pl-8"
                      placeholder={
                        index.isPending
                          ? 'Loading products…'
                          : 'Barcode or SKU, Enter · F1 to search by name'
                      }
                      aria-keyshortcuts="F1"
                      value={scan}
                      maxLength={100}
                      onChange={(e) => setScan(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitScan();
                        }
                      }}
                    />
                  </div>
                )}
              </FormField>

              <Button
                variant="outline"
                size="icon"
                title="New product"
                aria-label="New product"
                onClick={() => void navigate({ to: '/catalog/products/new' })}
              >
                <Plus aria-hidden="true" />
              </Button>
            </fieldset>
            <GrnBarcodePrint
              lines={form.lines}
              currency={session?.activeOrganization?.baseCurrency ?? ''}
              minorUnits={minorUnits}
            />
          </div>
          <fieldset
            disabled={readOnly}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
          >
            <FormField label="Disc % all rows">
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  className="text-right"
                  placeholder="e.g. 5"
                  maxLength={6}
                  value={bulkDisc}
                  onChange={(e) => setBulkDisc(e.target.value.replace(/[^\d.]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyBulkDiscount();
                  }}
                />
              )}
            </FormField>
            <Button
              variant="outline"
              disabled={!form.lines.length || !isDec(bulkDisc) || D(bulkDisc).gt(100)}
              aria-label="Apply discount to all rows"
              onClick={applyBulkDiscount}
            >
              Apply
            </Button>
          </fieldset>
          <fieldset
            disabled={readOnly}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
          >
            <FormField label="Tax % all rows">
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  className="text-right"
                  placeholder="e.g. 18"
                  maxLength={6}
                  value={bulkTax}
                  onChange={(e) => setBulkTax(e.target.value.replace(/[^\d.]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyBulkTax();
                  }}
                />
              )}
            </FormField>
            <Button
              variant="outline"
              disabled={!form.lines.length || !isDec(bulkTax)}
              aria-label="Apply tax to all rows"
              onClick={applyBulkTax}
            >
              Apply
            </Button>
          </fieldset>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {/* Keeps the totals and buttons at the bottom while there are no rows yet. */}
      {!form.lines.length && <div className="flex-1" />}
      {form.lines.length > 0 && (
        <fieldset
          disabled={readOnly}
          className="scrollbar-brand min-h-0 min-w-0 flex-1 overflow-auto rounded-md border bg-card"
        >
          <table aria-label="GRN lines" className="data-grid w-full min-w-[900px] text-sm">
            <thead className="sticky top-0 z-10 bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="w-10 px-2 py-2 text-right">#</th>
                <th className="px-2 py-2">SKU</th>
                <th className="px-2 py-2">Product</th>
                {form.purchaseOrderId && <th className="w-24 px-2 py-2 text-right">On order</th>}
                <th className="w-24 px-2 py-2 text-right">Qty</th>
                <th className="w-28 px-2 py-2 text-right">Unit price</th>
                <th className="px-2 py-2 text-right">Amount</th>
                {cols.discount && (
                  <>
                    <th className="w-20 border-l px-2 py-2 text-right">Disc %</th>
                    <th className="w-24 px-2 py-2 text-right">Disc / unit</th>
                    <th className="px-2 py-2 text-right">Disc total</th>
                  </>
                )}
                {cols.tax && (
                  <>
                    <th className="w-20 border-l px-2 py-2 text-right">Tax %</th>
                    <th className="w-24 px-2 py-2 text-right">Tax / unit</th>
                    <th className="w-28 px-2 py-2 text-right">Tax total</th>
                  </>
                )}
                {cols.lots && (
                  <>
                    <th className="w-32 border-l px-2 py-2">Lot</th>
                    <th className="w-36 px-2 py-2">Expiry</th>
                  </>
                )}
                <th className="border-l px-2 py-2 text-right">Total</th>
                <th className="w-10 px-1 py-2">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {form.lines.map((l, i) => {
                const amount = lineAmount(l);
                const disc = lineDiscount(l);
                const net = amount.minus(disc);
                const bad = !lineValid(l);
                const cell =
                  'h-8 w-full rounded-md border bg-background px-2 text-right tabular-nums';
                return (
                  <tr key={l.key} className={cn('border-t', bad && 'bg-destructive/5')}>
                    <td className="px-2 py-1 text-right text-muted-foreground">{i + 1}</td>
                    <td className="whitespace-nowrap px-2 py-1 font-mono text-xs">{l.sku}</td>
                    <td className="min-w-56 px-2 py-1 font-medium">{l.name}</td>
                    {form.purchaseOrderId && (
                      <td
                        className={cn(
                          'px-2 py-1 text-right tabular-nums text-muted-foreground',
                          l.onOrder &&
                            D(l.quantity).gt(D(l.onOrder)) &&
                            'font-medium text-amber-600',
                        )}
                        title={
                          l.onOrder && D(l.quantity).gt(D(l.onOrder))
                            ? 'More than ordered'
                            : undefined
                        }
                      >
                        {l.onOrder ?? '—'}
                      </td>
                    )}
                    <td className="px-2 py-1">
                      <input
                        aria-label={`Quantity ${l.sku}`}
                        inputMode="decimal"
                        className={cell}
                        value={l.quantity}
                        maxLength={20}
                        onChange={(e) =>
                          editLine(l.key, (x) => ({
                            ...x,
                            quantity: e.target.value.replace(/[^\d.]/g, ''),
                          }))
                        }
                      />
                    </td>
                    <td className="px-2 py-1">
                      <input
                        aria-label={`Unit price ${l.sku}`}
                        inputMode="decimal"
                        className={cn(cell, l.unitPrice === '' && 'border-destructive')}
                        value={l.unitPrice}
                        maxLength={21}
                        onChange={(e) =>
                          editLine(l.key, (x) =>
                            withDiscPct(
                              { ...x, unitPrice: e.target.value.replace(/[^\d.]/g, '') },
                              x.discPct,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{money(amount)}</td>
                    {cols.discount && (
                      <>
                        <td className="border-l px-2 py-1">
                          <input
                            aria-label={`Discount percent ${l.sku}`}
                            inputMode="decimal"
                            className={cell}
                            value={l.discPct}
                            maxLength={6}
                            onChange={(e) =>
                              editLine(l.key, (x) =>
                                withDiscPct(x, e.target.value.replace(/[^\d.]/g, '')),
                              )
                            }
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            aria-label={`Discount per unit ${l.sku}`}
                            inputMode="decimal"
                            className={cell}
                            value={l.discUnit}
                            maxLength={21}
                            onChange={(e) =>
                              editLine(l.key, (x) =>
                                withDiscUnit(x, e.target.value.replace(/[^\d.]/g, '')),
                              )
                            }
                          />
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{money(disc)}</td>
                      </>
                    )}
                    {cols.tax && (
                      <>
                        <td className="border-l px-2 py-1">
                          <input
                            aria-label={`Tax percent ${l.sku}`}
                            inputMode="decimal"
                            className={cell}
                            value={l.taxPct ?? ''}
                            maxLength={6}
                            onChange={(e) =>
                              setTax(l.key, 'taxPct', e.target.value.replace(/[^\d.]/g, ''))
                            }
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            aria-label={`Tax per unit ${l.sku}`}
                            inputMode="decimal"
                            className={cell}
                            value={l.taxUnit ?? ''}
                            maxLength={21}
                            onChange={(e) =>
                              setTax(l.key, 'taxUnit', e.target.value.replace(/[^\d.]/g, ''))
                            }
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            aria-label={`Tax total ${l.sku}`}
                            inputMode="decimal"
                            className={cell}
                            value={l.taxTotal ?? ''}
                            maxLength={21}
                            onChange={(e) =>
                              setTax(l.key, 'taxTotal', e.target.value.replace(/[^\d.]/g, ''))
                            }
                          />
                        </td>
                      </>
                    )}
                    {cols.lots && (
                      <>
                        <td className="border-l px-2 py-1">
                          <input
                            aria-label={`Lot ${l.sku}`}
                            className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                            value={l.lotNumber}
                            maxLength={64}
                            onChange={(e) =>
                              setLine(l.key, (x) => ({ ...x, lotNumber: e.target.value }))
                            }
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="date"
                            aria-label={`Expiry ${l.sku}`}
                            className="h-8 w-full rounded-md border bg-background px-1 text-xs"
                            value={l.expiryDate}
                            onChange={(e) =>
                              setLine(l.key, (x) => ({ ...x, expiryDate: e.target.value }))
                            }
                          />
                        </td>
                      </>
                    )}
                    <td className="border-l px-2 py-1 text-right font-medium tabular-nums">
                      {money(net.plus(lineTax(l)))}
                    </td>
                    <td className="px-1 py-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Remove ${l.sku}`}
                        onClick={() =>
                          editForm((f) => ({ ...f, lines: f.lines.filter((x) => x.key !== l.key) }))
                        }
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </fieldset>
      )}

      <div className="mt-3 flex shrink-0 flex-wrap justify-end gap-x-6 gap-y-1 text-sm tabular-nums">
        <span>Amount {money(totals.amount)}</span>
        <span>Discount −{money(totals.discount)}</span>
        <span>Net {money(totals.amount.minus(totals.discount))}</span>
        <span>Tax {money(totals.tax)}</span>
        <strong>Total {money(totals.amount.minus(totals.discount).plus(totals.tax))}</strong>
      </div>

      {canReceive && (
        <div
          role="toolbar"
          aria-label="GRN actions"
          className="-mx-4 mt-3 flex shrink-0 flex-wrap items-center gap-2 border-t bg-card/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6"
        >
          <Button
            variant="outline"
            disabled={busy}
            onClick={reset}
            aria-keyshortcuts="Control+N Alt+N"
          >
            <FilePlus aria-hidden="true" /> New
          </Button>
          <Button disabled={busy || !ready || !isNew} onClick={save} aria-keyshortcuts="Control+S">
            <Save aria-hidden="true" /> Create
          </Button>
          <Button disabled={busy || !ready || isNew} onClick={save} aria-keyshortcuts="Control+U">
            <Pencil aria-hidden="true" /> Update
          </Button>
          <Button
            variant="outline"
            disabled={busy || !ready}
            onClick={hold}
            aria-keyshortcuts="Alt+H"
          >
            <Pause aria-hidden="true" /> Hold
          </Button>
          <Button
            variant="destructive"
            disabled={busy || readOnly || (!form.docId && !form.lines.length)}
            onClick={() => setConfirmDelete(true)}
            aria-keyshortcuts="Control+D"
          >
            <Trash2 aria-hidden="true" /> Delete
          </Button>
          <span className="hidden min-w-0 grow basis-0 truncate text-right text-xs text-muted-foreground lg:block">
            Enter: add scanned product · F1: search · Ctrl+S create · Ctrl+U update · Alt+H hold ·
            Ctrl+D delete · Alt+N new
          </span>
          <Button className="ml-auto lg:ml-0" disabled={busy || !ready} onClick={post}>
            <Send aria-hidden="true" /> {busy ? 'Working…' : 'Post GRN'}
          </Button>
        </div>
      )}

      {lookup !== null && (
        <ProductLookupDialog
          mode="products"
          title="Add products to the GRN"
          initialQuery={lookup}
          actionLabel="Add"
          showUnit={false}
          onClose={() => {
            setLookup(null);
            setScan('');
            requestAnimationFrame(() => scanRef.current?.focus());
          }}
          onPickMany={(entries) => addProducts(entries.map((entry) => ({ entry, unitId: null })))}
        />
      )}

      <ConfirmDialog
        open={pendingOpen !== null}
        onOpenChange={(o) => !o && setPendingOpen(null)}
        title="Replace the unsaved GRN?"
        description="Opening another receipt will discard the edits on this form."
        confirmLabel="Open GRN"
        onConfirm={() => {
          if (pendingOpen) open(pendingOpen);
          setPendingOpen(null);
        }}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={form.docId ? 'Delete this draft GRN?' : 'Clear this GRN?'}
        description={
          form.docId
            ? 'The draft is cancelled and kept in history; no stock is affected.'
            : 'All lines on screen are removed.'
        }
        confirmLabel={form.docId ? 'Delete draft' : 'Clear'}
        destructive
        onConfirm={remove}
      />

      <Dialog open={poOpen} onOpenChange={setPoOpen}>
        <DialogContent title="Load a purchase order" className="max-w-2xl">
          {approvedPos.isPending || partialPos.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : approvedPos.isError || partialPos.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {problemMessage(approvedPos.error ?? partialPos.error)}
            </p>
          ) : !openPos.length ? (
            <p className="text-sm text-muted-foreground">
              No approved purchase orders waiting for stock. Create and approve one under Purchase
              orders.
            </p>
          ) : (
            <ul className="scrollbar-brand max-h-[60vh] divide-y overflow-auto rounded-md border">
              {openPos.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    disabled={busy}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => loadPo(d.id)}
                  >
                    <span className="font-mono text-xs">{d.documentNumber}</span>
                    <span className="font-medium">{d.vendorName}</span>
                    <span className="text-muted-foreground">{d.businessDate}</span>
                    {d.reference && <span className="text-muted-foreground">· {d.reference}</span>}
                    {d.status === 'PARTIALLY_RECEIVED' && (
                      <span className="rounded bg-muted px-1.5 text-xs">Part received</span>
                    )}
                    <span className="ml-auto tabular-nums">
                      {d.total ? formatAmount(d.total) : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={heldOpen} onOpenChange={setHeldOpen}>
        <DialogContent title="Held and draft GRNs" className="max-w-2xl">
          {held.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : held.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {problemMessage(held.error)}
            </p>
          ) : !held.data.items.length ? (
            <p className="text-sm text-muted-foreground">No held GRNs.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {held.data.items.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => open(d.id)}
                  >
                    <span className="font-mono text-xs">{d.documentNumber}</span>
                    <span className="font-medium">{d.vendorName}</span>
                    <span className="text-muted-foreground">{d.businessDate}</span>
                    {d.reference && <span className="text-muted-foreground">· {d.reference}</span>}
                    <span className="ml-auto tabular-nums">
                      {d.total ? formatAmount(d.total) : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
