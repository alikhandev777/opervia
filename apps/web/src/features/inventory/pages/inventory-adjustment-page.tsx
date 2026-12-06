import {
  createStockAdjustment,
  getPriceSheet,
  listInventoryItems,
  postStockAdjustment,
  useListBrands,
  useListWarehouses,
} from '@erp/api-client';
import type { InventoryItem, ProductLookupEntry } from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import { Button, Card, CardContent, cn, FormField, Input, NativeSelect, PageContainer, PageHeader, toast } from '@erp/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ListPlus, Minus, Plus, Search, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { ProductLookupDialog } from '../../../shared/product-lookup-dialog.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

type Direction = 'ADD' | 'SUBTRACT';
type Row = {
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  direction: Direction;
  quantity: string;
  lotNumber: string;
  expiryDate: string;
};

const PAGE_SIZE = 100;
/** Most lines one stock adjustment document holds (contract limit). */
const DOC_LINES = 500;
const STOCK_PAGE = 200;

const validQty = (v: string) => DECIMAL_STRING_PATTERN.test(v) && !v.startsWith('-') && !new ExactDecimal(v).isZero();
const signed = (r: Row) => (r.direction === 'SUBTRACT' ? `-${r.quantity}` : r.quantity);

/** Every stock row of one warehouse, loaded once per warehouse and refreshed after posting. */
function useWarehouseStock(warehouseId: string, enabled: boolean) {
  return useQuery({
    // Starts with '/inventory' so invalidatePaths(['/inventory']) refreshes it.
    queryKey: ['/inventory-items/all', warehouseId],
    enabled: enabled && !!warehouseId,
    staleTime: 60_000,
    queryFn: async () => {
      const items = new Map<string, InventoryItem>();
      for (let page = 1; page <= 500; page++) {
        const result = await listInventoryItems({ warehouseId, page, pageSize: STOCK_PAGE });
        for (const item of result.items) if (item.warehouseId === warehouseId) items.set(item.variantId, item);
        if (result.items.length < STOCK_PAGE || page * STOCK_PAGE >= result.total) break;
      }
      return items;
    },
  });
}

/**
 * Inventory adjustment: choose a warehouse, load a whole brand and/or pick products, set how much
 * to add or subtract per product, then save it as a stock
 * adjustment document — as a draft, or posted straight away (stock movements and journal).
 */
export function InventoryAdjustmentPage() {
  const session = useSession();
  const canAdjust = useCan('inventory.adjust');
  const canPost = useCan('inventory.adjust.post');
  const canReadStock = useCan('inventory.read');
  const queryClient = useQueryClient();
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const brands = useListBrands({ status: 'ACTIVE', pageSize: 200 });

  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(() => todayIn(session?.activeOrganization?.timezone));
  const [reason, setReason] = useState('Stock adjustment');
  const [brandId, setBrandId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [picking, setPicking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);

  const stock = useWarehouseStock(warehouseId, canReadStock);
  const onHand = (variantId: string) => stock.data?.get(variantId);

  function addRows(items: { variantId: string; sku: string; productName: string; variantName: string }[]) {
    setRows((current) => {
      const known = new Set(current.map((r) => r.variantId));
      const fresh = items
        .filter((i) => !known.has(i.variantId))
        .map((i) => ({ ...i, direction: 'ADD' as Direction, quantity: '', lotNumber: '', expiryDate: '' }));
      return [...current, ...fresh];
    });
  }

  async function addBrand() {
    if (!brandId) return;
    setLoading(true);
    setError('');
    try {
      const sheet = await getPriceSheet({ brandId });
      addRows(sheet.items);
      const name = brands.data?.items.find((b) => b.id === brandId)?.name ?? 'the brand';
      toast.success(`${sheet.items.length} product${sheet.items.length === 1 ? '' : 's'} of ${name} in the list`);
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setLoading(false);
    }
  }

  function addPicked(entries: ProductLookupEntry[]) {
    addRows(
      entries
        .filter((e) => e.productType === 'STOCK')
        .map((e) => ({ variantId: e.variantId, sku: e.sku, productName: e.productName, variantName: e.variantName })),
    );
    const services = entries.filter((e) => e.productType !== 'STOCK').length;
    if (services) toast.warning(`${services} service product${services === 1 ? '' : 's'} skipped: they hold no stock.`);
  }

  const update = (variantId: string, patch: Partial<Row>) =>
    setRows((current) => current.map((r) => (r.variantId === variantId ? { ...r, ...patch } : r)));
  const lines = rows.filter((r) => r.quantity !== '');
  const invalid = lines.filter((r) => !validQty(r.quantity)).length;
  const ready = !!warehouseId && !!date && !!reason.trim() && lines.length > 0 && invalid === 0;
  const totals = lines.reduce(
    (t, r) => (validQty(r.quantity) ? (r.direction === 'ADD' ? { ...t, add: t.add.plus(r.quantity) } : { ...t, sub: t.sub.plus(r.quantity) }) : t),
    { add: new ExactDecimal(0), sub: new ExactDecimal(0) },
  );

  async function save(post: boolean) {
    if (!ready || saving) return;
    setSaving(true);
    setError('');
    const numbers: string[] = [];
    try {
      for (let i = 0; i < lines.length; i += DOC_LINES) {
        const chunk = lines.slice(i, i + DOC_LINES);
        let doc = await createStockAdjustment({
          kind: 'ADJUSTMENT',
          warehouseId,
          businessDate: date,
          reason: reason.trim(),
          lines: chunk.map((r) => ({
            variantId: r.variantId,
            quantity: signed(r),
            unitCost: null,
            lotNumber: r.lotNumber.trim() || null,
            expiryDate: r.expiryDate || null,
          })),
        });
        if (post) doc = await postStockAdjustment(doc.id, { version: doc.version }, { 'Idempotency-Key': newIdempotencyKey() });
        numbers.push(doc.documentNumber ?? 'draft');
      }
      setRows((current) => current.map((r) => ({ ...r, quantity: '', lotNumber: '', expiryDate: '' })));
      await invalidatePaths(queryClient, ['/inventory', '/stock-adjustments', '/reports', '/journal-entries']);
      toast.success(
        post
          ? `Stock adjusted: ${numbers.join(', ')} posted.`
          : `Saved as draft ${numbers.length === 1 ? 'adjustment' : 'adjustments'}. Post ${numbers.length === 1 ? 'it' : 'them'} from Inventory → Adjustments.`,
      );
    } catch (e) {
      const done = numbers.length ? ` (${numbers.join(', ')} already ${post ? 'posted' : 'saved'})` : '';
      setError(`${problemMessage(e)}${done}`);
    } finally {
      setSaving(false);
    }
  }

  const maxPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shownPage = Math.min(page, maxPage);
  const visible = rows.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE);
  const lotColumn = visible.some((r) => onHand(r.variantId)?.trackLots);

  return (
    <PageContainer className="flex min-h-full flex-col pb-0">
      <PageHeader
        title="Inventory adjustment"
        description="Choose a warehouse, add a whole brand or pick products, enter how much to add (+) or subtract (−), then post the adjustment."
      />

      <Card className="mb-4">
        <CardContent className="grid gap-4 pt-6">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[16rem_11rem_minmax(0,1fr)]">
            <FormField label="Warehouse">
              {(c) => (
                <NativeSelect {...c} required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  <option value="">Select warehouse</option>
                  {warehouses.data?.items.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Date">
              {(c) => <Input {...c} type="date" required value={date} onChange={(e) => setDate(e.target.value)} />}
            </FormField>
            <FormField label="Reason">
              {(c) => <Input {...c} required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </FormField>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-56 flex-1 gap-1 text-sm font-medium sm:max-w-72">
              Brand
              <NativeSelect aria-label="Brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                <option value="">Choose a brand</option>
                {brands.data?.items.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button variant="outline" disabled={!brandId || loading} onClick={() => void addBrand()}>
              <ListPlus aria-hidden="true" /> {loading ? 'Loading…' : 'Add brand products'}
            </Button>
            <Button variant="outline" onClick={() => setPicking(true)}>
              <Search aria-hidden="true" /> Pick products
            </Button>
            <Button variant="ghost" disabled={!rows.length || saving} onClick={() => setRows([])}>
              <Trash2 aria-hidden="true" /> Clear list
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table aria-label="Adjustment lines" className="data-grid w-full min-w-[860px] text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2 text-right">In stock</th>
                <th className="w-32 px-3 py-2">Add / subtract</th>
                <th className="w-32 px-3 py-2">Quantity</th>
                {lotColumn && <th className="w-56 px-3 py-2">Lot / expiry</th>}
                <th className="px-3 py-2 text-right">After</th>
                <th className="w-10 px-2 py-2">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const item = onHand(r.variantId);
                const current = canReadStock && warehouseId ? (stock.isPending ? null : (item?.quantity ?? '0')) : null;
                const after = current !== null && validQty(r.quantity) ? new ExactDecimal(current).plus(signed(r)) : null;
                const bad = r.quantity !== '' && !validQty(r.quantity);
                return (
                  <tr key={r.variantId} className={cn('border-t', validQty(r.quantity) && 'bg-primary/5')}>
                    <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{r.sku}</td>
                    <td className="px-3 py-1.5">
                      <p className="font-medium">{r.productName}</p>
                      {r.variantName !== r.productName && <p className="text-xs text-muted-foreground">{r.variantName}</p>}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {!warehouseId ? '—' : current === null ? (canReadStock ? '…' : 'Restricted') : formatAmount(current)}
                    </td>
                    <td className="px-3 py-1.5">
                      <DirectionToggle value={r.direction} onChange={(d) => update(r.variantId, { direction: d })} label={`Add or subtract ${r.sku}`} />
                    </td>
                    <td className="px-3 py-1.5">
                      <input
                        aria-label={`Quantity ${r.sku}`}
                        aria-invalid={bad || undefined}
                        inputMode="decimal"
                        className={cn(
                          'h-8 w-full rounded-md border bg-background px-2 text-right tabular-nums',
                          bad && 'border-destructive',
                        )}
                        value={r.quantity}
                        maxLength={20}
                        onChange={(e) => update(r.variantId, { quantity: e.target.value.replace(/[^\d.]/g, '') })}
                      />
                    </td>
                    {lotColumn && (
                      <td className="px-3 py-1.5">
                        {item?.trackLots && (
                          <div className="flex gap-1">
                            <input
                              aria-label={`Lot number ${r.sku}`}
                              placeholder={r.direction === 'ADD' ? 'Lot (required)' : 'Lot (optional)'}
                              className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
                              value={r.lotNumber}
                              maxLength={60}
                              onChange={(e) => update(r.variantId, { lotNumber: e.target.value })}
                            />
                            {r.direction === 'ADD' && (
                              <input
                                type="date"
                                aria-label={`Expiry date ${r.sku}`}
                                className="h-8 w-32 rounded-md border bg-background px-1 text-xs"
                                value={r.expiryDate}
                                onChange={(e) => update(r.variantId, { expiryDate: e.target.value })}
                              />
                            )}
                          </div>
                        )}
                      </td>
                    )}
                    <td
                      className={cn(
                        'px-3 py-1.5 text-right font-medium tabular-nums',
                        after?.isNegative() && 'text-destructive',
                      )}
                    >
                      {after ? formatAmount(after.toFixed()) : '—'}
                    </td>
                    <td className="px-2 py-1.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Remove ${r.sku} from the list`}
                        onClick={() => setRows((cur) => cur.filter((x) => x.variantId !== r.variantId))}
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

      <div
        role="toolbar"
        aria-label="Adjustment actions"
        className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-wrap items-center gap-2 border-t bg-card/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6"
      >
        <span className="text-sm">
          {rows.length} product{rows.length === 1 ? '' : 's'} · <strong>{lines.length} to adjust</strong>
          {lines.length > 0 && (
            <>
              {' '}
              · <span className="text-primary">+{formatAmount(totals.add.toFixed())}</span> /{' '}
              <span className="text-destructive">−{formatAmount(totals.sub.toFixed())}</span>
            </>
          )}
          {invalid > 0 && <span className="text-destructive"> · {invalid} invalid</span>}
          {!warehouseId && lines.length > 0 && <span className="text-destructive"> · choose a warehouse</span>}
        </span>
        {maxPage > 1 && (
          <span className="flex items-center gap-1 text-sm">
            <Button size="sm" variant="outline" disabled={shownPage === 1} onClick={() => setPage(shownPage - 1)}>
              Previous
            </Button>
            page {shownPage}/{maxPage}
            <Button size="sm" variant="outline" disabled={shownPage === maxPage} onClick={() => setPage(shownPage + 1)}>
              Next
            </Button>
          </span>
        )}
        <span className="ml-auto flex gap-2">
          {canAdjust && (
            <Button variant="outline" disabled={!ready || saving} onClick={() => void save(false)}>
              Save as draft
            </Button>
          )}
          {canAdjust && canPost && (
            <Button disabled={!ready || saving} onClick={() => void save(true)}>
              {saving ? 'Posting…' : 'Post adjustment'}
            </Button>
          )}
        </span>
      </div>

      {picking && (
        <ProductLookupDialog
          mode="stock"
          title="Pick products"
          initialQuery=""
          warehouseId={warehouseId}
          actionLabel="Add"
          showUnit={false}
          onClose={() => setPicking(false)}
          onPickMany={addPicked}
        />
      )}
    </PageContainer>
  );
}

function DirectionToggle({ value, onChange, label }: { value: Direction; onChange: (d: Direction) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-8 w-fit overflow-hidden rounded-md border">
      {(['ADD', 'SUBTRACT'] as const).map((d) => (
        <button
          key={d}
          type="button"
          role="radio"
          aria-checked={value === d}
          aria-label={d === 'ADD' ? 'Add' : 'Subtract'}
          title={d === 'ADD' ? 'Add to stock' : 'Subtract from stock'}
          className={cn(
            'flex w-10 items-center justify-center',
            value === d ? (d === 'ADD' ? 'bg-primary text-primary-foreground' : 'bg-destructive text-white') : 'hover:bg-muted',
          )}
          onClick={() => onChange(d)}
        >
          {d === 'ADD' ? <Plus className="size-4" aria-hidden="true" /> : <Minus className="size-4" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
