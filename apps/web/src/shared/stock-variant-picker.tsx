import { useGetProduct, useListProducts } from '@erp/api-client';
import { FormField, Input, NativeSelect } from '@erp/ui';
import { useState } from 'react';
export function StockVariantPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const [search, setSearch] = useState(''),
    [product, setProduct] = useState('');
  const products = useListProducts({ q: search || undefined, status: 'ACTIVE', pageSize: 50 });
  const detail = useGetProduct(product, { query: { enabled: !!product } });
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <FormField label="Find product">
        {(c) => (
          <Input
            {...c}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or SKU"
          />
        )}
      </FormField>
      <FormField label="Product">
        {(c) => (
          <NativeSelect
            {...c}
            value={product}
            onChange={(e) => {
              setProduct(e.target.value);
              onChange('');
            }}
          >
            <option value="">Select product</option>
            {products.data?.items
              .filter((p) => p.productType === 'STOCK')
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Variant">
        {(c) => (
          <NativeSelect {...c} required value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">Select variant</option>
            {detail.data?.variants
              .filter((v) => v.status === 'ACTIVE')
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.sku} · {v.name}
                </option>
              ))}
          </NativeSelect>
        )}
      </FormField>
    </div>
  );
}
