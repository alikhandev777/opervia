import { getPriceSheet, updatePriceSheet, useListBrands } from '@erp/api-client';
import type { PriceSheetChange, PriceSheetRow, ProductLookupEntry } from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  cn,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ListPlus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { ProductLookupDialog } from '../../../shared/product-lookup-dialog.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

/** A sheet row plus what the user is typing for it. */
type WorkRow = PriceSheetRow & { checked: boolean; newRetail: string; newCost: string };
type Target = 'RETAIL' | 'COST' | 'BOTH';

const PAGE_SIZE = 100;
const SAVE_CHUNK = 1000;

const isAmount = (v: string) => DECIMAL_STRING_PATTERN.test(v) && !v.startsWith('-');
const differs = (next: string, current: string | null) =>
  isAmount(next) && (current === null || !new ExactDecimal(next).eq(current));
const dateText = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : null);

/**
 * Set retail and cost prices: build a working list (a whole brand, and/or products chosen in the
 * lookup), adjust the checked rows by an amount or a percentage, review the new prices, then
 * update them all at once. Retail prices keep their history (effective-dated records).
 */
export function PriceSheetPage() {
  const session = useSession();
  const minorUnits = session?.activeOrganization?.currencyMinorUnits ?? 2;
  const canEditPrice = useCan('catalog.price.manage');
  const canSeeCost = useCan('catalog.cost.read');
  const canEditCost = useCan('catalog.manage') && canSeeCost && canEditPrice;
  const queryClient = useQueryClient();
  const brands = useListBrands({ status: 'ACTIVE', pageSize: 200 });
  const brandName = (id: string | null) => brands.data?.items.find((b) => b.id === id)?.name ?? '—';

  const [rows, setRows] = useState<WorkRow[]>([]);
  const [brandId, setBrandId] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [page, setPage] = useState(1);
  const [step, setStep] = useState('');
  const [stepKind, setStepKind] = useState<'AMOUNT' | 'PERCENT'>('PERCENT');
  const [target, setTarget] = useState<Target>('RETAIL');

  /** Adds sheet rows to the working list; rows already listed keep what the user typed. */
  function addRows(items: PriceSheetRow[]) {
    setRows((current) => {
      const known = new Set(current.map((r) => r.variantId));
      const added = items
        .filter((r) => !known.has(r.variantId))
        .map((r) => ({ ...r, checked: true, newRetail: '', newCost: '' }));
      return [...current, ...added];
    });
    return items.length;
  }

  async function load(params: { brandId?: string; variantIds?: string }, what: string) {
    setLoading(true);
    setError('');
    try {
      const sheet = await getPriceSheet(params);
      const count = addRows(sheet.items);
      toast.success(`${count} product${count === 1 ? '' : 's'} added from ${what}`);
      if (sheet.truncated) toast.warning('Only the first 5,000 variants were loaded.');
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setLoading(false);
    }
  }

  function addPicked(entries: ProductLookupEntry[]) {
    const ids = [...new Set(entries.map((e) => e.variantId))];
    if (!ids.length) return;
    void load({ variantIds: ids.slice(0, 1000).join(',') }, 'the lookup');
  }

  const update = (variantId: string, patch: Partial<WorkRow>) =>
    setRows((current) => current.map((r) => (r.variantId === variantId ? { ...r, ...patch } : r)));

  const checkedCount = rows.filter((r) => r.checked).length;
  const allChecked = rows.length > 0 && checkedCount === rows.length;

  /** New value from the current one: + amount, or + percent, rounded half-up to the currency. */
  function adjusted(current: string | null): string | null {
    if (current === null) return null;
    const base = new ExactDecimal(current);
    const delta = new ExactDecimal(step);
    const next = stepKind === 'AMOUNT' ? base.plus(delta) : base.times(delta.div(100).plus(1));
    const rounded = next.toDecimalPlaces(minorUnits, ExactDecimal.ROUND_HALF_UP);
    return rounded.isNegative() ? '0' : rounded.toFixed(minorUnits);
  }

  const stepValid = /^-?\d+(\.\d+)?$/.test(step.trim()) && !new ExactDecimal(step.trim() || 0).isZero();
  function applyStep() {
    if (!stepValid || !checkedCount) return;
    let skipped = 0;
    const next = rows.map((r) => {
      if (!r.checked) return r;
      const row = { ...r };
      if (target !== 'COST') {
        const v = adjusted(r.retailPrice);
        if (v === null) skipped++;
        else row.newRetail = v;
      }
      if (target !== 'RETAIL' && canEditCost) {
        const v = adjusted(r.referenceCost);
        if (v === null) skipped++;
        else row.newCost = v;
      }
      return row;
    });
    setRows(next);
    if (skipped) toast.warning(`${skipped} value${skipped === 1 ? '' : 's'} skipped: no current price to adjust.`);
  }

  const changes: PriceSheetChange[] = rows.flatMap((r) => {
    const retail = canEditPrice && differs(r.newRetail, r.retailPrice);
    const cost = canEditCost && differs(r.newCost, r.referenceCost);
    if (!retail && !cost) return [];
    return [
      {
        variantId: r.variantId,
        ...(retail ? { retailPrice: r.newRetail } : {}),
        ...(cost ? { referenceCost: r.newCost } : {}),
      },
    ];
  });
  const invalidCount = rows.filter(
    (r) => (r.newRetail && !isAmount(r.newRetail)) || (r.newCost && !isAmount(r.newCost)),
  ).length;

  async function save() {
    if (saving || !changes.length || invalidCount) return;
    setSaving(true);
    setError('');
    try {
      let retail = 0;
      let cost = 0;
      let startDate = '';
      const fresh = new Map<string, PriceSheetRow>();
      for (let i = 0; i < changes.length; i += SAVE_CHUNK) {
        const result = await updatePriceSheet({ items: changes.slice(i, i + SAVE_CHUNK) });
        retail += result.retailUpdated;
        cost += result.costUpdated;
        startDate = result.businessDate;
        for (const row of result.items) fresh.set(row.variantId, row);
      }
      setRows((current) =>
        current.map((r) => {
          const row = fresh.get(r.variantId);
          return row ? { ...row, checked: r.checked, newRetail: '', newCost: '' } : r;
        }),
      );
      void invalidatePaths(queryClient, ['/products', '/product-variants', '/price-sheet']);
      const scheduled = [...fresh.values()].filter((r) => r.nextRetailFrom).length;
      toast.success(
        `Updated ${retail} retail price${retail === 1 ? '' : 's'} and ${cost} cost${cost === 1 ? '' : 's'}` +
          (scheduled ? ` · ${scheduled} retail price${scheduled === 1 ? '' : 's'} already changed today start tomorrow` : ` · effective ${startDate}`),
      );
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const onSaveKey = useEffectEvent((e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onSaveKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const maxPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shownPage = Math.min(page, maxPage);
  const visible = rows.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE);
  const showCost = canSeeCost;

  return (
    <PageContainer className="flex min-h-full flex-col pb-0">
      <PageHeader
        title="Set retail and cost prices"
        description="Load a brand or pick products, adjust the checked rows by an amount or a percentage, review the new prices, then update them together."
        actions={
          <Button variant="outline" asChild>
            <Link to="/catalog/price-lists">Customer price lists</Link>
          </Button>
        }
      />

      <Card className="mb-4">
        <CardContent className="grid gap-4 pt-6 lg:grid-cols-[minmax(0,1fr)_auto]">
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
            <Button variant="outline" disabled={!brandId || loading} onClick={() => void load({ brandId }, brandName(brandId))}>
              <ListPlus aria-hidden="true" /> {loading ? 'Loading…' : 'Add brand products'}
            </Button>
            <Button variant="outline" disabled={loading} onClick={() => setPicking(true)}>
              <Search aria-hidden="true" /> Pick products
            </Button>
            <Button variant="ghost" disabled={!rows.length || saving} onClick={() => setRows([])}>
              <Trash2 aria-hidden="true" /> Clear list
            </Button>
          </div>

          {canEditPrice && (
            <fieldset className="flex flex-wrap items-end gap-2 rounded-md border p-3" disabled={!rows.length}>
              <legend className="px-1 text-xs font-medium text-muted-foreground">Adjust checked rows</legend>
              <label className="grid gap-1 text-sm font-medium">
                Change by
                <input
                  aria-label="Change by"
                  inputMode="decimal"
                  placeholder={stepKind === 'PERCENT' ? 'e.g. 10 or -5' : 'e.g. 50 or -20'}
                  className="h-9 w-32 rounded-md border bg-background px-3 text-right tabular-nums"
                  value={step}
                  maxLength={20}
                  onChange={(e) => setStep(e.target.value.replace(/[^\d.-]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyStep();
                  }}
                />
              </label>
              <div role="radiogroup" aria-label="Change type" className="flex h-9 overflow-hidden rounded-md border">
                {(['PERCENT', 'AMOUNT'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={stepKind === kind}
                    className={cn('px-3 text-sm', stepKind === kind ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
                    onClick={() => setStepKind(kind)}
                  >
                    {kind === 'PERCENT' ? '%' : 'Value'}
                  </button>
                ))}
              </div>
              <label className="grid gap-1 text-sm font-medium">
                Apply to
                <NativeSelect aria-label="Apply to" value={target} onChange={(e) => setTarget(e.target.value as Target)}>
                  <option value="RETAIL">Retail price</option>
                  {canEditCost && <option value="COST">Cost price</option>}
                  {canEditCost && <option value="BOTH">Retail and cost</option>}
                </NativeSelect>
              </label>
              <Button disabled={!stepValid || !checkedCount} onClick={applyStep}>
                Apply to {checkedCount} checked
              </Button>
            </fieldset>
          )}
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {!rows.length ? null : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table aria-label="Price sheet" className="data-grid w-full min-w-[960px] text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="Check all rows"
                    className="size-4 accent-[var(--primary)]"
                    checked={allChecked}
                    ref={(el) => {
                      if (el) el.indeterminate = checkedCount > 0 && !allChecked;
                    }}
                    onChange={() => setRows((current) => current.map((r) => ({ ...r, checked: !allChecked })))}
                  />
                </th>
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2">Brand</th>
                <th className="px-3 py-2 text-right">Retail price</th>
                <th className="w-40 px-3 py-2">New retail</th>
                {showCost && <th className="px-3 py-2 text-right">Cost price</th>}
                {showCost && <th className="w-40 px-3 py-2">New cost</th>}
                <th className="w-10 px-2 py-2">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const retailChanged = differs(r.newRetail, r.retailPrice);
                const costChanged = differs(r.newCost, r.referenceCost);
                return (
                  <tr key={r.variantId} className={cn('border-t', (retailChanged || costChanged) && 'bg-primary/5')}>
                    <td className="px-3 py-1.5">
                      <input
                        type="checkbox"
                        aria-label={`Check ${r.sku}`}
                        className="size-4 accent-[var(--primary)]"
                        checked={r.checked}
                        onChange={(e) => update(r.variantId, { checked: e.target.checked })}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{r.sku}</td>
                    <td className="px-3 py-1.5">
                      <p className="font-medium">{r.productName}</p>
                      {r.variantName !== r.productName && <p className="text-xs text-muted-foreground">{r.variantName}</p>}
                    </td>
                    <td className="px-3 py-1.5">{brandName(r.brandId)}</td>
                    <td className="px-3 py-1.5 text-right">
                      <p className="font-medium tabular-nums">{formatAmount(r.retailPrice)}</p>
                      <p className="text-xs text-muted-foreground">{r.retailFrom ? `since ${r.retailFrom}` : 'not set'}</p>
                      {r.nextRetailPrice && (
                        <p className="text-xs text-primary">
                          {formatAmount(r.nextRetailPrice)} from {r.nextRetailFrom}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-1.5">
                      <MoneyInput
                        aria-label={`New retail price ${r.sku}`}
                        scale={minorUnits}
                        disabled={!canEditPrice || saving}
                        value={r.newRetail}
                        className={cn('h-8 text-right', retailChanged && 'border-primary')}
                        onValueChange={(v) => update(r.variantId, { newRetail: v })}
                      />
                      <Change from={r.retailPrice} to={r.newRetail} />
                    </td>
                    {showCost && (
                      <td className="px-3 py-1.5 text-right">
                        <p className="font-medium tabular-nums">{formatAmount(r.referenceCost)}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.costChangedAt ? `changed ${dateText(r.costChangedAt)}` : r.referenceCost ? 'date unknown' : 'not set'}
                        </p>
                      </td>
                    )}
                    {showCost && (
                      <td className="px-3 py-1.5">
                        <MoneyInput
                          aria-label={`New cost price ${r.sku}`}
                          scale={minorUnits}
                          disabled={!canEditCost || saving}
                          value={r.newCost}
                          className={cn('h-8 text-right', costChanged && 'border-primary')}
                          onValueChange={(v) => update(r.variantId, { newCost: v })}
                        />
                        <Change from={r.referenceCost} to={r.newCost} />
                      </td>
                    )}
                    <td className="px-2 py-1.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Remove ${r.sku} from the list`}
                        onClick={() => setRows((current) => current.filter((x) => x.variantId !== r.variantId))}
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
        aria-label="Price sheet actions"
        className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-wrap items-center gap-2 border-t bg-card/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6"
      >
        <span className="text-sm">
          {rows.length} product{rows.length === 1 ? '' : 's'} · {checkedCount} checked ·{' '}
          <strong>{changes.length} to update</strong>
          {invalidCount > 0 && <span className="text-destructive"> · {invalidCount} invalid</span>}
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
          <Button
            variant="outline"
            disabled={saving || !changes.length}
            onClick={() => setRows((current) => current.map((r) => ({ ...r, newRetail: '', newCost: '' })))}
          >
            Discard changes
          </Button>
          {canEditPrice && (
            <Button disabled={saving || !changes.length || invalidCount > 0} onClick={() => void save()} aria-keyshortcuts="Control+S">
              {saving ? 'Updating…' : `Update ${changes.length} price${changes.length === 1 ? '' : 's'} (Ctrl+S)`}
            </Button>
          )}
        </span>
      </div>

      {picking && (
        <ProductLookupDialog
          mode="products"
          title="Pick products"
          initialQuery=""
          actionLabel="Add"
          showUnit={false}
          onClose={() => setPicking(false)}
          onPickMany={addPicked}
        />
      )}
    </PageContainer>
  );
}

/** "+5.0%" under a new price, against the current one. */
function Change({ from, to }: { from: string | null; to: string }) {
  if (!from || !differs(to, from) || new ExactDecimal(from).isZero()) return null;
  const pct = new ExactDecimal(to).minus(from).div(from).times(100);
  return (
    <p className={cn('mt-0.5 text-right text-xs tabular-nums', pct.isNegative() ? 'text-destructive' : 'text-primary')}>
      {pct.isNegative() ? '' : '+'}
      {pct.toFixed(1)}%
    </p>
  );
}
