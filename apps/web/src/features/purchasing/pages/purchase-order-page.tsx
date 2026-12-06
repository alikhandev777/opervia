import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getPriceSheet,
  getPurchaseOrder,
  updatePurchaseOrder,
  useListBrands,
  useListPurchaseOrders,
  useListVendors,
  useListWarehouses,
} from '@erp/api-client';
import type { ProductLookupEntry, PurchaseOrder, SavePurchaseOrderRequest } from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  cn,
  ConfirmDialog,
  Dialog,
  DialogContent,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FilePlus, ListPlus, Pause, Save, ScanLine, Trash2, UserPlus, X } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import {
  ProductLookupDialog,
  useProductLookupIndex,
} from '../../../shared/product-lookup-dialog.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';
import { useStored } from './grn-page.tsx';
import { PurchasingNumberField } from './purchasing-number-field.tsx';

type Line = {
  key: string;
  variantId: string;
  sku: string;
  name: string;
  unitId: string | null;
  /** Blank = not ordered: rows loaded for a whole brand are only ordered once given a quantity. */
  quantity: string;
  unitPrice: string;
};
type Form = {
  docId: string | null;
  version: number | null;
  documentNumber: string | null;
  vendorId: string;
  warehouseId: string;
  businessDate: string;
  reference: string;
  lines: Line[];
};

const isDec = (v: string) => DECIMAL_STRING_PATTERN.test(v) && !v.startsWith('-');
const D = (v: string) => new ExactDecimal(isDec(v) ? v : '0');
const ordered = (l: Line) => isDec(l.quantity) && D(l.quantity).gt(0);

const emptyForm = (date: string, warehouseId = ''): Form => ({
  docId: null,
  version: null,
  documentNumber: null,
  vendorId: '',
  warehouseId,
  businessDate: date,
  reference: '',
  lines: [],
});

function fromDoc(doc: PurchaseOrder): Form {
  return {
    docId: doc.id,
    version: doc.version,
    documentNumber: doc.documentNumber,
    vendorId: doc.vendorId,
    warehouseId: doc.warehouseId,
    businessDate: doc.businessDate,
    reference: doc.reference ?? '',
    lines: doc.lines.map((l) => ({
      key: crypto.randomUUID(),
      variantId: l.variantId,
      sku: l.sku,
      name: l.description,
      unitId: l.unitId,
      quantity: new ExactDecimal(l.orderedQuantity).toFixed(),
      unitPrice: new ExactDecimal(l.unitPrice).toFixed(),
    })),
  };
}

/**
 * Purchase order entry: vendor, order name and date, then products from a whole brand, a scan or
 * the F1 search, each with a quantity and cost. Saving approves the order, so the GRN operator can
 * load it with "Load PO" when the stock arrives. Hold keeps it as an unapproved draft.
 */
export function PurchaseOrderPage() {
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canManage = useCan('purchasing.order.manage');
  const canApprove = useCan('purchasing.order.approve');
  const minorUnits = session?.activeOrganization?.currencyMinorUnits ?? 2;
  const scope =
    session?.activeOrganization?.id && session.user.id
      ? `${session.activeOrganization.id}.${session.user.id}`
      : '';
  const today = todayIn(session?.activeOrganization?.timezone);

  const [form, setForm] = useStored<Form>(scope && `erp.purchasing.po-form.${scope}`, () =>
    emptyForm(today),
  );
  const [brandId, setBrandId] = useState('');
  const [scan, setScan] = useState('');
  const [lookup, setLookup] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [heldOpen, setHeldOpen] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const vendors = useListVendors({ status: 'ACTIVE', pageSize: 200 });
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const brands = useListBrands({ status: 'ACTIVE', pageSize: 200 });
  const index = useProductLookupIndex();
  const held = useListPurchaseOrders(
    { status: 'DRAFT', pageSize: 50 },
    { query: { enabled: heldOpen } },
  );

  // With a single warehouse there is nothing to choose.
  const onlyWarehouse = warehouses.data?.items.length === 1 ? warehouses.data.items[0]!.id : '';
  useEffect(() => {
    if (onlyWarehouse && !form.warehouseId) setForm((f) => ({ ...f, warehouseId: onlyWarehouse }));
  }, [onlyWarehouse, form.warehouseId, setForm]);

  const codes = useMemo(() => {
    const map = new Map<string, ProductLookupEntry>();
    for (const entry of index.data?.items ?? []) {
      map.set(entry.sku.toLowerCase(), entry);
      for (const b of entry.barcodes) map.set(b.barcode.toLowerCase(), entry);
    }
    return map;
  }, [index.data]);

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const setLine = (key: string, patch: Partial<Line>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

  /** Adds products (skipping ones already listed, or adding 1 to them when `bump`). */
  function addLines(
    items: { variantId: string; sku: string; name: string; cost: string | null }[],
    quantity: string,
    bump: boolean,
  ) {
    setForm((f) => {
      const lines = [...f.lines];
      for (const it of items) {
        const at = lines.findIndex((l) => l.variantId === it.variantId);
        if (at >= 0) {
          if (bump)
            lines[at] = { ...lines[at]!, quantity: D(lines[at]!.quantity).plus(1).toFixed() };
          continue;
        }
        lines.push({
          key: crypto.randomUUID(),
          variantId: it.variantId,
          sku: it.sku,
          name: it.name,
          unitId: null,
          quantity,
          unitPrice: it.cost ? new ExactDecimal(it.cost).toFixed() : '',
        });
      }
      return { ...f, lines };
    });
  }

  /** Products from search or scan: prefill the cost price where the user may see it. */
  async function addProducts(entries: ProductLookupEntry[], bump: boolean) {
    const stock = entries.filter((e) => e.productType === 'STOCK');
    if (stock.length < entries.length)
      toast.warning('Service products are not ordered into stock and were skipped.');
    let cost = new Map<string, string | null>();
    try {
      const fresh = stock.filter((e) => !form.lines.some((l) => l.variantId === e.variantId));
      if (fresh.length) {
        const sheet = await getPriceSheet({
          variantIds: fresh
            .slice(0, 1000)
            .map((e) => e.variantId)
            .join(','),
        });
        cost = new Map(sheet.items.map((r) => [r.variantId, r.referenceCost]));
      }
    } catch {
      // Prices stay blank for the user to enter.
    }
    addLines(
      stock.map((e) => ({
        variantId: e.variantId,
        sku: e.sku,
        name: e.productName,
        cost: cost.get(e.variantId) ?? null,
      })),
      '1',
      bump,
    );
  }

  const loadBrand = () =>
    void run(async () => {
      const sheet = await getPriceSheet({ brandId });
      if (!sheet.items.length) throw new Error('This brand has no active products.');
      addLines(
        sheet.items.map((r) => ({
          variantId: r.variantId,
          sku: r.sku,
          name:
            r.variantName && r.variantName !== r.productName
              ? `${r.productName} — ${r.variantName}`
              : r.productName,
          cost: r.referenceCost,
        })),
        '',
        false,
      );
      toast.success(`${sheet.items.length} products loaded — enter the quantities to order.`);
    }, false);

  function submitScan() {
    const code = scan.trim();
    if (!code) return setLookup('');
    const hit = codes.get(code.toLowerCase());
    if (hit) {
      void addProducts([hit], true);
      setScan('');
    } else setLookup(code);
  }

  // --- Totals and saving -------------------------------------------------------------------------
  const used = form.lines.filter(ordered);
  const total = used.reduce(
    (t, l) => t.plus(D(l.quantity).times(D(l.unitPrice))),
    new ExactDecimal(0),
  );
  const ready =
    canManage &&
    !!form.vendorId &&
    !!form.warehouseId &&
    !!form.businessDate &&
    used.length > 0 &&
    used.every((l) => isDec(l.unitPrice)) &&
    form.lines.every((l) => l.quantity === '' || isDec(l.quantity));
  const isNew = !form.docId;

  function payload(): SavePurchaseOrderRequest {
    return {
      vendorId: form.vendorId,
      warehouseId: form.warehouseId,
      businessDate: form.businessDate,
      reference: form.reference.trim() || null,
      lines: used.map((l) => ({
        variantId: l.variantId,
        unitId: l.unitId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discount: '0',
      })),
    };
  }

  async function persist(): Promise<PurchaseOrder> {
    return form.docId && form.version !== null
      ? updatePurchaseOrder(form.docId, { ...payload(), version: form.version })
      : createPurchaseOrder(payload());
  }

  async function run(work: () => Promise<void>, refresh = true) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      if (refresh) await invalidatePaths(queryClient, ['/purchase-orders', '/purchasing/next-number']);
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const reset = () => {
    setForm(emptyForm(today, onlyWarehouse));
    setScan('');
    setError('');
    requestAnimationFrame(() => scanRef.current?.focus());
  };
  /** Save = approve, so the order shows in the GRN's "Load PO" straight away. */
  const save = () => {
    if (ready)
      void run(async () => {
        const draft = await persist();
        if (!canApprove) {
          setForm((f) => ({ ...f, docId: draft.id, version: draft.version }));
          toast.warning(
            'Saved as a draft: you may not approve purchase orders, so ask an approver.',
          );
          return;
        }
        const po = await approvePurchaseOrder(draft.id, { version: draft.version });
        toast.success(`Purchase order ${po.documentNumber} saved — the GRN can load it now.`);
        reset();
      });
  };
  const hold = () => {
    if (ready)
      void run(async () => {
        const held = await persist();
        toast.success(
          `Purchase order ${held.documentNumber ?? ''} held as a draft — reopen it from “Held POs”.`,
        );
        reset();
      });
  };
  const remove = () =>
    void run(async () => {
      if (form.docId && form.version !== null)
        await cancelPurchaseOrder(form.docId, { version: form.version });
      toast.success(form.docId ? 'Draft purchase order deleted' : 'Purchase order cleared');
      setConfirmDelete(false);
      reset();
    });
  const open = (id: string) =>
    void run(async () => {
      setForm(fromDoc(await getPurchaseOrder(id)));
      setHeldOpen(false);
    }, false);

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const k = e.code;
    if (e.key === 'F1') {
      e.preventDefault();
      setLookup(scan.trim());
    } else if (ctrl && k === 'KeyS') {
      e.preventDefault();
      save();
    } else if (ctrl && k === 'KeyD') {
      e.preventDefault();
      if (form.lines.length || form.docId) setConfirmDelete(true);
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

  const money = (d: ExactDecimal) => formatAmount(d.toFixed(minorUnits));

  if (!canManage)
    return (
      <PageContainer>
        <PageHeader
          title="Purchase order"
          description="You need purchase order access to enter purchase orders."
        />
      </PageContainer>
    );

  return (
    <PageContainer className="flex min-h-full flex-col pt-4 pb-0 md:h-full md:min-h-0 md:overflow-hidden">
      <PageHeader
        title={isNew ? 'New purchase order' : `Draft purchase order ${form.documentNumber ?? ''}`}
        actions={
          <Button variant="outline" onClick={() => setHeldOpen(true)}>
            <Pause aria-hidden="true" /> Held POs
          </Button>
        }
      />

      <Card className="mb-3 shrink-0">
        <CardContent className="grid gap-3 py-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_9rem_10rem_minmax(0,1fr)]">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <FormField label="Vendor">
                {(c) => (
                  <NativeSelect
                    {...c}
                    required
                    value={form.vendorId}
                    onChange={(e) => set({ vendorId: e.target.value })}
                  >
                    <option value="">Select vendor</option>
                    {vendors.data?.items.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.code})
                      </option>
                    ))}
                  </NativeSelect>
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
          <FormField label="PO name / reference">
            {(c) => (
              <Input
                {...c}
                maxLength={100}
                placeholder="e.g. CeraVe weekly order"
                value={form.reference}
                onChange={(e) => set({ reference: e.target.value })}
              />
            )}
          </FormField>
          <PurchasingNumberField
            documentType="PURCHASE_ORDER"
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
          <FormField label="Deliver to warehouse">
            {(c) => (
              <NativeSelect
                {...c}
                required
                value={form.warehouseId}
                onChange={(e) => set({ warehouseId: e.target.value })}
              >
                <option value="">Select warehouse</option>
                {warehouses.data?.items.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>

          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <FormField label="Brand">
                {(c) => (
                  <NativeSelect {...c} value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                    <option value="">Choose a brand</option>
                    {brands.data?.items.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
            </div>
            <Button variant="outline" disabled={!brandId || busy} onClick={loadBrand}>
              <ListPlus aria-hidden="true" /> Load brand
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2 lg:col-span-4">
            <div className="relative min-w-60 flex-1">
              <label htmlFor="po-scan" className="mb-1 block text-sm font-medium">
                Scan or enter product
              </label>
              <ScanLine
                aria-hidden="true"
                className="pointer-events-none absolute bottom-2.5 left-2.5 size-4 text-muted-foreground"
              />
              <Input
                id="po-scan"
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
            <Button variant="outline" onClick={() => setLookup(scan.trim())}>
              Search (F1)
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {!form.lines.length && <div className="flex-1" />}
      {form.lines.length > 0 && (
        <div className="scrollbar-brand min-h-0 flex-1 overflow-auto rounded-md border bg-card">
          <table
            aria-label="Purchase order lines"
            className="data-grid w-full min-w-[700px] text-sm"
          >
            <thead className="sticky top-0 z-10 bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="w-10 px-2 py-2 text-right">#</th>
                <th className="px-2 py-2">SKU</th>
                <th className="px-2 py-2">Product</th>
                <th className="w-28 px-2 py-2 text-right">Qty</th>
                <th className="w-32 px-2 py-2 text-right">Unit cost</th>
                <th className="w-32 px-2 py-2 text-right">Amount</th>
                <th className="w-10 px-1 py-2">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {form.lines.map((l, i) => {
                const cell =
                  'h-8 w-full rounded-md border bg-background px-2 text-right tabular-nums';
                return (
                  <tr
                    key={l.key}
                    className={cn('border-t', !ordered(l) && 'text-muted-foreground')}
                  >
                    <td className="px-2 py-1 text-right">{i + 1}</td>
                    <td className="whitespace-nowrap px-2 py-1 font-mono text-xs">{l.sku}</td>
                    <td className="min-w-56 px-2 py-1 font-medium">{l.name}</td>
                    <td className="px-2 py-1">
                      <input
                        aria-label={`Quantity ${l.sku}`}
                        inputMode="decimal"
                        className={cell}
                        placeholder="0"
                        value={l.quantity}
                        maxLength={20}
                        onChange={(e) =>
                          setLine(l.key, { quantity: e.target.value.replace(/[^\d.]/g, '') })
                        }
                      />
                    </td>
                    <td className="px-2 py-1">
                      <input
                        aria-label={`Unit cost ${l.sku}`}
                        inputMode="decimal"
                        className={cell}
                        value={l.unitPrice}
                        maxLength={21}
                        onChange={(e) =>
                          setLine(l.key, { unitPrice: e.target.value.replace(/[^\d.]/g, '') })
                        }
                      />
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {ordered(l) ? money(D(l.quantity).times(D(l.unitPrice))) : '—'}
                    </td>
                    <td className="px-1 py-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Remove ${l.sku}`}
                        onClick={() =>
                          setForm((f) => ({ ...f, lines: f.lines.filter((x) => x.key !== l.key) }))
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
        </div>
      )}

      <div className="mt-3 flex shrink-0 flex-wrap justify-end gap-x-6 gap-y-1 text-sm tabular-nums">
        <span>
          {used.length} of {form.lines.length} products ordered
        </span>
        <strong>Total {money(total)}</strong>
      </div>

      <div
        role="toolbar"
        aria-label="Purchase order actions"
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
          disabled={busy || (!form.docId && !form.lines.length)}
          onClick={() => setConfirmDelete(true)}
          aria-keyshortcuts="Control+D"
        >
          <Trash2 aria-hidden="true" /> Delete
        </Button>
        <span className="hidden min-w-0 grow basis-0 truncate text-right text-xs text-muted-foreground lg:block">
          Enter: add scanned product · F1: search · Ctrl+S save · Alt+H hold · Ctrl+D delete · Alt+N
          new
        </span>
        <Button
          className="ml-auto lg:ml-0"
          disabled={busy || !ready}
          onClick={save}
          aria-keyshortcuts="Control+S"
        >
          <Save aria-hidden="true" /> {busy ? 'Working…' : 'Save PO'}
        </Button>
      </div>

      {lookup !== null && (
        <ProductLookupDialog
          mode="products"
          title="Add products to the purchase order"
          initialQuery={lookup}
          actionLabel="Add"
          showUnit={false}
          onClose={() => {
            setLookup(null);
            setScan('');
            requestAnimationFrame(() => scanRef.current?.focus());
          }}
          onPickMany={(entries) => void addProducts(entries, false)}
        />
      )}

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={form.docId ? 'Delete this draft purchase order?' : 'Clear this purchase order?'}
        description={
          form.docId
            ? 'The draft is cancelled and kept in history.'
            : 'All lines on screen are removed.'
        }
        confirmLabel={form.docId ? 'Delete draft' : 'Clear'}
        destructive
        onConfirm={remove}
      />

      <Dialog open={heldOpen} onOpenChange={setHeldOpen}>
        <DialogContent title="Held purchase orders" className="max-w-2xl">
          {held.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : held.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {problemMessage(held.error)}
            </p>
          ) : !held.data.items.length ? (
            <p className="text-sm text-muted-foreground">No held purchase orders.</p>
          ) : (
            <ul className="scrollbar-brand max-h-[60vh] divide-y overflow-auto rounded-md border">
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
