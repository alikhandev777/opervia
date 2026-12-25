import { useTheme } from '../theme.tsx';
import { useListInventoryItems, useListWarehouses } from '@erp/api-client';
import { useState } from 'react';
import { Text } from 'react-native';
import { label, amount } from '../lib/format.ts';
import { useCan } from '../lib/session.tsx';
import { Button, Card, Field, Pagination, QueryState, Select } from '../ui.tsx';

export function StockScreen() {
  const { s } = useTheme();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [warehouseId, setWarehouseId] = useState('');
  const costs = useCan('inventory.cost.read');
  const warehouses = useListWarehouses({ pageSize: 200, status: 'ACTIVE' });
  const query = useListInventoryItems({
    q: search.trim() || undefined,
    warehouseId: warehouseId || undefined,
    page,
    pageSize: 25,
  });
  return (
    <>
      <Text style={s.title}>Inventory stock</Text>
      <Field
        label="Search product or SKU"
        value={search}
        onChangeText={(v) => {
          setSearch(v);
          setPage(1);
        }}
        maxLength={100}
      />
      <Select
        label="Warehouse"
        value={warehouseId}
        onChange={(v) => {
          setWarehouseId(v);
          setPage(1);
        }}
        options={[
          { value: '', label: 'All warehouses' },
          ...(warehouses.data?.items ?? []).map((w) => ({
            value: w.id,
            label: `${w.code} · ${w.name}`,
          })),
        ]}
      />
      <Button
        title="Refresh stock"
        secondary
        onPress={() => void query.refetch()}
        disabled={query.isFetching}
      />
      <QueryState query={query}>
        {query.data?.items.map((item) => (
          <Card key={item.warehouseId + item.variantId}>
            <Text style={s.heading}>{item.productName}</Text>
            <Text style={s.muted}>
              {item.sku} · {item.variantName} · {item.warehouseCode}
            </Text>
            <Text style={s.heading}>In stock: {amount(item.quantity)}</Text>
            {item.reorderLevel !== null && (
              <Text style={s.muted}>Reorder level: {amount(item.reorderLevel)}</Text>
            )}
            {costs && (
              <Text style={s.text}>
                Stock value {amount(item.value)} · Average cost {amount(item.averageCost)}
              </Text>
            )}
            {item.lots.map((lot) => (
              <Text key={lot.lotId} style={s.muted}>
                Lot {lot.lotNumber} · {amount(lot.quantity)} · {label(lot.status)} · Expiry{' '}
                {lot.expiryDate ?? 'Not set'}
              </Text>
            ))}
          </Card>
        ))}
        {!query.data?.items.length && <Text style={s.muted}>No stock matches these filters.</Text>}
        <Pagination page={page} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
    </>
  );
}
