import { createPurchaseOrder, useListVendors, useListWarehouses } from '@erp/api-client';
import type { PurchaseOrder } from '@erp/contracts';
import { Button, FormField, Input, NativeSelect } from '@erp/ui';
import { useState } from 'react';
import { todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { StockVariantPicker } from '../../../shared/stock-variant-picker.tsx';
import { PurchasingNumberField } from './purchasing-number-field.tsx';
const blank = () => ({
  key: crypto.randomUUID(),
  variantId: '',
  quantity: '1',
  unitPrice: '',
  discount: '0',
});
export function OrderForm({ saved }: { saved: (doc: PurchaseOrder) => void }) {
  const [vendor, setVendor] = useState(''),
    [warehouse, setWarehouse] = useState(''),
    [date, setDate] = useState(todayIn(undefined)),
    [rows, setRows] = useState([blank()]),
    [search, setSearch] = useState(''),
    [error, setError] = useState(''),
    [pending, setPending] = useState(false);
  const vendors = useListVendors({ status: 'ACTIVE', q: search || undefined, pageSize: 50 }),
    warehouses = useListWarehouses();
  const change = (index: number, values: Partial<ReturnType<typeof blank>>) =>
    setRows(rows.map((r, i) => (i === index ? { ...r, ...values } : r)));
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError('');
        try {
          saved(
            await createPurchaseOrder({
              businessDate: date,
              warehouseId: warehouse,
              vendorId: vendor,
              lines: rows.map(({ variantId, quantity, unitPrice, discount }) => ({
                variantId,
                quantity,
                unitPrice,
                discount,
              })),
            }),
          );
        } catch (err) {
          setError(problemMessage(err));
        } finally {
          setPending(false);
        }
      }}
    >
      <PurchasingNumberField documentType="PURCHASE_ORDER" businessDate={date} />
      <FormField label="Find vendor">
        {(c) => <Input {...c} value={search} onChange={(e) => setSearch(e.target.value)} />}
      </FormField>
      <FormField label="Vendor">
        {(c) => (
          <NativeSelect {...c} required value={vendor} onChange={(e) => setVendor(e.target.value)}>
            <option value="">Select vendor</option>
            {vendors.data?.items.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Warehouse">
        {(c) => (
          <NativeSelect
            {...c}
            required
            value={warehouse}
            onChange={(e) => setWarehouse(e.target.value)}
          >
            <option value="">Select warehouse</option>
            {warehouses.data?.items
              .filter((w) => w.status === 'ACTIVE')
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Order date">
        {(c) => (
          <Input
            {...c}
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        )}
      </FormField>
      {rows.map((r, i) => (
        <fieldset className="space-y-2 rounded border p-3" key={r.key}>
          <legend>Line {i + 1}</legend>
          <StockVariantPicker
            value={r.variantId}
            onChange={(variantId) => change(i, { variantId })}
          />
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ['quantity', 'Quantity'],
                ['unitPrice', 'Unit price'],
                ['discount', 'Discount per unit'],
              ] as const
            ).map(([k, label]) => (
              <FormField key={k} label={label}>
                {(c) => (
                  <Input
                    {...c}
                    required
                    inputMode="decimal"
                    value={r[k]}
                    onChange={(e) => change(i, { [k]: e.target.value })}
                  />
                )}
              </FormField>
            ))}
          </div>
          {rows.length > 1 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
            >
              Remove line
            </Button>
          )}
        </fieldset>
      ))}
      <Button type="button" variant="outline" onClick={() => setRows([...rows, blank()])}>
        Add line
      </Button>
      {error && <p role="alert">{error}</p>}
      <Button disabled={pending}>Save draft order</Button>
    </form>
  );
}
