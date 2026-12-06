import { createGoodsReceipt, createPurchaseInvoice, createPurchaseReturn } from '@erp/api-client';
import type { PurchaseOrder, GoodsReceipt, PurchaseInvoice, PurchaseReturn } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { Button, FormField, Input } from '@erp/ui';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { todayIn } from '../../../shared/format.ts';
import { PurchasingNumberField } from './purchasing-number-field.tsx';
export type PurchaseDetail = PurchaseOrder | GoodsReceipt | PurchaseInvoice | PurchaseReturn;
type Props =
  { source: PurchaseOrder; kind: 'receipt' } | { source: GoodsReceipt; kind: 'invoice' | 'return' };
export function ReceiptMatchForm(props: Props & { saved: (doc: PurchaseDetail) => void }) {
  const { source, kind, saved } = props;
  const [date, setDate] = useState(todayIn(undefined)),
    [reference, setReference] = useState(''),
    [error, setError] = useState(''),
    [pending, setPending] = useState(false);
  const [rows, setRows] = useState(() =>
    source.lines.map((l) => ({
      id: l.id,
      sku: l.sku,
      variantId: l.variantId,
      unitId: l.unitId,
      taxGroupId: l.taxGroupId,
      unitPrice: l.unitPrice,
      discount: l.discount,
      quantity:
        'orderedQuantity' in l
          ? ExactDecimal.max(
              0,
              new ExactDecimal(l.orderedQuantity).minus(l.receivedQuantity),
            ).toFixed()
          : kind === 'return'
            ? new ExactDecimal(l.acceptedQuantity).minus(l.returnedQuantity).toFixed()
            : l.invoiceableQuantity,
      lotNumber: '',
      expiryDate: '',
      bonus: '0',
      rejected: '0',
    })),
  );
  type Row = (typeof rows)[number];
  const change = (id: string, values: Partial<Row>) =>
    setRows(rows.map((l) => (l.id === id ? { ...l, ...values } : l)));
  return (
    <form
      className="grid gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        setPending(true);
        try {
          const used = rows.filter(
            (l) => l.quantity.trim() !== '' && !new ExactDecimal(l.quantity).isZero(),
          );
          if (!used.length) throw Error('Enter a quantity on at least one line.');
          if (props.kind === 'receipt')
            saved(
              await createGoodsReceipt({
                businessDate: date,
                warehouseId: props.source.warehouseId,
                vendorId: source.vendorId,
                purchaseOrderId: source.id,
                lines: used.map((l) => ({
                  variantId: l.variantId,
                  purchaseOrderLineId: l.id,
                  unitId: l.unitId,
                  receivedQuantity: l.quantity,
                  unitPrice: l.unitPrice,
                  discount: l.discount,
                  taxGroupId: l.taxGroupId,
                  lotNumber: l.lotNumber || null,
                  expiryDate: l.expiryDate || null,
                  rejectedQuantity: l.rejected,
                  bonusQuantity: l.bonus,
                })),
              }),
            );
          else if (kind === 'invoice')
            saved(
              await createPurchaseInvoice({
                businessDate: date,
                vendorId: source.vendorId,
                supplierInvoiceNumber: reference,
                lines: used.map((l) => ({
                  goodsReceiptLineId: l.id,
                  quantity: l.quantity,
                  unitPrice: l.unitPrice,
                  discount: l.discount,
                  taxGroupId: l.taxGroupId,
                })),
              }),
            );
          else
            saved(
              await createPurchaseReturn({
                goodsReceiptId: source.id,
                businessDate: date,
                reason: reference,
                lines: used.map((l) => ({ goodsReceiptLineId: l.id, quantity: l.quantity })),
              }),
            );
        } catch (err) {
          setError(problemMessage(err));
        } finally {
          setPending(false);
        }
      }}
    >
      <FormField label="Business date">
        {(c) => (
          <Input
            {...c}
            required
            type="date"
            min={source.businessDate}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        )}
      </FormField>
      {kind === 'receipt' && (
        <PurchasingNumberField documentType="GOODS_RECEIPT" businessDate={date} />
      )}
      {kind !== 'receipt' && (
        <FormField label={kind === 'invoice' ? 'Supplier invoice number' : 'Return reason'}>
          {(c) => (
            <Input
              {...c}
              required
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          )}
        </FormField>
      )}
      {rows.map((r) => (
        <fieldset className="grid gap-2 rounded border p-3 sm:grid-cols-2" key={r.id}>
          <legend>{r.sku}</legend>
          <FormField label="Quantity">
            {(c) => (
              <Input
                {...c}
                inputMode="decimal"
                value={r.quantity}
                onChange={(e) => change(r.id, { quantity: e.target.value })}
              />
            )}
          </FormField>
          {kind !== 'return' && (
            <FormField label="Unit price">
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  value={r.unitPrice}
                  onChange={(e) => change(r.id, { unitPrice: e.target.value })}
                />
              )}
            </FormField>
          )}
          {kind === 'receipt' &&
            (
              [
                ['lotNumber', 'Lot number', 'text'],
                ['expiryDate', 'Expiry date', 'date'],
                ['rejected', 'Rejected quantity', 'text'],
                ['bonus', 'Bonus quantity', 'text'],
              ] as const
            ).map(([key, label, type]) => (
              <FormField label={label} key={key}>
                {(c) => (
                  <Input
                    {...c}
                    type={type}
                    value={r[key]}
                    onChange={(e) => change(r.id, { [key]: e.target.value })}
                  />
                )}
              </FormField>
            ))}
        </fieldset>
      ))}
      {error && <p role="alert">{error}</p>}
      <Button disabled={pending}>Save draft {kind}</Button>
    </form>
  );
}
