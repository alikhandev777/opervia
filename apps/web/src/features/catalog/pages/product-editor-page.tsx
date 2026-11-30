import {
  uploadProductImage,
  useAddVariantBarcode,
  useCreateProductVariant,
  useGetProduct,
  useListBrands,
  useListCategories,
  useListTaxGroups,
  useListUnits,
  useListVariantPrices,
  useRemoveBarcode,
  useRemoveProductImage,
  useReplaceProductUnitConversions,
  useSetVariantPrice,
  useUpdateProduct,
  useUpdateProductImage,
  useUpdateProductVariant,
} from '@erp/api-client';
import type { Product, ProductVariant } from '@erp/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImagePlus, Plus, Star, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';
import { EditorDialog, orNull, StatusPill, todayIso } from '../components/catalog-bits.tsx';

type PriceType = 'RETAIL' | 'MIN_SALE' | 'MRP' | 'TAX_REFERENCE_RETAIL' | 'REFERENCE_COST';
const PRICE_LABEL: Record<PriceType, string> = {
  RETAIL: 'Retail',
  MIN_SALE: 'Minimum sale',
  MRP: 'MRP',
  TAX_REFERENCE_RETAIL: 'Tax reference retail',
  REFERENCE_COST: 'Reference cost',
};

export function ProductEditorPage({ id, onBack }: { id: string; onBack: () => void }) {
  const product = useGetProduct(id);
  if (product.isError) {
    return (
      <PageContainer>
        <ErrorState title="Could not load product" description={problemMessage(product.error)} />
      </PageContainer>
    );
  }
  if (!product.data) {
    return (
      <PageContainer>
        <LoadingSkeleton rows={6} />
      </PageContainer>
    );
  }
  return (
    <ProductEditor
      key={`${product.data.id}:${product.data.version}`}
      product={product.data}
      onBack={onBack}
    />
  );
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => invalidatePaths(queryClient, ['/products', '/product-variants']);
}

function ProductEditor({ product, onBack }: { product: Product; onBack: () => void }) {
  const canManage = useCan('catalog.manage');
  return (
    <PageContainer>
      <PageHeader
        title={product.name}
        description={`${product.productType.replace('_', ' ').toLowerCase()} · ${product.variants.length} variant(s)`}
        actions={
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft aria-hidden="true" /> Products
          </Button>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <DetailsCard product={product} readOnly={!canManage} />
          <VariantsCard product={product} readOnly={!canManage} />
        </div>
        <div className="flex flex-col gap-6">
          <ImagesCard product={product} readOnly={!canManage} />
          <ConversionsCard product={product} readOnly={!canManage} />
        </div>
      </div>
    </PageContainer>
  );
}

// --- Details --------------------------------------------------------------------------------------
function DetailsCard({ product, readOnly }: { product: Product; readOnly: boolean }) {
  const categories = useListCategories({ pageSize: 200 });
  const brands = useListBrands({ pageSize: 200 });
  const units = useListUnits({ pageSize: 200 });
  const taxGroups = useListTaxGroups();
  const update = useUpdateProduct();
  const refresh = useRefresh();
  const [d, setD] = useState({
    name: product.name,
    alternateName: product.alternateName ?? '',
    categoryId: product.categoryId ?? '',
    brandId: product.brandId ?? '',
    purchaseUnitId: product.purchaseUnitId ?? '',
    saleUnitId: product.saleUnitId ?? '',
    saleTaxGroupId: product.saleTaxGroupId ?? '',
    purchaseTaxGroupId: product.purchaseTaxGroupId ?? '',
    trackLots: product.trackLots,
    trackExpiry: product.trackExpiry,
    shelfLifeDays: product.shelfLifeDays ? String(product.shelfLifeDays) : '',
    reorderLevel: product.reorderLevel ?? '',
    minStock: product.minStock ?? '',
    commissionEligible: product.commissionEligible,
    status: product.status,
  });
  const unitOptions = units.data?.items.filter(
    (u) => u.id === product.baseUnitId || product.unitConversions.some((c) => c.unitId === u.id),
  );
  const baseUnit = units.data?.items.find((u) => u.id === product.baseUnitId);

  const save = () =>
    update.mutate(
      {
        id: product.id,
        data: {
          name: d.name,
          alternateName: orNull(d.alternateName),
          categoryId: d.categoryId || null,
          brandId: d.brandId || null,
          purchaseUnitId: d.purchaseUnitId || null,
          saleUnitId: d.saleUnitId || null,
          saleTaxGroupId: d.saleTaxGroupId || null,
          purchaseTaxGroupId: d.purchaseTaxGroupId || null,
          trackLots: d.trackLots,
          trackExpiry: d.trackLots && d.trackExpiry,
          shelfLifeDays: d.trackExpiry && d.shelfLifeDays ? Number(d.shelfLifeDays) : null,
          reorderLevel: orNull(d.reorderLevel),
          minStock: orNull(d.minStock),
          commissionEligible: d.commissionEligible,
          status: d.status,
          version: product.version,
        },
      },
      {
        onSuccess: () => {
          toast.success('Product saved');
          void refresh();
        },
        onError: (e) => toast.error(problemMessage(e)),
      },
    );

  const select = (
    label: string,
    key: keyof typeof d,
    options: { id: string; name: string }[] | undefined,
    none = 'None',
  ) => (
    <FormField label={label}>
      {(c) => (
        <NativeSelect
          {...c}
          disabled={readOnly}
          value={String(d[key])}
          onChange={(e) => setD({ ...d, [key]: e.target.value })}
        >
          <option value="">{none}</option>
          {options?.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </FormField>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Name">
            {(c) => (
              <Input
                {...c}
                disabled={readOnly}
                value={d.name}
                onChange={(e) => setD({ ...d, name: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Alternate name" hint="e.g. local-language name for receipts">
            {(c) => (
              <Input
                {...c}
                disabled={readOnly}
                value={d.alternateName}
                onChange={(e) => setD({ ...d, alternateName: e.target.value })}
              />
            )}
          </FormField>
          {select('Category', 'categoryId', categories.data?.items)}
          {select('Brand', 'brandId', brands.data?.items)}
          <FormField label="Base unit" hint="Fixed after creation">
            {(c) => (
              <Input
                {...c}
                disabled
                value={baseUnit ? `${baseUnit.code} — ${baseUnit.name}` : ''}
              />
            )}
          </FormField>
          <div />
          {select(
            'Purchase unit',
            'purchaseUnitId',
            unitOptions?.map((u) => ({ id: u.id, name: u.code })),
            'Base unit',
          )}
          {select(
            'Sale unit',
            'saleUnitId',
            unitOptions?.map((u) => ({ id: u.id, name: u.code })),
            'Base unit',
          )}
          {select('Sale tax group', 'saleTaxGroupId', taxGroups.data?.items, 'No tax')}
          {select('Purchase tax group', 'purchaseTaxGroupId', taxGroups.data?.items, 'No tax')}
          <FormField label="Reorder level">
            {(c) => (
              <Input
                {...c}
                inputMode="decimal"
                disabled={readOnly}
                value={d.reorderLevel}
                onChange={(e) => setD({ ...d, reorderLevel: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Minimum stock">
            {(c) => (
              <Input
                {...c}
                inputMode="decimal"
                disabled={readOnly}
                value={d.minStock}
                onChange={(e) => setD({ ...d, minStock: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Status">
            {(c) => (
              <NativeSelect
                {...c}
                disabled={readOnly}
                value={d.status}
                onChange={(e) => setD({ ...d, status: e.target.value as typeof d.status })}
              >
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </NativeSelect>
            )}
          </FormField>
          {d.trackExpiry ? (
            <FormField label="Shelf life (days)">
              {(c) => (
                <Input
                  {...c}
                  inputMode="numeric"
                  disabled={readOnly}
                  value={d.shelfLifeDays}
                  onChange={(e) => setD({ ...d, shelfLifeDays: e.target.value })}
                />
              )}
            </FormField>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-6 text-sm">
          {product.productType === 'STOCK' ? (
            <>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={d.trackLots}
                  onChange={(e) =>
                    setD({
                      ...d,
                      trackLots: e.target.checked,
                      trackExpiry: e.target.checked && d.trackExpiry,
                    })
                  }
                />
                Track lots
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={readOnly || !d.trackLots}
                  checked={d.trackExpiry}
                  onChange={(e) => setD({ ...d, trackExpiry: e.target.checked })}
                />
                Track expiry
              </label>
            </>
          ) : null}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={d.commissionEligible}
              onChange={(e) => setD({ ...d, commissionEligible: e.target.checked })}
            />
            Commission eligible
          </label>
        </div>
        {!readOnly ? (
          <div className="flex justify-end">
            <Button onClick={save} disabled={update.isPending || !d.name.trim()}>
              Save details
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// --- Variants, barcodes, prices ------------------------------------------------------------------
function VariantsCard({ product, readOnly }: { product: Product; readOnly: boolean }) {
  const canPrice = useCan('catalog.price.manage');
  const costsVisible = product.variants[0]?.costsVisible ?? false;
  const refresh = useRefresh();
  const createVariant = useCreateProductVariant();
  const updateVariant = useUpdateProductVariant();
  const addBarcode = useAddVariantBarcode();
  const removeBarcode = useRemoveBarcode();
  const [newVariant, setNewVariant] = useState<{
    name: string;
    sku: string;
    barcode: string;
  } | null>(null);
  const [editVariant, setEditVariant] = useState<{
    v: ProductVariant;
    name: string;
    referenceCost: string;
    status: 'ACTIVE' | 'INACTIVE';
  } | null>(null);
  const [barcodeFor, setBarcodeFor] = useState<{
    v: ProductVariant;
    barcode: string;
    unitId: string;
  } | null>(null);
  const [pricesFor, setPricesFor] = useState<ProductVariant | null>(null);
  const units = useListUnits({ pageSize: 200 });
  const done = (message: string, close: () => void) => ({
    onSuccess: () => {
      toast.success(message);
      close();
      void refresh();
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  });

  const columns: DataTableColumn<ProductVariant>[] = [
    { id: 'sku', header: 'SKU', cell: (v) => <span className="font-mono text-xs">{v.sku}</span> },
    {
      id: 'name',
      header: 'Variant',
      cell: (v) => (
        <span>
          {v.name} {v.isDefault ? <Badge tone="info">Default</Badge> : null}
        </span>
      ),
    },
    {
      id: 'barcodes',
      header: 'Barcodes',
      cell: (v) => (
        <div className="flex flex-wrap gap-1">
          {v.barcodes.map((b) => (
            <span
              key={b.id}
              className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
            >
              {b.barcode}
              {!readOnly ? (
                <button
                  type="button"
                  aria-label={`Remove barcode ${b.barcode}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeBarcode.mutate(
                      { id: b.id },
                      done('Barcode removed', () => undefined),
                    );
                  }}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ))}
          {!readOnly ? (
            <button
              type="button"
              className="text-xs text-primary underline-offset-2 hover:underline"
              onClick={(e) => {
                e.stopPropagation();
                setBarcodeFor({ v, barcode: '', unitId: '' });
              }}
            >
              + add
            </button>
          ) : null}
        </div>
      ),
    },
    {
      id: 'retail',
      header: 'Retail',
      align: 'right',
      cell: (v) => <span className="tabular-nums">{v.currentPrices.retail ?? '—'}</span>,
    },
    {
      id: 'mrp',
      header: 'MRP',
      align: 'right',
      cell: (v) => <span className="tabular-nums">{v.currentPrices.mrp ?? '—'}</span>,
    },
    ...(costsVisible
      ? [
          {
            id: 'cost',
            header: 'Ref. cost',
            align: 'right' as const,
            cell: (v: ProductVariant) => (
              <span className="tabular-nums">{v.referenceCost ?? '—'}</span>
            ),
          },
        ]
      : []),
    { id: 'status', header: 'Status', cell: (v) => <StatusPill status={v.status} /> },
    {
      id: 'actions',
      header: '',
      cell: (v) => (
        <Button
          size="sm"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation();
            setPricesFor(v);
          }}
        >
          Prices
        </Button>
      ),
    },
  ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Variants</CardTitle>
        {!readOnly ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setNewVariant({ name: '', sku: '', barcode: '' })}
          >
            <Plus aria-hidden="true" /> Add variant
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <DataTable
          label="Variants"
          columns={columns}
          rows={product.variants}
          getRowId={(v) => v.id}
          {...(!readOnly
            ? {
                onRowClick: (v: ProductVariant) =>
                  setEditVariant({
                    v,
                    name: v.name,
                    referenceCost: v.referenceCost ?? '',
                    status: v.status,
                  }),
              }
            : {})}
        />
      </CardContent>

      <EditorDialog
        open={newVariant !== null}
        onClose={() => setNewVariant(null)}
        title="Add variant"
      >
        {newVariant ? (
          <div className="flex flex-col gap-3">
            <FormField label="Name" hint="e.g. Red / Large">
              {(c) => (
                <Input
                  {...c}
                  value={newVariant.name}
                  onChange={(e) => setNewVariant({ ...newVariant, name: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="SKU" hint="Leave empty to auto-number">
              {(c) => (
                <Input
                  {...c}
                  value={newVariant.sku}
                  onChange={(e) => setNewVariant({ ...newVariant, sku: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Barcode">
              {(c) => (
                <Input
                  {...c}
                  value={newVariant.barcode}
                  onChange={(e) => setNewVariant({ ...newVariant, barcode: e.target.value })}
                />
              )}
            </FormField>
            <div className="flex justify-end">
              <Button
                disabled={createVariant.isPending || !newVariant.name.trim()}
                onClick={() =>
                  createVariant.mutate(
                    {
                      id: product.id,
                      data: {
                        name: newVariant.name,
                        ...(newVariant.sku.trim()
                          ? { sku: newVariant.sku.trim().toUpperCase() }
                          : {}),
                        ...(newVariant.barcode.trim()
                          ? { barcode: newVariant.barcode.trim() }
                          : {}),
                      },
                    },
                    done('Variant added', () => setNewVariant(null)),
                  )
                }
              >
                Add variant
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>

      <EditorDialog
        open={editVariant !== null}
        onClose={() => setEditVariant(null)}
        title={`Edit ${editVariant?.v.sku ?? ''}`}
      >
        {editVariant ? (
          <div className="flex flex-col gap-3">
            <FormField label="Name">
              {(c) => (
                <Input
                  {...c}
                  value={editVariant.name}
                  onChange={(e) => setEditVariant({ ...editVariant, name: e.target.value })}
                />
              )}
            </FormField>
            {costsVisible ? (
              <FormField label="Reference cost">
                {(c) => (
                  <MoneyInput
                    {...c}
                    value={editVariant.referenceCost}
                    onValueChange={(v) => setEditVariant({ ...editVariant, referenceCost: v })}
                  />
                )}
              </FormField>
            ) : null}
            <FormField label="Status">
              {(c) => (
                <NativeSelect
                  {...c}
                  disabled={editVariant.v.isDefault}
                  value={editVariant.status}
                  onChange={(e) =>
                    setEditVariant({
                      ...editVariant,
                      status: e.target.value as 'ACTIVE' | 'INACTIVE',
                    })
                  }
                >
                  <option value="ACTIVE">Active</option>
                  <option value="INACTIVE">Inactive</option>
                </NativeSelect>
              )}
            </FormField>
            <div className="flex justify-end">
              <Button
                disabled={updateVariant.isPending}
                onClick={() =>
                  updateVariant.mutate(
                    {
                      id: editVariant.v.id,
                      data: {
                        name: editVariant.name,
                        status: editVariant.status,
                        ...(costsVisible
                          ? { referenceCost: orNull(editVariant.referenceCost) }
                          : {}),
                        version: editVariant.v.version,
                      },
                    },
                    done('Variant saved', () => setEditVariant(null)),
                  )
                }
              >
                Save variant
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>

      <EditorDialog
        open={barcodeFor !== null}
        onClose={() => setBarcodeFor(null)}
        title={`Add barcode to ${barcodeFor?.v.sku ?? ''}`}
      >
        {barcodeFor ? (
          <div className="flex flex-col gap-3">
            <FormField label="Barcode">
              {(c) => (
                <Input
                  {...c}
                  autoFocus
                  value={barcodeFor.barcode}
                  onChange={(e) => setBarcodeFor({ ...barcodeFor, barcode: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Packaging unit" hint="For case/box barcodes; needs a unit conversion">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={barcodeFor.unitId}
                  onChange={(e) => setBarcodeFor({ ...barcodeFor, unitId: e.target.value })}
                >
                  <option value="">Base unit</option>
                  {units.data?.items
                    .filter((u) => product.unitConversions.some((x) => x.unitId === u.id))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.code}
                      </option>
                    ))}
                </NativeSelect>
              )}
            </FormField>
            <div className="flex justify-end">
              <Button
                disabled={addBarcode.isPending || barcodeFor.barcode.trim().length < 4}
                onClick={() =>
                  addBarcode.mutate(
                    {
                      id: barcodeFor.v.id,
                      data: {
                        barcode: barcodeFor.barcode.trim(),
                        unitId: barcodeFor.unitId || null,
                      },
                    },
                    done('Barcode added', () => setBarcodeFor(null)),
                  )
                }
              >
                Add barcode
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>

      <EditorDialog
        open={pricesFor !== null}
        onClose={() => setPricesFor(null)}
        title={`Prices · ${pricesFor?.sku ?? ''}`}
        wide
      >
        {pricesFor ? (
          <PricesPanel
            variant={pricesFor}
            canPrice={canPrice}
            costsVisible={costsVisible}
            onChanged={refresh}
          />
        ) : null}
      </EditorDialog>
    </Card>
  );
}

function PricesPanel({
  variant,
  canPrice,
  costsVisible,
  onChanged,
}: {
  variant: ProductVariant;
  canPrice: boolean;
  costsVisible: boolean;
  onChanged: () => unknown;
}) {
  const history = useListVariantPrices(variant.id);
  const setPrice = useSetVariantPrice();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{
    priceType: PriceType;
    amount: string;
    effectiveFrom: string;
    reason: string;
  }>({
    priceType: 'RETAIL',
    amount: '',
    effectiveFrom: todayIso(),
    reason: '',
  });
  const types = (Object.keys(PRICE_LABEL) as PriceType[]).filter(
    (t) => costsVisible || t !== 'REFERENCE_COST',
  );
  return (
    <div className="flex flex-col gap-4">
      {canPrice ? (
        <div className="grid items-end gap-3 sm:grid-cols-[10rem_8rem_10rem_1fr_auto]">
          <FormField label="Type">
            {(c) => (
              <NativeSelect
                {...c}
                value={form.priceType}
                onChange={(e) => setForm({ ...form, priceType: e.target.value as PriceType })}
              >
                {types.map((t) => (
                  <option key={t} value={t}>
                    {PRICE_LABEL[t]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Amount">
            {(c) => (
              <MoneyInput
                {...c}
                value={form.amount}
                onValueChange={(v) => setForm({ ...form, amount: v })}
              />
            )}
          </FormField>
          <FormField label="Effective from">
            {(c) => (
              <Input
                {...c}
                type="date"
                value={form.effectiveFrom}
                onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Reason">
            {(c) => (
              <Input
                {...c}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            )}
          </FormField>
          <Button
            disabled={setPrice.isPending || !form.amount || !form.effectiveFrom}
            onClick={() =>
              setPrice.mutate(
                {
                  id: variant.id,
                  data: {
                    priceType: form.priceType,
                    amount: form.amount,
                    effectiveFrom: form.effectiveFrom,
                    reason: orNull(form.reason),
                  },
                },
                {
                  onSuccess: () => {
                    toast.success('Price scheduled');
                    setForm({ ...form, amount: '', reason: '' });
                    void invalidatePaths(queryClient, [`/product-variants/${variant.id}/prices`]);
                    void onChanged();
                  },
                  onError: (e) => toast.error(problemMessage(e)),
                },
              )
            }
          >
            Set price
          </Button>
        </div>
      ) : null}
      {history.isError ? (
        <ErrorState title="Could not load prices" description={problemMessage(history.error)} />
      ) : (
        <DataTable
          label="Price history"
          loading={history.isPending}
          rows={history.data?.items ?? []}
          getRowId={(r) => r.id}
          emptyMessage="No prices yet."
          columns={[
            { id: 'type', header: 'Type', cell: (r) => PRICE_LABEL[r.priceType] },
            {
              id: 'amount',
              header: 'Amount',
              align: 'right',
              cell: (r) => <span className="tabular-nums">{r.amount}</span>,
            },
            { id: 'from', header: 'From', cell: (r) => r.effectiveFrom },
            { id: 'to', header: 'To', cell: (r) => r.effectiveTo ?? 'open' },
            { id: 'reason', header: 'Reason', cell: (r) => r.reason ?? '' },
          ]}
        />
      )}
    </div>
  );
}

// --- Unit conversions ------------------------------------------------------------------------------
function ConversionsCard({ product, readOnly }: { product: Product; readOnly: boolean }) {
  const units = useListUnits({ pageSize: 200, status: 'ACTIVE' });
  const replace = useReplaceProductUnitConversions();
  const refresh = useRefresh();
  const [rows, setRows] = useState(
    product.unitConversions.map((c) => ({ unitId: c.unitId, factor: c.factor })),
  );
  const base = units.data?.items.find((u) => u.id === product.baseUnitId);
  const options = units.data?.items.filter((u) => u.id !== product.baseUnitId) ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Units</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Base unit: <span className="font-medium text-foreground">{base?.code ?? '…'}</span>. Each
          row says how many base units one alternate unit contains.
        </p>
        {rows.map((row, i) => (
          <div key={i} className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
            <NativeSelect
              aria-label="Unit"
              disabled={readOnly}
              value={row.unitId}
              onChange={(e) =>
                setRows(rows.map((r, j) => (j === i ? { ...r, unitId: e.target.value } : r)))
              }
            >
              <option value="">Select unit…</option>
              {options.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} — {u.name}
                </option>
              ))}
            </NativeSelect>
            <Input
              aria-label="Factor"
              inputMode="decimal"
              disabled={readOnly}
              value={row.factor}
              onChange={(e) =>
                setRows(rows.map((r, j) => (j === i ? { ...r, factor: e.target.value } : r)))
              }
            />
            {!readOnly ? (
              <Button
                size="icon"
                variant="ghost"
                aria-label="Remove unit"
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ))}
        {!readOnly ? (
          <div className="flex justify-between">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRows([...rows, { unitId: '', factor: '' }])}
            >
              <Plus aria-hidden="true" /> Add unit
            </Button>
            <Button
              size="sm"
              disabled={replace.isPending || rows.some((r) => !r.unitId || !r.factor)}
              onClick={() =>
                replace.mutate(
                  { id: product.id, data: { conversions: rows } },
                  {
                    onSuccess: () => {
                      toast.success('Units saved');
                      void refresh();
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Save units
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// --- Images -----------------------------------------------------------------------------------------
function ImagesCard({ product, readOnly }: { product: Product; readOnly: boolean }) {
  const refresh = useRefresh();
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) =>
      uploadProductImage(
        product.id,
        file,
        { altText: product.name },
        { headers: { 'Content-Type': file.type } },
      ),
    onSuccess: () => {
      toast.success('Image uploaded');
      void refresh();
    },
    onError: (e) => toast.error(problemMessage(e)),
  });
  const updateImage = useUpdateProductImage();
  const removeImage = useRemoveProductImage();
  const after = (message: string) => ({
    onSuccess: () => {
      toast.success(message);
      void refresh();
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  });
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Images</CardTitle>
        {!readOnly ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label="Upload image"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) {
                  toast.error('Images may be at most 5 MB.');
                  return;
                }
                upload.mutate(file);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={upload.isPending}
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus aria-hidden="true" /> {upload.isPending ? 'Uploading…' : 'Upload'}
            </Button>
          </>
        ) : null}
      </CardHeader>
      <CardContent>
        {product.images.length === 0 ? (
          <p className="text-sm text-muted-foreground">No images. PNG, JPEG or WebP up to 5 MB.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-3">
            {product.images.map((img) => (
              <li key={img.id} className="relative overflow-hidden rounded-md border">
                <img
                  src={img.url}
                  alt={img.altText ?? product.name}
                  className="aspect-square w-full object-cover"
                  loading="lazy"
                />
                {img.isPrimary ? (
                  <span className="absolute left-1 top-1">
                    <Badge tone="info">Primary</Badge>
                  </span>
                ) : null}
                {!readOnly ? (
                  <div className="flex justify-end gap-1 p-1">
                    {!img.isPrimary ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Make primary"
                        onClick={() =>
                          updateImage.mutate(
                            { id: img.id, data: { isPrimary: true } },
                            after('Primary image set'),
                          )
                        }
                      >
                        <Star aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Remove image"
                      onClick={() => removeImage.mutate({ id: img.id }, after('Image removed'))}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
