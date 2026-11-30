import {
  createPurchaseInvoice,
  postPurchaseInvoice,
  useListUninvoicedReceiptLines,
  useListVendors,
} from '@erp/api-client';
import type { UninvoicedReceiptLine } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

interface Pick {
  selected: boolean;
  quantity: string;
  unitPrice: string;
  discount: string;
}

/**
 * Unmatched GRNI (spec §9.2 "unmatched GRNI and invoice matching screens"): every posted receipt
 * line of a vendor still open for invoicing; one supplier invoice may match several receipts.
 */
export function GrniMatching() {
  const session = useSession();
  const canInvoice = useCan('purchasing.invoice');
  const queryClient = useQueryClient();
  const [vendorSearch, setVendorSearch] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('');
  const [businessDate, setBusinessDate] = useState(todayIn(session?.activeOrganization?.timezone));
  const [postNow, setPostNow] = useState(true);
  const [pending, setPending] = useState(false);
  const vendors = useListVendors({
    status: 'ACTIVE',
    pageSize: 50,
    ...(vendorSearch.trim() ? { q: vendorSearch.trim() } : {}),
  });
  const lines = useListUninvoicedReceiptLines(
    { vendorId },
    { query: { enabled: Boolean(vendorId) } },
  );

  const pickOf = (l: UninvoicedReceiptLine): Pick =>
    picks[l.goodsReceiptLineId] ?? {
      selected: false,
      quantity: l.invoiceableQuantity,
      unitPrice: l.unitPrice,
      discount: l.discount,
    };
  const setPick = (l: UninvoicedReceiptLine, patch: Partial<Pick>) =>
    setPicks({ ...picks, [l.goodsReceiptLineId]: { ...pickOf(l), ...patch } });
  const chosen = (lines.data?.items ?? []).filter((l) => pickOf(l).selected);
  const preview = chosen.reduce((sum, l) => {
    const p = pickOf(l);
    try {
      return sum.plus(
        new ExactDecimal(p.unitPrice || '0').minus(p.discount || '0').times(p.quantity || '0'),
      );
    } catch {
      return sum;
    }
  }, new ExactDecimal(0));

  const submit = async () => {
    setPending(true);
    try {
      let invoice = await createPurchaseInvoice({
        vendorId,
        supplierInvoiceNumber: supplierInvoiceNumber.trim(),
        businessDate,
        lines: chosen.map((l) => {
          const p = pickOf(l);
          return {
            goodsReceiptLineId: l.goodsReceiptLineId,
            quantity: p.quantity,
            unitPrice: p.unitPrice,
            discount: p.discount || '0',
          };
        }),
      });
      if (postNow)
        invoice = await postPurchaseInvoice(
          invoice.id,
          { version: invoice.version },
          { 'Idempotency-Key': newIdempotencyKey() },
        );
      toast.success(postNow ? `Invoice ${invoice.documentNumber} posted` : 'Draft invoice saved');
      setPicks({});
      setSupplierInvoiceNumber('');
      void invalidatePaths(queryClient, [
        '/goods-receipt-lines',
        '/purchase-invoices',
        '/goods-receipts',
        '/open-items',
        '/journal-entries',
        '/reports',
      ]);
    } catch (err) {
      toast.error(problemMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Uninvoiced receipts (GRNI)</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Find vendor">
            {(c) => (
              <Input
                {...c}
                value={vendorSearch}
                onChange={(e) => setVendorSearch(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Vendor">
            {(c) => (
              <NativeSelect
                {...c}
                value={vendorId}
                onChange={(e) => {
                  setVendorId(e.target.value);
                  setPicks({});
                }}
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
        </div>
        {!vendorId ? (
          <p className="text-sm text-muted-foreground">
            Choose a vendor to see received goods not yet invoiced.
          </p>
        ) : lines.isError ? (
          <ErrorState
            title="Could not load receipt lines"
            description={problemMessage(lines.error)}
          />
        ) : (
          <DataTable<UninvoicedReceiptLine>
            label="Uninvoiced receipt lines"
            rows={lines.data?.items ?? []}
            getRowId={(l) => l.goodsReceiptLineId}
            loading={lines.isPending}
            emptyMessage="Everything received from this vendor is invoiced."
            columns={[
              {
                id: 'pick',
                header: '',
                cell: (l) => (
                  <input
                    type="checkbox"
                    aria-label={`Match ${l.sku} from ${l.goodsReceiptNumber}`}
                    disabled={!canInvoice}
                    checked={pickOf(l).selected}
                    onChange={(e) => setPick(l, { selected: e.target.checked })}
                  />
                ),
              },
              {
                id: 'grn',
                header: 'Receipt',
                cell: (l) => <span className="font-mono text-xs">{l.goodsReceiptNumber}</span>,
              },
              { id: 'date', header: 'Date', cell: (l) => l.businessDate },
              { id: 'item', header: 'Item', cell: (l) => `${l.sku} · ${l.description}` },
              {
                id: 'open',
                header: 'Open qty',
                align: 'right',
                cell: (l) => `${l.invoiceableQuantity} ${l.unitCode}`,
              },
              {
                id: 'grni',
                header: 'GRNI value',
                align: 'right',
                cell: (l) => formatAmount(l.provisionalValue),
              },
              {
                id: 'qty',
                header: 'Invoice qty',
                cell: (l) => (
                  <Input
                    aria-label={`Invoice quantity ${l.sku}`}
                    className="w-24"
                    inputMode="decimal"
                    disabled={!pickOf(l).selected}
                    value={pickOf(l).quantity}
                    onChange={(e) => setPick(l, { quantity: e.target.value })}
                  />
                ),
              },
              {
                id: 'price',
                header: 'Invoice price',
                cell: (l) => (
                  <Input
                    aria-label={`Invoice price ${l.sku}`}
                    className="w-28"
                    inputMode="decimal"
                    disabled={!pickOf(l).selected}
                    value={pickOf(l).unitPrice}
                    onChange={(e) => setPick(l, { unitPrice: e.target.value })}
                  />
                ),
              },
            ]}
          />
        )}
        {canInvoice && chosen.length ? (
          <div className="grid items-end gap-3 rounded-md border p-3 sm:grid-cols-[1fr_10rem_auto_auto]">
            <FormField label="Supplier invoice number">
              {(c) => (
                <Input
                  {...c}
                  value={supplierInvoiceNumber}
                  onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="Invoice date">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={businessDate}
                  onChange={(e) => setBusinessDate(e.target.value)}
                />
              )}
            </FormField>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input
                type="checkbox"
                checked={postNow}
                onChange={(e) => setPostNow(e.target.checked)}
              />{' '}
              Post now
            </label>
            <Button
              disabled={pending || !supplierInvoiceNumber.trim()}
              onClick={() => void submit()}
            >
              {postNow ? 'Create and post invoice' : 'Save draft invoice'}
            </Button>
            <p className="text-xs text-muted-foreground sm:col-span-4">
              {chosen.length} line(s) · net before tax {formatAmount(preview.toFixed(2))}. Tax and
              any price variance against GRNI are calculated on posting.
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
