import {
  getGetProductLookupIndexQueryOptions,
  getListInventoryItemsQueryOptions,
  useGetProductLookupIndex,
  useListUnits,
} from '@erp/api-client';
import type { ProductLookupEntry } from '@erp/contracts';
import { ExactDecimal, DECIMAL_STRING_PATTERN } from '@erp/domain';
import { Button, Dialog, DialogContent, Input, NativeSelect } from '@erp/ui';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { formatAmount } from './format.ts';
import { problemMessage } from './forms.ts';
import { invalidatePaths, useCan } from './session.tsx';

/**
 * Product lookup dialog (F1 products / F6 stock), shared by the POS terminal and the product
 * form. The whole active catalog is loaded once (see `usePrefetchProductLookupIndex`) and searched
 * in the browser: typing and column filters never call the API. Only the F6 stock column asks the
 * server, for the rows on screen, after typing pauses.
 */
export type LookupMode = 'products' | 'stock';
export type LookupPick = { entry: ProductLookupEntry; unitId: string | null };

// Loaded once per organization/branch-scoped QueryClient and reused for every open. Product,
// price and barcode changes invalidate '/products', which refetches it once in the background.
const indexCache = {
  staleTime: 15 * 60_000,
  gcTime: Infinity,
  refetchOnWindowFocus: false,
} as const;
const unitsCache = { staleTime: 10 * 60_000, gcTime: 30 * 60_000 };

/** Loads the lookup index right after sign-in so the first F1/F6 opens instantly. */
export function usePrefetchProductLookupIndex() {
  const canRead = useCan('catalog.read');
  const queryClient = useQueryClient();
  useEffect(() => {
    if (canRead)
      void queryClient.prefetchQuery(getGetProductLookupIndexQueryOptions({ query: indexCache }));
  }, [canRead, queryClient]);
}

/** The cached product index (same cache as the lookup dialog), e.g. for barcode scanning. */
export function useProductLookupIndex() {
  return useGetProductLookupIndex({ query: indexCache });
}

type LookupRow = { entry: ProductLookupEntry; rank: number };
const ROW_PAGE_SIZE = 50;

type ColumnFilters = { barcode: string; description: string; retailPrice: string };
const emptyFilters: ColumnFilters = { barcode: '', description: '', retailPrice: '' };
const includes = (value: string | null | undefined, q: string) =>
  Boolean(value?.toLowerCase().includes(q.toLowerCase()));
const validPrice = (q: string) => DECIMAL_STRING_PATTERN.test(q) && !q.startsWith('-');
const textMatches = (e: ProductLookupEntry, q: string) =>
  [e.productName, e.description, e.alternateName, e.variantName].some((v) => includes(v, q));
const codeMatches = (e: ProductLookupEntry, q: string) =>
  includes(e.sku, q) || e.barcodes.some((b) => includes(b.barcode, q));
const priceMatches = (e: ProductLookupEntry, q: string) =>
  validPrice(q) && e.retailPrice != null && new ExactDecimal(e.retailPrice).eq(q);

/** Search all fields (query) AND each column filter; lower rank = better match. */
function rankEntry(e: ProductLookupEntry, query: string, filters: ColumnFilters): number {
  if (
    (filters.barcode && !codeMatches(e, filters.barcode)) ||
    (filters.description && !textMatches(e, filters.description)) ||
    (filters.retailPrice && !priceMatches(e, filters.retailPrice))
  )
    return Infinity;
  if (query && !codeMatches(e, query) && !textMatches(e, query) && !priceMatches(e, query))
    return Infinity;
  const code = query || filters.barcode;
  const q = code.toLowerCase();
  if (!q) return 0;
  if (e.barcodes.some((b) => b.barcode === code)) return 0;
  if (e.sku.toLowerCase() === q) return 1;
  if (e.productName.toLowerCase() === q) return 2;
  if (e.sku.toLowerCase().startsWith(q) || e.productName.toLowerCase().startsWith(q)) return 3;
  if (codeMatches(e, code)) return 4;
  if (textMatches(e, code)) return 5;
  return 6;
}

export function ProductLookupDialog({
  mode,
  initialQuery,
  warehouseId = '',
  onClose,
  onPick,
  onPickMany,
  actionLabel = 'Add',
  showUnit = true,
  title,
}: {
  mode: LookupMode;
  initialQuery: string;
  /** Selling warehouse for the stock column (stock mode only). */
  warehouseId?: string;
  onClose: () => void;
  onPick?: (pick: LookupPick) => void;
  /** Multi-select mode: rows toggle on click (across pages); Enter or the footer button returns them all. */
  onPickMany?: (entries: ProductLookupEntry[]) => void;
  /** Row button label, e.g. "Add" on POS or "Open" on the product form. */
  actionLabel?: string;
  /** Show the sale-unit picker (POS only). */
  showUnit?: boolean;
  title?: string;
}) {
  const [query, setQuery] = useState(initialQuery.slice(0, 100));
  const [filters, setFilters] = useState<ColumnFilters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [active, setActive] = useState(0);
  const [sort, setSort] = useState<'relevance' | 'asc' | 'desc'>('relevance');
  const [unitChoice, setUnitChoice] = useState<{ variantId: string; unitId: string } | null>(null);
  const queryClient = useQueryClient();
  const index = useGetProductLookupIndex({ query: indexCache });
  const units = useListUnits({ status: 'ACTIVE', pageSize: 200 }, { query: unitsCache });
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const selectionCommitted = useRef(false);
  const canReadStock = useCan('inventory.read');
  const stock = mode === 'stock';
  const multi = !!onPickMany;
  const [picked, setPicked] = useState<Map<string, ProductLookupEntry>>(() => new Map());

  // Live search in memory. Deferred so typing stays smooth on very large catalogs.
  const search = useDeferredValue(query.trim());
  const applied = useDeferredValue(filters);
  const priceInvalid = !!filters.retailPrice.trim() && !validPrice(filters.retailPrice.trim());
  const rows = useMemo(() => {
    const trimmed: ColumnFilters = {
      barcode: applied.barcode.trim(),
      description: applied.description.trim(),
      retailPrice: applied.retailPrice.trim(),
    };
    if (trimmed.retailPrice && !validPrice(trimmed.retailPrice)) return [];
    const out: LookupRow[] = [];
    for (const entry of index.data?.items ?? []) {
      const rank = rankEntry(entry, search, trimmed);
      if (Number.isFinite(rank)) out.push({ entry, rank });
    }
    out.sort((a, b) => {
      if (sort !== 'relevance') {
        const left = a.entry.retailPrice;
        const right = b.entry.retailPrice;
        if (left === null && right !== null) return 1;
        if (right === null && left !== null) return -1;
        if (left !== null && right !== null) {
          const cmp = new ExactDecimal(left).comparedTo(right);
          if (cmp) return sort === 'asc' ? cmp : -cmp;
        }
      }
      return (
        a.rank - b.rank ||
        a.entry.productName.localeCompare(b.entry.productName) ||
        a.entry.sku.localeCompare(b.entry.sku)
      );
    });
    return out;
  }, [index.data, search, applied, sort]);

  // Any search, filter or sort change starts again at the first row.
  const resetKey = JSON.stringify([search, applied, sort]);
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    setPage(1);
    setActive(0);
    setUnitChoice(null);
  }

  const maxPage = Math.max(1, Math.ceil(rows.length / ROW_PAGE_SIZE));
  const shownPage = Math.min(page, maxPage);
  const visible = rows.slice((shownPage - 1) * ROW_PAGE_SIZE, shownPage * ROW_PAGE_SIZE);
  const selected = Math.min(active, Math.max(0, visible.length - 1));
  const selectedRow = visible[selected];
  const allowedUnits = new Set([
    selectedRow?.entry.baseUnitId,
    selectedRow?.entry.saleUnitId,
    ...(selectedRow?.entry.unitConversions.map((c) => c.unitId) ?? []),
  ]);
  const selectedUnit =
    unitChoice &&
    unitChoice.variantId === selectedRow?.entry.variantId &&
    allowedUnits.has(unitChoice.unitId)
      ? unitChoice.unitId
      : '';
  const loading = !priceInvalid && index.isPending;
  const failure = index.error;

  // F6 stock is live data: fetched only for the rows on screen, once typing pauses.
  const stockKey = stock && canReadStock ? visible.map((r) => r.entry.variantId).join(',') : '';
  const [settledStockKey, setSettledStockKey] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledStockKey(stockKey), 250);
    return () => window.clearTimeout(timer);
  }, [stockKey]);
  const stockReady = !!stockKey && stockKey === settledStockKey && !loading && !failure;
  const inventory = useQueries({
    queries: stockReady
      ? visible.map(({ entry }) =>
          getListInventoryItemsQueryOptions(
            { warehouseId, q: entry.sku, pageSize: 200 },
            { query: { enabled: entry.productType === 'STOCK', staleTime: 30_000 } },
          ),
        )
      : [],
  });

  function toggle(entry: ProductLookupEntry) {
    setPicked((current) => {
      const next = new Map(current);
      if (next.has(entry.variantId)) next.delete(entry.variantId);
      else next.set(entry.variantId, entry);
      return next;
    });
  }
  const pagePicked = visible.length > 0 && visible.every((r) => picked.has(r.entry.variantId));
  function togglePage() {
    setPicked((current) => {
      const next = new Map(current);
      for (const r of visible) {
        if (pagePicked) next.delete(r.entry.variantId);
        else next.set(r.entry.variantId, r.entry);
      }
      return next;
    });
  }
  function confirmMany() {
    if (!onPickMany || loading || failure || selectionCommitted.current) return;
    const entries = picked.size ? [...picked.values()] : selectedRow ? [selectedRow.entry] : [];
    if (!entries.length) return;
    selectionCommitted.current = true;
    onPickMany(entries);
    onClose();
  }
  function select(row: LookupRow | undefined) {
    if (multi) {
      if (row && !loading && !failure) toggle(row.entry);
      return;
    }
    if (!row || loading || priceInvalid || failure || selectionCommitted.current) return;
    selectionCommitted.current = true;
    // A matching packaging barcode preserves its UOM. Name/description uses the sale default.
    const barcode = row.entry.barcodes.find(
      (b) => b.barcode === search || b.barcode === applied.barcode.trim(),
    );
    const unitId =
      row.entry.variantId === selectedRow?.entry.variantId && selectedUnit
        ? selectedUnit
        : (barcode?.unitId ?? null);
    onPick?.({ entry: row.entry, unitId });
    onClose();
  }
  function changePage(direction: number) {
    if (loading || priceInvalid) return;
    const next = shownPage + direction;
    if (next >= 1 && next <= maxPage) setPage(next);
    setActive(0);
  }
  function stockText(row: LookupRow, i: number): string {
    if (row.entry.productType !== 'STOCK') return 'Service';
    if (!canReadStock) return 'Restricted';
    const result = inventory[i];
    if (!result || result.isFetching) return '…';
    if (result.error || !result.data) return 'Unavailable';
    const match = result.data.items.find(
      (item) => item.variantId === row.entry.variantId && item.warehouseId === warehouseId,
    );
    // An incomplete prefix result cannot prove that a variant has no balance.
    return match
      ? formatAmount(match.quantity)
      : result.data.total <= result.data.items.length
        ? '0'
        : 'Unknown';
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        title={title ?? (stock ? 'Stock lookup (F6)' : 'Product lookup (F1)')}
        description={
          multi
            ? 'Search or filter, then click rows to select several products (selection is kept across searches and pages). Enter adds them · PgUp/PgDn browse · Esc closes.'
            : 'Search all fields or filter individual columns (combine filters). ↑/↓ select · Enter chooses · PgUp/PgDn browse · Esc closes.'
        }
        className="!max-w-[1200px] !w-[calc(100vw-2rem)] !h-[min(88dvh,760px)] !overflow-hidden !gap-3 p-4"
        onCloseAutoFocus={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
        }}
        onKeyDown={(e) => {
          if (
            (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
            !(e.target instanceof HTMLSelectElement)
          ) {
            e.preventDefault();
            if (!loading && visible.length) {
              setActive(
                Math.max(
                  0,
                  Math.min(visible.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)),
                ),
              );
              requestAnimationFrame(() => rowRef.current?.scrollIntoView({ block: 'nearest' }));
            }
          } else if (e.key === 'PageDown' || e.key === 'PageUp') {
            e.preventDefault();
            changePage(e.key === 'PageDown' ? 1 : -1);
          } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            if (priceInvalid) return;
            if (multi) confirmMany();
            else select(visible[selected]);
          }
        }}
      >
        <div
          className={`grid shrink-0 items-center gap-2 ${multi ? 'grid-cols-[minmax(0,1fr)_auto_auto_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto_auto_auto]'}`}
        >
          <Input
            ref={searchRef}
            aria-label="Lookup barcode, description or price"
            placeholder="Barcode / SKU / description / retail price"
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setUnitChoice(null);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-9 whitespace-nowrap"
            onClick={() => {
              setQuery('');
              setFilters(emptyFilters);
              setUnitChoice(null);
              setSort('relevance');
              searchRef.current?.focus();
            }}
          >
            Clear filters
          </Button>
          {multi && (
            <Button
              size="sm"
              variant="outline"
              className="h-9 whitespace-nowrap"
              disabled={loading || !visible.length}
              onClick={togglePage}
            >
              {pagePicked ? 'Unselect page' : 'Select page'}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-9 whitespace-nowrap"
            onClick={() => {
              setSort('relevance');
              setPage(1);
              setActive(0);
            }}
          >
            Relevance
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-9 whitespace-nowrap"
            disabled={index.isFetching || units.isFetching}
            onClick={() =>
              void invalidatePaths(
                queryClient,
                stock ? ['/products', '/units', '/inventory'] : ['/products', '/units'],
              )
            }
          >
            Refresh
          </Button>
        </div>
        <div className="flex shrink-0 flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          <span>Retail price per base unit · customer and pack pricing confirmed in cart.</span>
          {stock && (
            <span>On-hand stock in selling warehouse (base units, not sellable availability).</span>
          )}
        </div>
        {failure && (
          <p role="alert" className="shrink-0 text-sm text-destructive">
            {problemMessage(failure)}
          </p>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-md border">
          <table
            aria-label={stock ? 'Stock lookup results' : 'Product lookup results'}
            className="w-full min-w-[560px] table-fixed border-separate border-spacing-0 text-sm"
          >
            <colgroup>
              <col className="w-[27%]" />
              <col />
              <col className="w-[144px]" />
              {stock && <col className="w-[104px]" />}
              <col className="w-[76px]" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-muted text-left text-xs">
              <tr>
                <th className="px-3 pt-2 pb-1 font-semibold" scope="col">
                  SKU / barcode
                </th>
                <th className="px-3 pt-2 pb-1 font-semibold" scope="col">
                  Product / description
                </th>
                <th
                  className="px-3 pt-2 pb-1 text-right font-semibold"
                  scope="col"
                  aria-sort={
                    sort === 'relevance' ? 'none' : sort === 'asc' ? 'ascending' : 'descending'
                  }
                >
                  <button
                    type="button"
                    className="whitespace-nowrap underline"
                    onClick={() => {
                      setSort(sort === 'asc' ? 'desc' : 'asc');
                      setPage(1);
                      setActive(0);
                    }}
                  >
                    Retail price {sort === 'asc' ? '↑' : sort === 'desc' ? '↓' : '↕'}
                  </button>
                </th>
                {stock && (
                  <th scope="col" className="px-3 pt-2 pb-1 text-right font-semibold">
                    Stock qty
                  </th>
                )}
                <th scope="col" className="px-2 pt-2 pb-1 text-center font-semibold">
                  Action
                </th>
              </tr>
              <tr className="font-normal">
                <td className="border-b px-3 pb-2">
                  <Input
                    className="h-8 text-xs font-normal"
                    aria-label="Filter barcode or SKU"
                    placeholder="Any digits, e.g. 1234"
                    value={filters.barcode}
                    maxLength={100}
                    onChange={(e) => setFilters((f) => ({ ...f, barcode: e.target.value }))}
                    autoComplete="off"
                  />
                </td>
                <td className="border-b px-3 pb-2">
                  <Input
                    className="h-8 text-xs font-normal"
                    aria-label="Filter description"
                    placeholder="Name / description"
                    value={filters.description}
                    maxLength={100}
                    onChange={(e) => setFilters((f) => ({ ...f, description: e.target.value }))}
                    autoComplete="off"
                  />
                </td>
                <td className="border-b px-3 pb-2">
                  <Input
                    aria-label="Filter retail price"
                    placeholder="Exact price"
                    inputMode="decimal"
                    value={filters.retailPrice}
                    maxLength={21}
                    aria-invalid={priceInvalid}
                    onChange={(e) => setFilters((f) => ({ ...f, retailPrice: e.target.value }))}
                    autoComplete="off"
                    className="h-8 text-right text-xs font-normal tabular-nums"
                  />
                </td>
                {stock && <td className="border-b" />}
                <td className="border-b" />
              </tr>
            </thead>
            <tbody>
              {priceInvalid ? (
                <tr>
                  <td colSpan={stock ? 5 : 4} className="p-4 text-destructive" role="status">
                    Enter a valid non-negative exact price.
                  </td>
                </tr>
              ) : loading ? (
                <tr>
                  <td colSpan={stock ? 5 : 4} className="p-4 text-muted-foreground" role="status">
                    Loading products…
                  </td>
                </tr>
              ) : !failure && !visible.length ? (
                <tr>
                  <td colSpan={stock ? 5 : 4} className="p-4 text-muted-foreground">
                    No matching active variants.
                  </td>
                </tr>
              ) : (
                visible.map((row, i) => (
                  <tr
                    key={row.entry.variantId}
                    className={`h-14 ${i === selected ? 'bg-primary/10' : 'hover:bg-muted/40'}`}
                    onClick={(e) => {
                      setActive(i);
                      if (multi && !(e.target instanceof Element && e.target.closest('button')))
                        toggle(row.entry);
                    }}
                    onDoubleClick={multi ? undefined : () => select(row)}
                  >
                    <td className="border-b px-3 py-1.5">
                      <p className="truncate font-medium" title={row.entry.sku}>
                        {row.entry.sku}
                      </p>
                      <p
                        className="truncate text-xs text-muted-foreground"
                        title={row.entry.barcodes.map((b) => b.barcode).join(', ')}
                      >
                        {row.entry.barcodes.map((b) => b.barcode).join(', ') || '—'}
                      </p>
                    </td>
                    <td className="border-b px-3 py-1.5">
                      <p className="truncate font-medium" title={row.entry.productName}>
                        {row.entry.productName}
                      </p>
                      <p
                        className="truncate text-xs text-muted-foreground"
                        title={[row.entry.variantName, row.entry.description]
                          .filter(Boolean)
                          .join(' · ')}
                      >
                        {[row.entry.variantName, row.entry.description]
                          .filter(
                            (v, index, all) =>
                              v && v !== row.entry.productName && all.indexOf(v) === index,
                          )
                          .join(' · ')}
                      </p>
                    </td>
                    <td className="border-b px-3 py-1.5 text-right font-medium tabular-nums">
                      {formatAmount(row.entry.retailPrice)}
                    </td>
                    {stock && (
                      <td className="border-b px-3 py-1.5 text-right tabular-nums">
                        {stockText(row, i)}
                      </td>
                    )}
                    <td className="border-b px-2 py-1.5 text-center">
                      <Button
                        size="sm"
                        className="h-8 w-full"
                        variant={
                          (multi ? picked.has(row.entry.variantId) : i === selected)
                            ? 'default'
                            : 'outline'
                        }
                        {...(multi ? { 'aria-pressed': picked.has(row.entry.variantId) } : {})}
                        ref={i === selected ? rowRef : undefined}
                        disabled={!!failure}
                        onFocus={() => setActive(i)}
                        onClick={() => select(row)}
                        aria-label={`${multi ? 'Select' : actionLabel} ${row.entry.sku}`}
                      >
                        {multi
                          ? picked.has(row.entry.variantId)
                            ? 'Selected'
                            : 'Select'
                          : actionLabel}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs">
          {showUnit ? (
            <label className="flex items-center gap-2">
              Sale unit{' '}
              <NativeSelect
                aria-label="Lookup sale unit"
                className="max-w-40"
                disabled={loading || priceInvalid || !selectedRow}
                value={selectedUnit}
                onChange={(e) => {
                  if (selectedRow)
                    setUnitChoice({
                      variantId: selectedRow.entry.variantId,
                      unitId: e.target.value,
                    });
                }}
              >
                <option value="">Barcode / default</option>
                {units.data?.items
                  .filter((u) => allowedUnits.has(u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code}
                    </option>
                  ))}
              </NativeSelect>
            </label>
          ) : (
            <span />
          )}
          <span>
            {rows.length} match{rows.length === 1 ? '' : 'es'} · page {shownPage}/{maxPage}
            {index.data?.truncated && ' · first 50,000 variants only'}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={loading || priceInvalid || shownPage === 1}
              onClick={() => changePage(-1)}
            >
              Previous (PgUp)
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || priceInvalid || shownPage === maxPage}
              onClick={() => changePage(1)}
            >
              Next (PgDn)
            </Button>
            {multi ? (
              <Button
                size="sm"
                disabled={loading || !!failure || (!picked.size && !visible[selected])}
                onClick={confirmMany}
              >
                {actionLabel} {picked.size || ''} selected (Enter)
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={loading || priceInvalid || !!failure || !visible[selected]}
                onClick={() => select(visible[selected])}
              >
                {actionLabel} selected (Enter)
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
