import { listProducts, useListBrands, useListCategories, useListProducts } from '@erp/api-client';
import type { ListProductsParams, ProductSummary } from '@erp/contracts';
import {
  Button,
  DataTable,
  type DataTableColumn,
  ErrorState,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { FileSpreadsheet, FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan, useSession } from '../../../shared/session.tsx';
import { downloadBlob, type ExportColumn, tableToPdf, tableToXlsx } from '../../../shared/table-export.ts';
import { StatusPill } from '../components/catalog-bits.tsx';

const PAGE_SIZE = 25;
const EXPORT_PAGE_SIZE = 200;
/** Upper bound for one export (200 pages of 200). */
const EXPORT_MAX_PAGES = 200;

type Status = '' | 'ACTIVE' | 'INACTIVE';
const STATUS_LABEL: Record<Status, string> = { ACTIVE: 'Active', INACTIVE: 'Deleted (archived)', '': 'All' };

export function ProductsPage({
  onOpen,
  onCreate,
}: {
  onOpen: (id: string) => void;
  onCreate: () => void;
}) {
  const canManage = useCan('catalog.manage');
  const session = useSession();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('ACTIVE');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const filters: ListProductsParams = {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(status ? { status } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(brandId ? { brandId } : {}),
  };
  const list = useListProducts({ page, pageSize: PAGE_SIZE, ...filters });
  const lookups = { pageSize: 200, status: 'ACTIVE' } as const;
  const categories = useListCategories(lookups);
  const brands = useListBrands(lookups);

  const categoryName = (id: string | null) => categories.data?.items.find((c) => c.id === id)?.name ?? '—';
  const brandName = (id: string | null) => brands.data?.items.find((b) => b.id === id)?.name ?? '—';
  const typeLabel = (p: ProductSummary) => p.productType.replace('_', ' ').toLowerCase();
  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };

  const columns: DataTableColumn<ProductSummary>[] = [
    {
      id: 'sku',
      header: 'SKU',
      cell: (p) => <span className="font-mono text-xs">{p.defaultSku ?? '—'}</span>,
    },
    {
      id: 'name',
      header: 'Product',
      cell: (p) => <span className="font-medium">{p.name}</span>,
    },
    { id: 'type', header: 'Type', cell: typeLabel },
    { id: 'category', header: 'Category', cell: (p) => categoryName(p.categoryId) },
    { id: 'brand', header: 'Brand', cell: (p) => brandName(p.brandId) },
    { id: 'variants', header: 'Variants', align: 'right', cell: (p) => p.variantCount },
    {
      id: 'price',
      header: 'Retail',
      align: 'right',
      cell: (p) => <span className="tabular-nums">{p.retailPrice ?? '—'}</span>,
    },
    { id: 'status', header: 'Status', cell: (p) => <StatusPill status={p.status} /> },
  ];

  const exportColumns: ExportColumn<ProductSummary>[] = [
    { header: 'SKU', value: (p) => p.defaultSku, width: 18 },
    { header: 'Product', value: (p) => p.name, width: 42 },
    { header: 'Type', value: typeLabel, width: 10 },
    { header: 'Category', value: (p) => (p.categoryId ? categoryName(p.categoryId) : null), width: 18 },
    { header: 'Brand', value: (p) => (p.brandId ? brandName(p.brandId) : null), width: 18 },
    { header: 'Variants', value: (p) => p.variantCount, kind: 'integer', width: 9 },
    { header: 'Retail', value: (p) => p.retailPrice, kind: 'money', width: 12 },
    { header: 'Status', value: (p) => (p.status === 'ACTIVE' ? 'Active' : 'Archived'), width: 10 },
  ];

  // Exports every product matching the current filters, not just the page on screen.
  async function exportProducts(format: 'xlsx' | 'pdf') {
    setExporting(format);
    try {
      const rows: ProductSummary[] = [];
      for (let p = 1; p <= EXPORT_MAX_PAGES; p++) {
        const result = await listProducts({ ...filters, page: p, pageSize: EXPORT_PAGE_SIZE });
        rows.push(...result.items);
        if (result.items.length < EXPORT_PAGE_SIZE || rows.length >= result.total) break;
      }
      const now = new Date();
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const subtitle = [
        session?.activeOrganization?.name,
        q.trim() && `Search: "${q.trim()}"`,
        categoryId && `Category: ${categoryName(categoryId)}`,
        brandId && `Brand: ${brandName(brandId)}`,
        `Status: ${STATUS_LABEL[status]}`,
        `${rows.length} products`,
        `Exported ${stamp} ${now.toTimeString().slice(0, 5)}`,
      ]
        .filter(Boolean)
        .join('  ·  ');
      const table = { title: 'Products', subtitle, columns: exportColumns, rows };
      downloadBlob(format === 'xlsx' ? tableToXlsx(table) : tableToPdf(table), `products-${stamp}.${format}`);
    } catch (e) {
      toast.error(`Export failed: ${problemMessage(e)}`);
    } finally {
      setExporting(null);
    }
  }

  const noRows = !list.data || list.data.total === 0;

  return (
    <PageContainer>
      <PageHeader
        title="Products"
        description="Items you buy, stock and sell. Search by name, SKU or barcode."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={exporting !== null || noRows} onClick={() => void exportProducts('xlsx')}>
              <FileSpreadsheet aria-hidden="true" /> {exporting === 'xlsx' ? 'Exporting…' : 'Excel'}
            </Button>
            <Button variant="outline" disabled={exporting !== null || noRows} onClick={() => void exportProducts('pdf')}>
              <FileText aria-hidden="true" /> {exporting === 'pdf' ? 'Exporting…' : 'PDF'}
            </Button>
            {canManage && (
              <Button onClick={onCreate}>
                <Plus aria-hidden="true" /> New product
              </Button>
            )}
          </div>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_12rem_12rem_12rem]">
        <Input
          aria-label="Search products"
          placeholder="Search name, SKU or barcode"
          value={q}
          onChange={(e) => filter(setQ)(e.target.value)}
        />
        <NativeSelect aria-label="Category" value={categoryId} onChange={(e) => filter(setCategoryId)(e.target.value)}>
          <option value="">All categories</option>
          {categories.data?.items.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Brand" value={brandId} onChange={(e) => filter(setBrandId)(e.target.value)}>
          <option value="">All brands</option>
          {brands.data?.items.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Status"
          value={status}
          onChange={(e) => filter(setStatus)(e.target.value as Status)}
        >
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Deleted (archived)</option>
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
            ? { pagination: { page, pageSize: PAGE_SIZE, total: list.data.total, onPageChange: setPage } }
            : {})}
        />
      )}
    </PageContainer>
  );
}
