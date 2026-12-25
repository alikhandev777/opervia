import { createGoodsReceipt, createPurchaseInvoice, createPurchaseReturn } from '@erp/api-client';
import type { PurchaseOrder, GoodsReceipt, PurchaseInvoice, PurchaseReturn } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { Button, FormField, Input } from '@erp/ui';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { useSession } from '../../../shared/session.tsx';
import { PurchasingNumberField } from './purchasing-number-field.tsx';
export type PurchaseDetail = PurchaseOrder | GoodsReceipt | PurchaseInvoice | PurchaseReturn;
type Props =
  { source: PurchaseOrder; kind: 'receipt' } | { source: GoodsReceipt; kind: 'invoice' | 'return' };
export function ReceiptMatchForm(props: Props & { saved: (doc: PurchaseDetail) => void }) {
  const { source, kind, saved } = props;
  const minorUnits = useSession()?.activeOrganization?.currencyMinorUnits ?? 2;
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
      unitCode: 'unitCode' in l ? l.unitCode : '',
      taxAmount: 'taxAmount' in l ? l.taxAmount : null,
      taxBasisQuantity: 'acceptedQuantity' in l ? l.receivedQuantity : '0',
      availableQuantity:
        'acceptedQuantity' in l
          ? new ExactDecimal(l.acceptedQuantity).minus(l.returnedQuantity).toFixed()
          : '0',
      quantity:
        'orderedQuantity' in l
          ? ExactDecimal.max(
              0,
              new ExactDecimal(l.orderedQuantity).minus(l.receivedQuantity),
            ).toFixed()
          : kind === 'return'
            ? '0'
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
  const amount = (value: string | null) => {
    try {
      return new ExactDecimal(value || '0');
    } catch {
      return new ExactDecimal(0);
    }
  };
  const returnTotals = rows.reduce(
    (total, row) => {
      const quantity = amount(row.quantity);
      const gross = quantity.times(row.unitPrice);
      const discount = quantity.times(row.discount);
      const tax = amount(row.taxBasisQuantity).isZero()
        ? amount('0')
        : amount(row.taxAmount).times(quantity).div(row.taxBasisQuantity);
      return {
        gross: total.gross.plus(gross),
        discount: total.discount.plus(discount),
        tax: total.tax.plus(tax),
      };
    },
    { gross: amount('0'), discount: amount('0'), tax: amount('0') },
  );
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
          if (kind === 'return' && used.some((l) => amount(l.quantity).gt(l.availableQuantity)))
            throw Error('A return quantity exceeds the available quantity on its GRN line.');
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
      {kind === 'return' && (
        <p className="text-sm">
          <strong>{source.vendorName}</strong> · Source {source.documentNumber} ·{' '}
          {source.businessDate}
        </p>
      )}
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
      {kind === 'return' && (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[740px] text-left text-sm tabular-nums">
            <thead className="bg-muted/60 text-xs">
              <tr>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2 text-right">Available</th>
                <th className="px-3 py-2 text-right">Return qty</th>
                <th className="px-3 py-2 text-right">GRN rate</th>
                <th className="px-3 py-2 text-right">Disc/unit</th>
                <th className="px-3 py-2 text-right">Net</th>
                <th className="px-3 py-2 text-right">Tax</th>
                <th className="px-3 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => {
                const qty = amount(r.quantity);
                const net = qty.times(amount(r.unitPrice).minus(r.discount));
                const tax = amount(r.taxBasisQuantity).isZero()
                  ? amount('0')
                  : amount(r.taxAmount).times(qty).div(r.taxBasisQuantity);
                return (
                  <tr key={r.id}>
                    <td className="px-3 py-2">
                      <strong>{r.sku}</strong>
                      <span className="block text-xs text-muted-foreground">{r.unitCode}</span>
                    </td>
                    <td className="px-3 py-2 text-right">{r.availableQuantity}</td>
                    <td className="px-3 py-2">
                      <Input
                        aria-label={`Return quantity ${r.sku}`}
                        className="ml-auto w-24 text-right"
                        inputMode="decimal"
                        value={r.quantity}
                        onChange={(e) => change(r.id, { quantity: e.target.value })}
                      />
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatAmount(amount(r.unitPrice).toFixed())}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatAmount(amount(r.discount).toFixed())}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatAmount(net.toFixed(minorUnits))}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatAmount(tax.toFixed(minorUnits))}
                    </td>
                    <td className="px-3 py-2 text-right font-medium">
                      {formatAmount(net.plus(tax).toFixed(minorUnits))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {kind === 'return' && (
        <div className="grid justify-end gap-1 text-right text-sm tabular-nums">
          <span>Amount {formatAmount(returnTotals.gross.toFixed(minorUnits))}</span>
          <span>Discount −{formatAmount(returnTotals.discount.toFixed(minorUnits))}</span>
          <span>Tax {formatAmount(returnTotals.tax.toFixed(minorUnits))}</span>
          <strong>
            Estimated return total{' '}
            {formatAmount(
              returnTotals.gross
                .minus(returnTotals.discount)
                .plus(returnTotals.tax)
                .toFixed(minorUnits),
            )}
          </strong>
          <small className="max-w-md text-muted-foreground">
            Based on this GRN. Posting credits the vendor for invoiced goods at their original
            invoice price and tax. Uninvoiced goods reduce GRNI.
          </small>
        </div>
      )}
      {kind !== 'return' &&
        rows.map((r) => (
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
      <Button type="submit" disabled={pending}>
        Save draft {kind}
      </Button>
    </form>
  );
}
