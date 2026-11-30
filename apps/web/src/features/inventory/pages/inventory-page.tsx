import { useListInventoryItems, useListStockMovements, useListExpiringLots } from '@erp/api-client';
import { DataTable, ErrorState, Input, NativeSelect, PageContainer, PageHeader } from '@erp/ui';
import { useState } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { StockDocuments, type StockKind } from './stock-documents.tsx';
export function InventoryPage() {
  const [view, setView] = useState<'stock' | 'movements' | 'expiry' | StockKind>('stock'),
    [q, setQ] = useState(''),
    [page, setPage] = useState(1),
    [before, setBefore] = useState('');
  const costs = useCan('inventory.cost.read');
  const stock = useListInventoryItems(
      { page, pageSize: 25, q: q || undefined },
      { query: { enabled: view === 'stock' } },
    ),
    moves = useListStockMovements(
      { page, pageSize: 25 },
      { query: { enabled: view === 'movements' } },
    ),
    expiry = useListExpiringLots(
      { expiringBefore: before || undefined },
      { query: { enabled: view === 'expiry' } },
    );
  const error =
    view === 'stock'
      ? stock.error
      : view === 'movements'
        ? moves.error
        : view === 'expiry'
          ? expiry.error
          : null;
  return (
    <PageContainer>
      <PageHeader title="Inventory" />
      <div className="mb-4 flex gap-3">
        <NativeSelect
          aria-label="Inventory view"
          value={view}
          onChange={(e) => {
            setView(e.target.value as typeof view);
            setPage(1);
          }}
        >
          {Object.entries({
            stock: 'Stock on hand',
            movements: 'Stock movements',
            expiry: 'Expiring lots',
            adjustment: 'Stock adjustments',
            transfer: 'Warehouse transfers',
            count: 'Stock counts',
          }).map(([id, name]) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </NativeSelect>
        {view === 'stock' && (
          <Input
            aria-label="Search stock"
            placeholder="Product or SKU"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        )}
        {view === 'expiry' && (
          <Input
            aria-label="Expiring before"
            type="date"
            value={before}
            onChange={(e) => setBefore(e.target.value)}
          />
        )}
      </div>
      {error ? (
        <ErrorState title="Could not load inventory" description={problemMessage(error)} />
      ) : view === 'stock' ? (
        <DataTable
          label="Stock on hand"
          rows={stock.data?.items ?? []}
          loading={stock.isPending}
          getRowId={(r) => r.warehouseId + r.variantId}
          pagination={{ page, pageSize: 25, total: stock.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'sku', header: 'SKU', cell: (r) => r.sku },
            { id: 'product', header: 'Product', cell: (r) => r.productName },
            { id: 'warehouse', header: 'Warehouse', cell: (r) => r.warehouseCode },
            { id: 'quantity', header: 'On hand', cell: (r) => r.quantity },
            {
              id: 'lots',
              header: 'Lots',
              cell: (r) => r.lots.map((l) => l.lotNumber + ' (' + l.quantity + ')').join(', '),
            },
            ...(costs
              ? [
                  {
                    id: 'value',
                    header: 'Stock value',
                    cell: (r: { value: string | null }) => formatAmount(r.value),
                  },
                ]
              : []),
          ]}
        />
      ) : view === 'movements' ? (
        <DataTable
          label="Stock movements"
          rows={moves.data?.items ?? []}
          loading={moves.isPending}
          getRowId={(r) => r.id}
          pagination={{ page, pageSize: 25, total: moves.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'doc', header: 'Document', cell: (r) => r.documentNumber },
            { id: 'type', header: 'Movement', cell: (r) => r.movementType },
            { id: 'sku', header: 'SKU', cell: (r) => r.sku },
            { id: 'wh', header: 'Warehouse', cell: (r) => r.warehouseCode },
            { id: 'qty', header: 'Quantity', cell: (r) => r.quantity },
          ]}
        />
      ) : view === 'expiry' ? (
        <DataTable
          label="Expiring lots"
          rows={expiry.data?.items ?? []}
          loading={expiry.isPending}
          getRowId={(r) => r.warehouseId + r.lotId}
          columns={[
            { id: 'sku', header: 'SKU', cell: (r) => r.sku },
            { id: 'lot', header: 'Lot', cell: (r) => r.lotNumber },
            { id: 'date', header: 'Expiry date', cell: (r) => r.expiryDate },
            { id: 'warehouse', header: 'Warehouse', cell: (r) => r.warehouseCode },
            { id: 'qty', header: 'On hand', cell: (r) => r.quantity },
          ]}
        />
      ) : (
        <StockDocuments key={view} kind={view} />
      )}
    </PageContainer>
  );
}
