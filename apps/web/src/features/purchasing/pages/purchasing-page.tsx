import {
  useListPurchaseOrders,
  useListGoodsReceipts,
  useListPurchaseInvoices,
  useListPurchaseReturns,
  getPurchaseOrder,
  getGoodsReceipt,
  getPurchaseInvoice,
  getPurchaseReturn,
  approvePurchaseOrder,
  closePurchaseOrder,
  cancelPurchaseOrder,
  cancelGoodsReceipt,
  cancelPurchaseInvoice,
  cancelPurchaseReturn,
  postGoodsReceipt,
  postPurchaseInvoice,
  postPurchaseReturn,
} from '@erp/api-client';
import type { PurchaseDocumentSummary } from '@erp/contracts';
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  DialogContent,
  ErrorState,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { invalidatePaths, usePermissions } from '../../../shared/session.tsx';
import { formatAmount, newIdempotencyKey } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { OrderForm } from './order-form.tsx';
import { DirectReceiptForm } from './direct-receipt-form.tsx';
import { ReceiptMatchForm, type PurchaseDetail } from './receipt-match-form.tsx';
const labels = {
  order: 'Purchase orders',
  receipt: 'Goods receipts',
  invoice: 'Supplier invoices',
  return: 'Purchase returns',
};
type Kind = keyof typeof labels;
const readers = {
  order: getPurchaseOrder,
  receipt: getGoodsReceipt,
  invoice: getPurchaseInvoice,
  return: getPurchaseReturn,
};
const cancels = {
  order: cancelPurchaseOrder,
  receipt: cancelGoodsReceipt,
  invoice: cancelPurchaseInvoice,
  return: cancelPurchaseReturn,
};
const perms = {
  order: 'purchasing.order.approve',
  receipt: 'purchasing.receive',
  invoice: 'purchasing.invoice',
  return: 'purchasing.return',
};
function kindOf(doc: PurchaseDetail): Kind {
  return 'supplierInvoiceNumber' in doc
    ? 'invoice'
    : 'reason' in doc
      ? 'return'
      : 'approvedAt' in doc
        ? 'order'
        : 'receipt';
}
export function PurchasingPage({ nav }: { nav?: ReactNode } = {}) {
  const [kind, setKind] = useState<Kind>('order'),
    [q, setQ] = useState(''),
    [page, setPage] = useState(1),
    [detail, setDetail] = useState<PurchaseDetail | null>(null),
    [form, setForm] = useState<Kind | 'direct' | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [key, setKey] = useState(newIdempotencyKey);
  const permsHere = usePermissions(),
    client = useQueryClient(),
    params = { page, pageSize: 25, q: q || undefined };
  const order = useListPurchaseOrders(params, { query: { enabled: kind === 'order' } }),
    receipt = useListGoodsReceipts(params, { query: { enabled: kind === 'receipt' } }),
    invoice = useListPurchaseInvoices(params, { query: { enabled: kind === 'invoice' } }),
    returns = useListPurchaseReturns(params, { query: { enabled: kind === 'return' } });
  const list = { order, receipt, invoice, return: returns }[kind];
  const show = (d: PurchaseDetail) => {
    setDetail(d);
    setKind(kindOf(d));
    setForm(null);
    setKey(newIdempotencyKey());
    setError('');
  };
  const saved = (d: PurchaseDetail) => {
    show(d);
    void invalidatePaths(client, [
      '/purchase-orders',
      '/goods-receipts',
      '/purchase-invoices',
      '/purchase-returns',
      '/inventory',
      '/open-items',
      '/reports',
      '/journal-entries',
    ]);
  };
  async function run(work: () => Promise<PurchaseDetail>, updated = true) {
    setBusy(true);
    setError('');
    try {
      const doc = await work();
      if (updated) saved(doc);
      else show(doc);
    } catch (err) {
      setError(problemMessage(err));
    } finally {
      setBusy(false);
    }
  }
  function act(action: 'approve' | 'close' | 'cancel' | 'post') {
    if (!detail) return;
    const id = detail.id,
      body = { version: detail.version },
      headers = { 'Idempotency-Key': key };
    void run(() => {
      if (action === 'approve') return approvePurchaseOrder(id, body);
      if (action === 'close') return closePurchaseOrder(id, body);
      if (action === 'cancel') return cancels[kind](id, body);
      if (kind === 'invoice') return postPurchaseInvoice(id, body, headers);
      if (kind === 'return') return postPurchaseReturn(id, body, headers);
      return postGoodsReceipt(id, body, headers);
    });
  }
  return (
    <PageContainer>
      {nav}
      <PageHeader
        title="Purchasing"
        actions={
          <div className="flex gap-2">
            {permsHere.has('purchasing.receive') && (
              <Button
                variant="outline"
                onClick={() => {
                  setDetail(null);
                  setForm('direct');
                  setError('');
                }}
              >
                Receive without order
              </Button>
            )}
            {permsHere.has('purchasing.order.manage') && (
              <Button
                onClick={() => {
                  setDetail(null);
                  setForm('order');
                  setError('');
                }}
              >
                New purchase order
              </Button>
            )}
          </div>
        }
      />
      <div className="mb-4 flex gap-3">
        <NativeSelect
          aria-label="Document type"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as Kind);
            setPage(1);
            setError('');
          }}
        >
          {Object.entries(labels).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <Input
          aria-label="Search documents"
          value={q}
          placeholder="Document number or vendor"
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>
      {list.isError ? (
        <ErrorState title="Could not load documents" description={problemMessage(list.error)} />
      ) : (
        <DataTable<PurchaseDocumentSummary>
          label={labels[kind]}
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          columns={[
            { id: 'number', header: 'Document', cell: (r) => r.documentNumber ?? 'Draft' },
            { id: 'vendor', header: 'Vendor', cell: (r) => r.vendorName },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'status', header: 'Status', cell: (r) => <Badge>{r.status}</Badge> },
            { id: 'total', header: 'Amount', cell: (r) => formatAmount(r.total) },
          ]}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          onRowClick={(r) => {
            if (!busy) void run(() => readers[kind](r.id), false);
          }}
        />
      )}
      {error && !detail && <p role="alert">{error}</p>}
      <Dialog
        open={!!detail || !!form}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDetail(null);
            setForm(null);
            setError('');
          }
        }}
      >
        <DialogContent
          title={
            form
              ? 'New ' +
                {
                  order: 'purchase order',
                  receipt: 'goods receipt',
                  invoice: 'supplier invoice',
                  return: 'purchase return',
                  direct: 'goods receipt (no order)',
                }[form]
              : (detail?.documentNumber ?? 'Draft document')
          }
          className="max-w-3xl"
        >
          {form === 'order' ? (
            <OrderForm saved={saved} />
          ) : form === 'direct' ? (
            <DirectReceiptForm saved={saved} />
          ) : form === 'receipt' && detail && 'approvedAt' in detail ? (
            <ReceiptMatchForm source={detail} kind="receipt" saved={saved} />
          ) : (form === 'invoice' || form === 'return') && detail && 'purchaseOrderId' in detail ? (
            <ReceiptMatchForm source={detail} kind={form} saved={saved} />
          ) : detail ? (
            <div className="grid gap-4">
              <div>
                <strong>{detail.vendorName}</strong> · {detail.businessDate} · {detail.status}
              </div>
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Description</th>
                    <th>Quantity</th>
                    <th>Unit price</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((l) => (
                    <tr key={l.id}>
                      <td>{l.sku}</td>
                      <td>{l.description}</td>
                      <td>
                        {'orderedQuantity' in l
                          ? l.orderedQuantity
                          : 'acceptedQuantity' in l
                            ? l.acceptedQuantity
                            : l.quantity}
                      </td>
                      <td>{'unitPrice' in l ? formatAmount(l.unitPrice) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {'grossTotal' in detail && (
                <p>
                  Invoice total {formatAmount(detail.grossTotal)} · Due {detail.dueDate}
                </p>
              )}
              {'creditTotal' in detail && <p>Vendor credit {formatAmount(detail.creditTotal)}</p>}
              <div className="flex flex-wrap gap-2">
                {detail.status === 'DRAFT' && permsHere.has(perms[kind]) && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() => act(kind === 'order' ? 'approve' : 'post')}
                    >
                      {kind === 'order' ? 'Approve order' : 'Post ' + kind}
                    </Button>
                    <Button variant="outline" disabled={busy} onClick={() => act('cancel')}>
                      Cancel draft
                    </Button>
                  </>
                )}
                {(detail.status === 'APPROVED' || detail.status === 'PARTIALLY_RECEIVED') && (
                  <>
                    {permsHere.has(perms.receipt) && (
                      <Button onClick={() => setForm('receipt')}>Receive goods</Button>
                    )}
                    {permsHere.has(perms.order) && (
                      <Button variant="outline" disabled={busy} onClick={() => act('close')}>
                        Close order
                      </Button>
                    )}
                  </>
                )}
                {kind === 'receipt' && detail.status === 'POSTED' && (
                  <>
                    {permsHere.has(perms.invoice) && (
                      <Button onClick={() => setForm('invoice')}>Match invoice</Button>
                    )}
                    {permsHere.has(perms.return) && (
                      <Button variant="outline" onClick={() => setForm('return')}>
                        Return goods
                      </Button>
                    )}
                  </>
                )}
              </div>
              {error && <p role="alert">{error}</p>}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
