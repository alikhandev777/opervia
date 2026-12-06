import {
  getSalesInvoice,
  useGetSalesInvoice,
  useListSalesInvoices,
  useListCustomers,
  useListSalesReturns,
  useGetSalesReturn,
  useListSalespeople,
} from '@erp/api-client';
import {
  Button,
  DataTable,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  SaleReceipt,
} from '@erp/ui';
import type { SalesReturn } from '@erp/contracts';
import { ReturnEditor } from '../../../shared/sales-return-editor.tsx';
import { BackOfficeSaleForm } from './back-office-sale-form.tsx';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan, useSession } from '../../../shared/session.tsx';

export function SalesPage({
  initialInvoiceId,
  initialAction,
}: {
  initialInvoiceId?: string | undefined;
  initialAction?: 'RETURN' | 'VOID' | undefined;
} = {}) {
  const allowed = useCan('sales.read');
  const canReturn = useCan('sales.return');
  const canVoid = useCan('sales.void') && canReturn;
  const canInvoice = useCan('sales.invoice');
  const canSell = useCan('pos.sell');
  const navigate = useNavigate();
  const [editor, setEditor] = useState<'RETURN' | 'VOID'>(
    initialAction === 'VOID' && canVoid ? 'VOID' : 'RETURN',
  );
  const [creating, setCreating] = useState<{ exchangeReturnId: string | null } | null>(null);
  const [salesperson, setSalesperson] = useState('');
  const [channel, setChannel] = useState('');
  const [tender, setTender] = useState('');
  const people = useListSalespeople({ query: { enabled: allowed } });
  const [returned, setReturned] = useState<SalesReturn | null>(null);
  const [returnId, setReturnId] = useState('');
  const [showReturn, setShowReturn] = useState(
    Boolean(
      initialInvoiceId &&
      canReturn &&
      (initialAction === 'RETURN' || (initialAction === 'VOID' && canVoid)),
    ),
  );
  const [returnPage, setReturnPage] = useState(1);
  const partiesAllowed = useCan('parties.read');
  const session = useSession();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [customer, setCustomer] = useState('');
  const [id, setId] = useState(initialInvoiceId ?? '');
  const customers = useListCustomers(
    { pageSize: 100 },
    { query: { enabled: allowed && partiesAllowed } },
  );
  const list = useListSalesInvoices(
    {
      q: q || undefined,
      fromDate: from || undefined,
      toDate: to || undefined,
      customerId: customer || undefined,
      salespersonUserId: salesperson || undefined,
      channel: (channel || undefined) as 'POS' | 'BACK_OFFICE' | undefined,
      tenderMethod: (tender || undefined) as
        'CASH' | 'CARD' | 'BANK' | 'WALLET' | 'CREDIT' | undefined,
      page,
      pageSize: 25,
    },
    { query: { enabled: allowed } },
  );
  const returns = useListSalesReturns(
    { page: returnPage, pageSize: 25 },
    { query: { enabled: allowed } },
  );
  const returnDetail = useGetSalesReturn(returnId, { query: { enabled: allowed && !!returnId } });
  const detail = useGetSalesInvoice(id, { query: { enabled: allowed && !!id } });
  function openInvoice(row: { id: string; channel: string }) {
    if (canSell && row.channel === 'POS') {
      void navigate({ to: '/pos-terminal', search: { invoice: row.id } });
      return;
    }
    setId(row.id);
    setShowReturn(false);
    setReturned(null);
  }
  async function openReturn(id: string) {
    // Older credit notes and back-office returns have no POS receipt snapshot.
    if (canSell) {
      try {
        const invoice = await getSalesInvoice(id);
        if (invoice.channel === 'POS') {
          void navigate({ to: '/pos-terminal', search: { invoice: id } });
          return;
        }
      } catch { /* keep the existing return detail for non-POS credit notes */ }
    }
    setReturnId(id);
  }
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view posted sales." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Sales history"
        description="Posted POS and back-office invoices. Reprints do not post another sale."
        actions={
          canInvoice ? (
            <Button onClick={() => setCreating({ exchangeReturnId: null })}>New sale</Button>
          ) : undefined
        }
      />
      {creating && (
        <BackOfficeSaleForm
          key={creating.exchangeReturnId ?? 'new'}
          exchangeReturnId={creating.exchangeReturnId}
          onCancel={() => setCreating(null)}
          onPosted={(invoice) => {
            setCreating(null);
            setReturned(null);
            setId(invoice.id);
          }}
        />
      )}
      <div className="grid gap-2 sm:grid-cols-4">
        <FormField label="Receipt, customer or product">
          {(c) => (
            <Input
              {...c}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          )}
        </FormField>
        <FormField label="From">
          {(c) => (
            <Input
              {...c}
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
            />
          )}
        </FormField>
        <FormField label="To">
          {(c) => (
            <Input
              {...c}
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
            />
          )}
        </FormField>
        <FormField label="Customer">
          {(c) => (
            <NativeSelect
              {...c}
              value={customer}
              onChange={(e) => {
                setCustomer(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All customers</option>
              {customers.data?.items.map((x) => (
                <option value={x.id} key={x.id}>
                  {x.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Salesperson">
          {(c) => (
            <NativeSelect
              {...c}
              value={salesperson}
              onChange={(e) => {
                setSalesperson(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Everyone</option>
              {people.data?.items.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.displayName}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Channel">
          {(c) => (
            <NativeSelect
              {...c}
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All channels</option>
              <option value="POS">POS</option>
              <option value="BACK_OFFICE">Back office</option>
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Tender">
          {(c) => (
            <NativeSelect
              {...c}
              value={tender}
              onChange={(e) => {
                setTender(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Any tender</option>
              {['CASH', 'CARD', 'BANK', 'WALLET', 'CREDIT'].map((m) => (
                <option key={m} value={m}>
                  {m === 'CREDIT' ? 'Customer credit' : m}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
      </div>
      {list.error ? (
        <ErrorState title="Sales unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Sales invoices"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          onRowClick={openInvoice}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            {
              id: 'number',
              header: 'Invoice',
              cell: (r) => <span className="font-medium">{r.documentNumber}</span>,
            },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'customer', header: 'Customer', cell: (r) => r.customerName },
            { id: 'channel', header: 'Channel', cell: (r) => r.channel },
            { id: 'salesperson', header: 'Salesperson', cell: (r) => r.salespersonName ?? '' },
            { id: 'returns', header: 'Returns', cell: (r) => r.documentNumber.startsWith('RC-') ? 'CANCELLATION' : r.grossTotal.startsWith('-') && r.returnStatus === 'FULL' ? 'VOIDED' : r.returnStatus },
            { id: 'total', header: 'Total', cell: (r) => formatAmount(r.grossTotal) },
            { id: 'paid', header: 'Paid', cell: (r) => formatAmount(r.paidTotal) },
            { id: 'credit', header: 'Credit at sale', cell: (r) => formatAmount(r.creditAmount) },
          ]}
        />
      )}
      {detail.error && (
        <ErrorState title="Invoice unavailable" description={problemMessage(detail.error)} />
      )}
      {detail.data && (
        <section className="grid gap-3">
          <h2 className="font-semibold">
            {detail.data.documentNumber} · returns: {detail.data.returnStatus}
            {detail.data.voided ? ' · VOIDED' : ''}
          </h2>
          {detail.data.exchangeReturnNumber && (
            <p>Exchange sale for return {detail.data.exchangeReturnNumber}</p>
          )}
          <SaleReceipt
            sale={detail.data}
            store={session?.activeOrganization?.name ?? 'ERP'}
            duplicate
          />
          {canReturn && !detail.data.documentNumber.startsWith('RC-') && !detail.data.totals.gross.startsWith('-') && detail.data.returnStatus !== 'FULL' && !showReturn && (
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  setEditor('RETURN');
                  setShowReturn(true);
                }}
              >
                Return items
              </Button>
              {canVoid && (
                <Button
                  variant="destructive"
                  onClick={() => {
                    setEditor('VOID');
                    setShowReturn(true);
                  }}
                >
                  Void sale
                </Button>
              )}
            </div>
          )}
          {showReturn &&
            canReturn &&
            (editor !== 'VOID' || canVoid) &&
            !detail.data.documentNumber.startsWith('RC-') && !detail.data.totals.gross.startsWith('-') && detail.data.returnStatus !== 'FULL' &&
            !detail.data.voided && (
              <ReturnEditor
                key={`${id}-${editor}`}
                mode={editor}
                invoice={detail.data}
                onPosted={(r) => {
                  setReturned(r);
                  setShowReturn(false);
                }}
              />
            )}
        </section>
      )}
      {returned && (
        <div role="status" className="grid gap-2">
          <p>
            {returned.kind === 'VOID' ? 'Void' : 'Return'} {returned.documentNumber} posted · AR
            reduced {returned.arReduction} · refunded {returned.refundTotal} · customer credit{' '}
            {returned.customerCredit}.
          </p>
          {returned.kind === 'RETURN' && (
            <div className="flex flex-wrap gap-2">
              {canSell && (
                <Button
                  variant="outline"
                  onClick={() => window.location.assign(`/pos-terminal?exchange=${returned.id}`)}
                >
                  Exchange at POS
                </Button>
              )}
              {canInvoice && (
                <Button
                  variant="outline"
                  onClick={() => setCreating({ exchangeReturnId: returned.id })}
                >
                  Exchange as back-office sale
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      <h2 className="font-semibold">Returns and credit notes</h2>
      {returns.error ? (
        <ErrorState title="Returns unavailable" description={problemMessage(returns.error)} />
      ) : (
        <DataTable
          label="Sales returns"
          rows={returns.data?.items ?? []}
          getRowId={(r) => r.id}
          onRowClick={(r) => void openReturn(r.id)}
          loading={returns.isPending}
          pagination={{
            page: returnPage,
            pageSize: 25,
            total: returns.data?.total ?? 0,
            onPageChange: setReturnPage,
          }}
          columns={[
            {
              id: 'doc',
              header: 'Return',
              cell: (r) => <span className="font-medium">{r.documentNumber}</span>,
            },
            { id: 'invoice', header: 'Invoice', cell: (r) => r.invoiceNumber ?? 'Unlinked POS return' },
            { id: 'kind', header: 'Type', cell: (r) => r.kind },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'gross', header: 'Return invoice total', cell: (r) => formatAmount(`-${r.grossTotal}`) },
            { id: 'refund', header: 'Refund', cell: (r) => formatAmount(r.refundTotal) },
          ]}
        />
      )}
      {returnDetail.error && (
        <ErrorState title="Return unavailable" description={problemMessage(returnDetail.error)} />
      )}
      {returnDetail.data && (
        <section className="rounded border p-3">
          <h3>
            {returnDetail.data.documentNumber} · {returnDetail.data.invoiceNumber ?? 'Unlinked POS return'}
          </h3>
          <p>{returnDetail.data.reason}</p>
          {returnDetail.data.kind === 'VOID' && <p>Posted void (full reversal)</p>}
          {returnDetail.data.exchangeInvoiceNumber && (
            <p>Exchanged for sale {returnDetail.data.exchangeInvoiceNumber}</p>
          )}
          <p>
            AR reduction {returnDetail.data.arReduction} · refund {returnDetail.data.refundTotal} ·
            credit {returnDetail.data.customerCredit}
          </p>
          {returnDetail.data.lines.map((l) => (
            <p key={l.id}>
              {l.description} · -{l.quantity} · {formatAmount(`-${l.gross}`)} · {l.restock ? 'Restock' : 'No restock'}
            </p>
          ))}
        </section>
      )}
    </PageContainer>
  );
}
