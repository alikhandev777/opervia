import { createGoodsReceipt, useListVendors, useListWarehouses } from '@erp/api-client';
import type { GoodsReceipt } from '@erp/contracts';
import { Button, FormField, Input, NativeSelect } from '@erp/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useSession } from '../../../shared/session.tsx';
import { StockVariantPicker } from '../../../shared/stock-variant-picker.tsx';
import { PurchasingNumberField } from './purchasing-number-field.tsx';

interface Line {
  key: string;
  variantId: string;
  receivedQuantity: string;
  rejectedQuantity: string;
  bonusQuantity: string;
  unitPrice: string;
  discount: string;
  lotNumber: string;
  expiryDate: string;
}

const blank = (): Line => ({
  key: crypto.randomUUID(),
  variantId: '',
  receivedQuantity: '1',
  rejectedQuantity: '0',
  bonusQuantity: '0',
  unitPrice: '',
  discount: '0',
  lotNumber: '',
  expiryDate: '',
});

/** Direct purchase receipt (spec §9.2): a goods receipt without a purchase order. */
export function DirectReceiptForm({ saved }: { saved: (doc: GoodsReceipt) => void }) {
  const session = useSession();
  const [vendorSearch, setVendorSearch] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [businessDate, setBusinessDate] = useState(todayIn(session?.activeOrganization?.timezone));
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const vendors = useListVendors({
    status: 'ACTIVE',
    pageSize: 50,
    ...(vendorSearch.trim() ? { q: vendorSearch.trim() } : {}),
  });
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const change = (key: string, patch: Partial<Line>) =>
    setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async () => {
    setPending(true);
    setError('');
    try {
      saved(
        await createGoodsReceipt({
          vendorId,
          warehouseId,
          businessDate,
          reference: reference.trim() || null,
          lines: lines.map((l) => ({
            variantId: l.variantId,
            receivedQuantity: l.receivedQuantity,
            rejectedQuantity: l.rejectedQuantity || '0',
            bonusQuantity: l.bonusQuantity || '0',
            unitPrice: l.unitPrice,
            discount: l.discount || '0',
            lotNumber: l.lotNumber.trim() || null,
            expiryDate: l.expiryDate || null,
          })),
        }),
      );
    } catch (err) {
      setError(problemMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Find vendor">
          {(c) => (
            <Input {...c} value={vendorSearch} onChange={(e) => setVendorSearch(e.target.value)} />
          )}
        </FormField>
        <FormField label="Vendor">
          {(c) => (
            <NativeSelect
              {...c}
              required
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
            >
              <option value="">Select vendor</option>
              {vendors.data?.items.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.code} — {v.name}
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
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              <option value="">Select warehouse</option>
              {warehouses.data?.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Receipt date">
          {(c) => (
            <Input
              {...c}
              type="date"
              required
              value={businessDate}
              onChange={(e) => setBusinessDate(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="Delivery note / reference" className="sm:col-span-2">
          {(c) => <Input {...c} value={reference} onChange={(e) => setReference(e.target.value)} />}
        </FormField>
        <PurchasingNumberField documentType="GOODS_RECEIPT" businessDate={businessDate} />
      </div>
      {lines.map((l, i) => (
        <fieldset key={l.key} className="flex flex-col gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Line {i + 1}</legend>
          <StockVariantPicker
            value={l.variantId}
            onChange={(variantId) => change(l.key, { variantId })}
          />
          <div className="grid gap-2 sm:grid-cols-4">
            {(
              [
                ['receivedQuantity', 'Received'],
                ['rejectedQuantity', 'Rejected'],
                ['bonusQuantity', 'Bonus (free)'],
                ['unitPrice', 'Unit price'],
                ['discount', 'Discount / unit'],
              ] as const
            ).map(([k, label]) => (
              <FormField key={k} label={label}>
                {(c) => (
                  <Input
                    {...c}
                    inputMode="decimal"
                    required={k === 'receivedQuantity' || k === 'unitPrice'}
                    value={l[k]}
                    onChange={(e) => change(l.key, { [k]: e.target.value })}
                  />
                )}
              </FormField>
            ))}
            <FormField label="Lot number">
              {(c) => (
                <Input
                  {...c}
                  value={l.lotNumber}
                  onChange={(e) => change(l.key, { lotNumber: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Expiry date">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={l.expiryDate}
                  onChange={(e) => change(l.key, { expiryDate: e.target.value })}
                />
              )}
            </FormField>
          </div>
          {lines.length > 1 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="self-end"
              onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
            >
              <Trash2 aria-hidden="true" /> Remove line
            </Button>
          ) : null}
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        onClick={() => setLines([...lines, blank()])}
      >
        <Plus aria-hidden="true" /> Add line
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button
        disabled={
          pending || !vendorId || !warehouseId || lines.some((l) => !l.variantId || !l.unitPrice)
        }
      >
        Save draft receipt
      </Button>
    </form>
  );
}
