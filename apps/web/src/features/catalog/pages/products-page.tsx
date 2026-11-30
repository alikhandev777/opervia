import {
  useCreateProduct,
  useListBrands,
  useListCategories,
  useListProducts,
  useListUnits,
} from '@erp/api-client';
import type { ProductSummary } from '@erp/contracts';
import {
  Button,
  DataTable,
  type DataTableColumn,
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ImageOff, Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';
import { EditorDialog, orUndef, StatusPill } from '../components/catalog-bits.tsx';

type ProductType = 'STOCK' | 'SERVICE' | 'NON_STOCK';
interface Draft {
  name: string;
  productType: ProductType;
  baseUnitId: string;
  categoryId: string;
  brandId: string;
  sku: string;
  barcode: string;
  retailPrice: string;
  mrp: string;
  trackLots: boolean;
  trackExpiry: boolean;
}

const EMPTY: Draft = {
  name: '',
  productType: 'STOCK',
  baseUnitId: '',
  categoryId: '',
  brandId: '',
  sku: '',
  barcode: '',
  retailPrice: '',
  mrp: '',
  trackLots: false,
  trackExpiry: false,
};

export function ProductsPage({ onOpen }: { onOpen: (id: string) => void }) {
  const canManage = useCan('catalog.manage');
  const canPrice = useCan('catalog.price.manage');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | 'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const list = useListProducts({
    page,
    pageSize: 25,
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(status ? { status } : {}),
    ...(categoryId ? { categoryId } : {}),
  });
  const categories = useListCategories({ pageSize: 200, status: 'ACTIVE' });
  const brands = useListBrands({ pageSize: 200, status: 'ACTIVE' });
  const units = useListUnits({ pageSize: 200, status: 'ACTIVE' });
  const create = useCreateProduct();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);

  const save = () => {
    if (!draft) return;
    create.mutate(
      {
        data: {
          name: draft.name,
          productType: draft.productType,
          baseUnitId: draft.baseUnitId,
          ...(draft.categoryId ? { categoryId: draft.categoryId } : {}),
          ...(draft.brandId ? { brandId: draft.brandId } : {}),
          trackLots: draft.productType === 'STOCK' && draft.trackLots,
          trackExpiry: draft.productType === 'STOCK' && draft.trackLots && draft.trackExpiry,
          defaultVariant: {
            ...(orUndef(draft.sku) ? { sku: draft.sku.trim().toUpperCase() } : {}),
            ...(orUndef(draft.barcode) ? { barcode: draft.barcode.trim() } : {}),
            ...(canPrice && orUndef(draft.retailPrice) ? { retailPrice: draft.retailPrice } : {}),
            ...(canPrice && orUndef(draft.mrp) ? { mrp: draft.mrp } : {}),
          },
        },
      },
      {
        onSuccess: (product) => {
          toast.success('Product created');
          setDraft(null);
          void invalidatePaths(queryClient, ['/products']);
          onOpen(product.id);
        },
        onError: (error) => toast.error(problemMessage(error)),
      },
    );
  };

  const categoryName = (id: string | null) =>
    categories.data?.items.find((c) => c.id === id)?.name ?? '—';
  const columns: DataTableColumn<ProductSummary>[] = [
    {
      id: 'image',
      header: '',
      cell: (p) =>
        p.primaryImageUrl ? (
          <img
            src={p.primaryImageUrl}
            alt=""
            className="size-9 rounded object-cover"
            loading="lazy"
          />
        ) : (
          <span className="flex size-9 items-center justify-center rounded bg-muted text-muted-foreground">
            <ImageOff className="size-4" aria-hidden="true" />
          </span>
        ),
    },
    { id: 'name', header: 'Product', cell: (p) => <span className="font-medium">{p.name}</span> },
    {
      id: 'sku',
      header: 'SKU',
      cell: (p) => <span className="font-mono text-xs">{p.defaultSku ?? '—'}</span>,
    },
    { id: 'type', header: 'Type', cell: (p) => p.productType.replace('_', ' ').toLowerCase() },
    { id: 'category', header: 'Category', cell: (p) => categoryName(p.categoryId) },
    { id: 'variants', header: 'Variants', align: 'right', cell: (p) => p.variantCount },
    {
      id: 'price',
      header: 'Retail',
      align: 'right',
      cell: (p) => <span className="tabular-nums">{p.retailPrice ?? '—'}</span>,
    },
    { id: 'status', header: 'Status', cell: (p) => <StatusPill status={p.status} /> },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Products"
        description="Items you buy, stock and sell. Search by name, SKU or barcode."
        actions={
          canManage ? (
            <Button
              onClick={() => setDraft({ ...EMPTY, baseUnitId: units.data?.items[0]?.id ?? '' })}
            >
              <Plus aria-hidden="true" /> New product
            </Button>
          ) : null
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_12rem_12rem]">
        <Input
          aria-label="Search products"
          placeholder="Search name, SKU or barcode"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <NativeSelect
          aria-label="Category"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">All categories</option>
          {categories.data?.items.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
          <option value="">All</option>
        </NativeSelect>
      </div>
      {list.isError ? (
        <ErrorState title="Could not load products" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Products"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(p) => p.id}
          loading={list.isPending}
          onRowClick={(p) => onOpen(p.id)}
          emptyMessage="No products match."
          {...(list.data
            ? { pagination: { page, pageSize: 25, total: list.data.total, onPageChange: setPage } }
            : {})}
        />
      )}
      <EditorDialog open={draft !== null} onClose={() => setDraft(null)} title="New product" wide>
        {draft ? (
          <div className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Name" className="sm:col-span-2">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Type">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.productType}
                    onChange={(e) =>
                      setDraft({ ...draft, productType: e.target.value as ProductType })
                    }
                  >
                    <option value="STOCK">Stock item</option>
                    <option value="SERVICE">Service</option>
                    <option value="NON_STOCK">Non-stock item</option>
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Base unit">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.baseUnitId}
                    onChange={(e) => setDraft({ ...draft, baseUnitId: e.target.value })}
                  >
                    <option value="">Select…</option>
                    {units.data?.items.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.code} — {u.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Category">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.categoryId}
                    onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
                  >
                    <option value="">None</option>
                    {categories.data?.items.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Brand">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.brandId}
                    onChange={(e) => setDraft({ ...draft, brandId: e.target.value })}
                  >
                    <option value="">None</option>
                    {brands.data?.items.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="SKU" hint="Leave empty to auto-number">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.sku}
                    onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Barcode">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.barcode}
                    onChange={(e) => setDraft({ ...draft, barcode: e.target.value })}
                  />
                )}
              </FormField>
              {canPrice ? (
                <>
                  <FormField label="Retail price">
                    {(c) => (
                      <MoneyInput
                        {...c}
                        value={draft.retailPrice}
                        onValueChange={(v) => setDraft({ ...draft, retailPrice: v })}
                      />
                    )}
                  </FormField>
                  <FormField label="MRP (optional)">
                    {(c) => (
                      <MoneyInput
                        {...c}
                        value={draft.mrp}
                        onValueChange={(v) => setDraft({ ...draft, mrp: v })}
                      />
                    )}
                  </FormField>
                </>
              ) : null}
            </div>
            {draft.productType === 'STOCK' ? (
              <div className="flex flex-wrap gap-6 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.trackLots}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        trackLots: e.target.checked,
                        trackExpiry: e.target.checked && draft.trackExpiry,
                      })
                    }
                  />
                  Track lots / batches
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!draft.trackLots}
                    checked={draft.trackExpiry}
                    onChange={(e) => setDraft({ ...draft, trackExpiry: e.target.checked })}
                  />
                  Track expiry dates
                </label>
              </div>
            ) : null}
            <div className="flex justify-end">
              <Button
                onClick={save}
                disabled={create.isPending || !draft.name.trim() || !draft.baseUnitId}
              >
                Create product
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>
    </PageContainer>
  );
}
