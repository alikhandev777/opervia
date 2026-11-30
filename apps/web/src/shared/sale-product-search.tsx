import { lookupBarcode, useGetProduct, useListProducts, useListUnits } from '@erp/api-client';
import type { SaleLineInput } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
} from '@erp/ui';
import { useState } from 'react';
import { problemMessage } from './forms.ts';

/** Barcode/SKU scan plus product, variant and unit selection shared by POS and back-office sales. */
export function ProductSearch({
  add,
  disabled,
  scanRef,
  compact = false,
  onScanPending,
}: {
  add: (line: SaleLineInput, label: string) => void;
  disabled: boolean;
  scanRef: React.RefObject<HTMLInputElement | null>;
  compact?: boolean;
  onScanPending?: (pending: boolean) => void;
}) {
  const [scan, setScan] = useState('');
  const [q, setQ] = useState('');
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const products = useListProducts({ q: q || undefined, status: 'ACTIVE', pageSize: 50 });
  const detail = useGetProduct(productId, { query: { enabled: !!productId } });
  const units = useListUnits({ status: 'ACTIVE', pageSize: 200 });
  const product = detail.data;
  const activeVariants = product?.variants.filter((v) => v.status === 'ACTIVE') ?? [];
  const variant =
    activeVariants.find((v) => v.id === variantId) ??
    (compact && activeVariants.length === 1 ? activeVariants[0] : undefined);
  const image = product?.images.find((i) => i.isPrimary);
  const allowed = new Set([
    product?.baseUnitId,
    product?.saleUnitId,
    ...(product?.unitConversions.map((c) => c.unitId) ?? []),
  ]);
  async function submitScan() {
    if (!scan.trim() || scanning || disabled) return;
    setScanning(true);
    onScanPending?.(true);
    setError('');
    try {
      const hit = await lookupBarcode({ code: scan.trim() });
      add(
        { variantId: hit.variantId, unitId: hit.unitId, quantity: '1' },
        `${hit.productName} · ${hit.sku}`,
      );
      setScan('');
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      setScanning(false);
      onScanPending?.(false);
      requestAnimationFrame(() => scanRef.current?.focus());
    }
  }
  return (
    <Card>
      {!compact && (
        <CardHeader>
          <CardTitle>Scan or find product</CardTitle>
        </CardHeader>
      )}
      <CardContent
        className={
          compact
            ? 'grid items-end gap-1.5 p-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]'
            : 'grid gap-3'
        }
      >
        <form
          className={compact ? 'flex gap-2 sm:col-span-2 lg:col-span-5' : 'flex gap-2'}
          onSubmit={(e) => {
            e.preventDefault();
            void submitScan();
          }}
        >
          <Input
            ref={scanRef}
            aria-label="Scan barcode or SKU"
            value={scan}
            onChange={(e) => setScan(e.target.value)}
            disabled={disabled || scanning}
            placeholder="Scan barcode / SKU (F1)"
          />
          <Button disabled={disabled || scanning || !scan.trim()} type="submit">
            Add
          </Button>
        </form>
        {error && <ErrorState title="Barcode lookup failed" description={error} />}
        <FormField label="Search products">
          {(c) => (
            <Input {...c} value={q} onChange={(e) => setQ(e.target.value)} disabled={disabled} />
          )}
        </FormField>
        <FormField label="Product">
          {(c) => (
            <NativeSelect
              {...c}
              value={productId}
              onChange={(e) => {
                setProductId(e.target.value);
                setVariantId('');
                setUnitId('');
              }}
              disabled={disabled}
            >
              <option value="">Select product</option>
              {products.data?.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {products.error && (
          <ErrorState title="Product search failed" description={problemMessage(products.error)} />
        )}
        <FormField label="Variant">
          {(c) => (
            <NativeSelect
              {...c}
              value={variant?.id ?? ''}
              onChange={(e) => setVariantId(e.target.value)}
              disabled={disabled}
            >
              <option value="">Select variant</option>
              {activeVariants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.sku} · {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Unit">
          {(c) => (
            <NativeSelect
              {...c}
              value={unitId}
              onChange={(e) => setUnitId(e.target.value)}
              disabled={disabled}
            >
              <option value="">Default sale unit</option>
              {units.data?.items
                .filter((u) => allowed.has(u.id))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
            </NativeSelect>
          )}
        </FormField>
        {!compact && image && (
          <img
            src={image.url}
            alt={image.altText ?? product?.name ?? 'Product'}
            className="size-20 rounded object-contain"
          />
        )}
        <Button
          disabled={disabled || scanning || !variant || !product}
          onClick={() => {
            if (product && variant) {
              add(
                { variantId: variant.id, quantity: '1', unitId: unitId || null },
                `${product.name} · ${variant.sku}`,
              );
              if (compact) scanRef.current?.focus();
            }
          }}
        >
          {compact ? 'Add product' : 'Add selected product'}
        </Button>
      </CardContent>
    </Card>
  );
}
