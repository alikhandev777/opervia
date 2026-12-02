import {
  getGetProductQueryOptions,
  getListInventoryItemsQueryOptions,
  getProduct,
  isApiError,
  lookupBarcode,
  useListProducts,
  useListUnits,
} from '@erp/api-client';
import type { Product, ProductVariant, SaleLineInput } from '@erp/contracts';
import { ExactDecimal, DECIMAL_STRING_PATTERN } from '@erp/domain';
import { Button, Card, CardContent, Dialog, DialogContent, Input, NativeSelect } from '@erp/ui';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

export type LookupMode = 'products' | 'stock';
type AddLine = (line: SaleLineInput, label: string, catalogPrice: string | null) => void;

// Display estimate only: the server still resolves customer pricing, tax and rounding.
function packRetailPrice(
  product: Product,
  retail: string | null,
  unitId: string | null,
  minorUnits: number,
): string | null {
  const saleUnit = unitId ?? product.saleUnitId ?? product.baseUnitId;
  const factor =
    saleUnit === product.baseUnitId
      ? '1'
      : product.unitConversions.find((c) => c.unitId === saleUnit)?.factor;
  return retail !== null && factor
    ? new ExactDecimal(retail).times(factor).toFixed(minorUnits)
    : null;
}
type LookupRow = { product: Product; variant: ProductVariant; rank: number };
const PRODUCT_PAGE_SIZE = 8;
const ROW_PAGE_SIZE = 12;
// Use the existing organization/branch-scoped QueryClient. Never cache a checkout quote here.
// Reopening F1 reuses visited result pages and details. Invalidations and expiry still refresh them.
const catalogCache = { staleTime: 10 * 60_000, gcTime: 30 * 60_000 };

type ColumnFilters = { barcode: string; description: string; retailPrice: string };
const emptyFilters: ColumnFilters = { barcode: '', description: '', retailPrice: '' };
const includes = (value: string | null | undefined, q: string) =>
  Boolean(value?.toLowerCase().includes(q.toLowerCase()));
const validPrice = (q: string) => DECIMAL_STRING_PATTERN.test(q) && !q.startsWith('-');
const textMatches = (product: Product, variant: ProductVariant, q: string) =>
  [product.name, product.description, product.alternateName, variant.name].some((v) =>
    includes(v, q),
  );
const codeMatches = (variant: ProductVariant, q: string) =>
  includes(variant.sku, q) || variant.barcodes.some((b) => includes(b.barcode, q));
const priceMatches = (variant: ProductVariant, q: string) =>
  validPrice(q) &&
  variant.currentPrices.retail != null &&
  new ExactDecimal(variant.currentPrices.retail).eq(q);

/** Keep variant rows consistent with the server's AND filters and search ranking. */
function rankVariant(
  product: Product,
  variant: ProductVariant,
  query: string,
  filters: ColumnFilters,
): number {
  if (
    (filters.barcode && !codeMatches(variant, filters.barcode)) ||
    (filters.description && !textMatches(product, variant, filters.description)) ||
    (filters.retailPrice && !priceMatches(variant, filters.retailPrice))
  )
    return Infinity;
  if (
    query &&
    !codeMatches(variant, query) &&
    !textMatches(product, variant, query) &&
    !priceMatches(variant, query)
  )
    return Infinity;
  const code = query || filters.barcode;
  const q = code.toLowerCase();
  if (!q) return 0;
  if (variant.barcodes.some((b) => b.barcode === code)) return 0;
  if (variant.sku.toLowerCase() === q) return 1;
  if (product.name.toLowerCase() === q) return 2;
  if (variant.sku.toLowerCase().startsWith(q) || product.name.toLowerCase().startsWith(q)) return 3;
  if (codeMatches(variant, code)) return 4;
  if (textMatches(product, variant, code)) return 5;
  return 6;
}

function ProductLookupDialog({
  mode,
  initialQuery,
  warehouseId,
  minorUnits,
  onClose,
  add,
}: {
  mode: LookupMode;
  initialQuery: string;
  warehouseId: string;
  minorUnits: number;
  onClose: () => void;
  add: AddLine;
}) {
  const [query, setQuery] = useState(initialQuery.slice(0, 100));
  const [search, setSearch] = useState(query.trim());
  const [filters, setFilters] = useState<ColumnFilters>(emptyFilters);
  const [appliedFilters, setAppliedFilters] = useState<ColumnFilters>(emptyFilters);
  const filterKey = JSON.stringify(
    Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, v.trim()])),
  );
  const appliedKey = JSON.stringify(appliedFilters);
  const priceInvalid = !!filters.retailPrice.trim() && !validPrice(filters.retailPrice.trim());
  const [page, setPage] = useState(1);
  const [rowPage, setRowPage] = useState(0);
  const [active, setActive] = useState(0);
  const [sort, setSort] = useState<'relevance' | 'asc' | 'desc'>('relevance');
  const [unitChoice, setUnitChoice] = useState<{ variantId: string; unitId: string } | null>(null);
  const queryClient = useQueryClient();
  const units = useListUnits({ status: 'ACTIVE', pageSize: 200 }, { query: catalogCache });
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const selectionCommitted = useRef(false);
  const canReadStock = useCan('inventory.read');
  const stock = mode === 'stock';
  useEffect(() => {
    if (query.trim() === search && filterKey === appliedKey) return;
    const timer = window.setTimeout(() => {
      setSearch(query.trim());
      setAppliedFilters(JSON.parse(filterKey) as ColumnFilters);
      setPage(1);
      setRowPage(0);
      setActive(0);
      setUnitChoice(null);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, search, filterKey, appliedKey]);
  const products = useListProducts(
    {
      status: 'ACTIVE',
      q: search || undefined,
      barcode: appliedFilters.barcode || undefined,
      description: appliedFilters.description || undefined,
      retailPrice: appliedFilters.retailPrice || undefined,
      page,
      pageSize: PRODUCT_PAGE_SIZE,
    },
    {
      query: {
        ...catalogCache,
        enabled:
          !priceInvalid && (!appliedFilters.retailPrice || validPrice(appliedFilters.retailPrice)),
      },
    },
  );
  const details = useQueries({
    queries: (products.data?.items ?? []).map((p) =>
      getGetProductQueryOptions(p.id, { query: catalogCache }),
    ),
  });
  const rows: LookupRow[] = details.flatMap(({ data }) =>
    data?.status === 'ACTIVE'
      ? data.variants
          .filter((v) => v.status === 'ACTIVE')
          .map((variant) => ({
            product: data,
            variant,
            rank: rankVariant(data, variant, search, appliedFilters),
          }))
          .filter((r) => Number.isFinite(r.rank))
      : [],
  );
  rows.sort((a, b) => {
    if (sort !== 'relevance') {
      const left = a.variant.currentPrices.retail;
      const right = b.variant.currentPrices.retail;
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      if (left !== null && right !== null) {
        const cmp = new ExactDecimal(left).comparedTo(right);
        if (cmp) return sort === 'asc' ? cmp : -cmp;
      }
    }
    return (
      a.rank - b.rank ||
      a.product.name.localeCompare(b.product.name) ||
      a.variant.sku.localeCompare(b.variant.sku)
    );
  });
  const maxPage = Math.max(1, Math.ceil((products.data?.total ?? 0) / PRODUCT_PAGE_SIZE));
  const lastRowPage = Math.max(0, Math.ceil(rows.length / ROW_PAGE_SIZE) - 1);
  const shownPage = Math.min(rowPage, lastRowPage);
  const visible = rows.slice(shownPage * ROW_PAGE_SIZE, (shownPage + 1) * ROW_PAGE_SIZE);
  const selected = Math.min(active, Math.max(0, visible.length - 1));
  const selectedRow = visible[selected];
  const allowedUnits = new Set([
    selectedRow?.product.baseUnitId,
    selectedRow?.product.saleUnitId,
    ...(selectedRow?.product.unitConversions.map((c) => c.unitId) ?? []),
  ]);
  const selectedUnit =
    unitChoice &&
    unitChoice.variantId === selectedRow?.variant.id &&
    allowedUnits.has(unitChoice.unitId)
      ? unitChoice.unitId
      : '';
  const current = query.trim() === search && filterKey === appliedKey;
  const loading =
    !priceInvalid && (!current || products.isPending || details.some((d) => d.isPending));
  const failure = products.error ?? details.find((d) => d.error)?.error;
  const inventory = useQueries({
    queries:
      stock && canReadStock && !loading && !priceInvalid && !failure
        ? visible.map(({ variant, product }) =>
            getListInventoryItemsQueryOptions(
              { warehouseId, q: variant.sku, pageSize: 200 },
              { query: { enabled: product.productType === 'STOCK', staleTime: 0 } },
            ),
          )
        : [],
  });
  function select(row: LookupRow | undefined) {
    if (!row || loading || priceInvalid || failure || selectionCommitted.current) return;
    selectionCommitted.current = true;
    // A matching packaging barcode preserves its UOM. Name/description uses the sale default.
    const barcode = row.variant.barcodes.find(
      (b) => b.barcode === search || b.barcode === appliedFilters.barcode,
    );
    const unitId =
      row.variant.id === selectedRow?.variant.id && selectedUnit
        ? selectedUnit
        : (barcode?.unitId ?? null);
    add(
      { variantId: row.variant.id, unitId, quantity: '1' },
      `${row.product.name} · ${row.variant.sku}`,
      packRetailPrice(row.product, row.variant.currentPrices.retail, unitId, minorUnits),
    );
    onClose();
  }
  function changePage(direction: number) {
    if (loading || priceInvalid) return;
    if (direction > 0 && shownPage < lastRowPage) setRowPage(shownPage + 1);
    else if (direction < 0 && shownPage > 0) setRowPage(shownPage - 1);
    else if (page + direction >= 1 && page + direction <= maxPage) {
      setPage(page + direction);
      setRowPage(0);
    }
    setActive(0);
  }
  function stockText(row: LookupRow, i: number): string {
    if (row.product.productType !== 'STOCK') return 'Service';
    if (!canReadStock) return 'Restricted';
    const result = inventory[i];
    if (!result || result.isFetching) return '…';
    if (result.error || !result.data) return 'Unavailable';
    const match = result.data.items.find(
      (item) => item.variantId === row.variant.id && item.warehouseId === warehouseId,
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
        title={stock ? 'Stock lookup (F6)' : 'Product lookup (F1)'}
        description="Search all fields or filter individual columns (combine filters). ↑/↓ select · Enter adds · PgUp/PgDn browse · Esc closes."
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
            if (!current) {
              setSearch(query.trim());
              setAppliedFilters(JSON.parse(filterKey) as ColumnFilters);
              setPage(1);
              setRowPage(0);
              setActive(0);
            } else select(visible[selected]);
          }
        }}
      >
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-2">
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
          <Button
            size="sm"
            variant="outline"
            className="h-9 whitespace-nowrap"
            onClick={() => {
              setSort('relevance');
              setRowPage(0);
              setActive(0);
            }}
          >
            Relevance
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-9 whitespace-nowrap"
            disabled={products.isFetching || details.some((d) => d.isFetching) || units.isFetching}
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
                      setRowPage(0);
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
                    Searching products…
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
                    key={row.variant.id}
                    className={`h-14 ${i === selected ? 'bg-primary/10' : 'hover:bg-muted/40'}`}
                    onClick={() => setActive(i)}
                    onDoubleClick={() => select(row)}
                  >
                    <td className="border-b px-3 py-1.5">
                      <p className="truncate font-medium" title={row.variant.sku}>
                        {row.variant.sku}
                      </p>
                      <p
                        className="truncate text-xs text-muted-foreground"
                        title={row.variant.barcodes.map((b) => b.barcode).join(', ')}
                      >
                        {row.variant.barcodes.map((b) => b.barcode).join(', ') || '—'}
                      </p>
                    </td>
                    <td className="border-b px-3 py-1.5">
                      <p className="truncate font-medium" title={row.product.name}>
                        {row.product.name}
                      </p>
                      <p
                        className="truncate text-xs text-muted-foreground"
                        title={[row.variant.name, row.product.description]
                          .filter(Boolean)
                          .join(' · ')}
                      >
                        {[row.variant.name, row.product.description]
                          .filter(
                            (v, index, all) =>
                              v && v !== row.product.name && all.indexOf(v) === index,
                          )
                          .join(' · ')}
                      </p>
                    </td>
                    <td className="border-b px-3 py-1.5 text-right font-medium tabular-nums">
                      {formatAmount(row.variant.currentPrices.retail)}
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
                        variant={i === selected ? 'default' : 'outline'}
                        ref={i === selected ? rowRef : undefined}
                        disabled={!!failure}
                        onFocus={() => setActive(i)}
                        onClick={() => select(row)}
                        aria-label={`Add ${row.variant.sku}`}
                      >
                        Add
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex items-center gap-2">
            Sale unit{' '}
            <NativeSelect
              aria-label="Lookup sale unit"
              className="max-w-40"
              disabled={loading || priceInvalid || !selectedRow}
              value={selectedUnit}
              onChange={(e) => {
                if (selectedRow)
                  setUnitChoice({ variantId: selectedRow.variant.id, unitId: e.target.value });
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
          <span>
            Page {page}/{maxPage}
            {lastRowPage > 0 && ` · variants ${shownPage + 1}/${lastRowPage + 1}`}
            {sort !== 'relevance' && ' · price sort within page'}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={loading || priceInvalid || (page === 1 && shownPage === 0)}
              onClick={() => changePage(-1)}
            >
              Previous (PgUp)
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || priceInvalid || (page === maxPage && shownPage === lastRowPage)}
              onClick={() => changePage(1)}
            >
              Next (PgDn)
            </Button>
            <Button
              size="sm"
              disabled={loading || priceInvalid || !!failure || !visible[selected]}
              onClick={() => select(visible[selected])}
            >
              Add selected (Enter)
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Single visible entry field. Keyboard-wedge scanners submit their complete code with Enter. */
export function PosProductLookup({
  add,
  disabled,
  scanRef,
  onScanPending,
  warehouseId,
  minorUnits,
  mode,
  setMode,
}: {
  add: AddLine;
  disabled: boolean;
  scanRef: RefObject<HTMLInputElement | null>;
  onScanPending: (pending: boolean) => void;
  warehouseId: string;
  minorUnits: number;
  mode: LookupMode | null;
  setMode: (mode: LookupMode | null) => void;
}) {
  const [scan, setScan] = useState('');
  const [error, setError] = useState('');
  const running = useRef(false);
  const queue = useRef<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const latest = useRef({ add, setMode, onScanPending });
  useEffect(() => {
    latest.current = { add, setMode, onScanPending };
  });
  useEffect(
    () => () => {
      controller.current?.abort();
      queue.current = [];
    },
    [],
  );
  async function submit() {
    const code = scan.trim();
    if (disabled || !code) return;
    // Longer descriptions cannot be a barcode under the contract.
    if (code.length > 64 && !running.current) {
      setMode('products');
      return;
    }
    if (code.length > 64) {
      setError('Wait for the scan queue before searching a description.');
      return;
    }
    if (queue.current.length >= 30) {
      setError('Scanner queue is full. Wait for pending scans.');
      return;
    }
    queue.current.push(code);
    setScan('');
    if (running.current) return;
    running.current = true;
    latest.current.onScanPending(true);
    setError('');
    const abort = new AbortController();
    controller.current = abort;
    try {
      while (queue.current.length && !abort.signal.aborted) {
        const value = queue.current.shift()!;
        try {
          const hit = await lookupBarcode({ code: value }, { signal: abort.signal });
          if (abort.signal.aborted) return;
          let catalogPrice: string | null = null;
          if (hit.retailPrice !== null) {
            if (hit.unitId !== null) {
              catalogPrice = new ExactDecimal(hit.retailPrice)
                .times(hit.unitFactor)
                .toFixed(minorUnits);
            } else {
              // A null barcode unit uses the product's sale default, which may be a pack.
              // Metadata failure must not discard a valid scan.
              const product = await getProduct(hit.productId, { signal: abort.signal }).catch(
                () => null,
              );
              if (product)
                catalogPrice = packRetailPrice(product, hit.retailPrice, null, minorUnits);
            }
          }
          if (abort.signal.aborted) return;
          latest.current.add(
            { variantId: hit.variantId, unitId: hit.unitId, quantity: '1' },
            `${hit.productName} · ${hit.sku}`,
            catalogPrice,
          );
        } catch (e) {
          if (abort.signal.aborted) return;
          const skipped = queue.current.splice(0);
          setScan(value);
          if (skipped.length)
            setError(
              `${skipped.length} later scan(s) not processed. Rescan after resolving this item.`,
            );
          if (isApiError(e) && e.status === 404) latest.current.setMode('products');
          else
            setError(
              problemMessage(e) +
                (skipped.length ? ` ${skipped.length} later scan(s) must be rescanned.` : ''),
            );
          break;
        }
      }
    } finally {
      running.current = false;
      if (!abort.signal.aborted) latest.current.onScanPending(false);
    }
  }
  function close() {
    setMode(null);
    requestAnimationFrame(() => {
      scanRef.current?.focus();
      scanRef.current?.select();
    });
  }
  return (
    <Card className="shrink-0">
      <CardContent className="p-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Input
            ref={scanRef}
            aria-label="Scan barcode or SKU"
            value={scan}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => setScan(e.target.value)}
            placeholder="Scan barcode / SKU or search products · F1 Lookup · F6 Stock"
          />
        </form>
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Scan + Enter to add automatically</span>
          <div className="flex gap-3">
            <button
              type="button"
              disabled={disabled || running.current}
              className="text-primary underline disabled:opacity-50"
              onClick={() => setMode('products')}
            >
              F1 Products
            </button>
            <button
              type="button"
              disabled={disabled || running.current}
              className="text-primary underline disabled:opacity-50"
              onClick={() => setMode('stock')}
            >
              F6 Stock
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {mode && (
          <ProductLookupDialog
            mode={mode}
            initialQuery={scan}
            warehouseId={warehouseId}
            minorUnits={minorUnits}
            onClose={close}
            add={(line, label, catalogPrice) => {
              add(line, label, catalogPrice);
              setScan('');
              setError('');
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}
