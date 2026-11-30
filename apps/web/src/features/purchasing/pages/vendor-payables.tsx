import { useListOpenItems, useListVendors } from '@erp/api-client';
import type { OpenItem } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  ErrorState,
  FormField,
  NativeSelect,
} from '@erp/ui';
import { useState } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

/**
 * Vendor payables from the AP subledger (open items). Positive = owed to the vendor; negative =
 * vendor credit from a billed return. Settlement arrives with treasury (Phase 5).
 */
export function VendorPayables() {
  const [partyId, setPartyId] = useState('');
  const [status, setStatus] = useState<'OPEN' | 'CLOSED' | ''>('OPEN');
  const [page, setPage] = useState(1);
  const vendors = useListVendors({ pageSize: 200 });
  const items = useListOpenItems({
    kind: 'AP',
    page,
    pageSize: 50,
    ...(partyId ? { partyId } : {}),
    ...(status ? { status } : {}),
  });
  const outstanding = (items.data?.items ?? []).reduce(
    (s, i) => s.plus(i.outstandingAmount),
    new ExactDecimal(0),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Vendor payables</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Vendor">
            {(c) => (
              <NativeSelect
                {...c}
                value={partyId}
                onChange={(e) => {
                  setPartyId(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All vendors</option>
                {vendors.data?.items.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.code} — {v.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Status">
            {(c) => (
              <NativeSelect
                {...c}
                value={status}
                onChange={(e) => setStatus(e.target.value as typeof status)}
              >
                <option value="OPEN">Open</option>
                <option value="CLOSED">Closed</option>
                <option value="">All</option>
              </NativeSelect>
            )}
          </FormField>
        </div>
        {items.isError ? (
          <ErrorState title="Could not load payables" description={problemMessage(items.error)} />
        ) : (
          <DataTable<OpenItem>
            label="Vendor open items"
            rows={items.data?.items ?? []}
            getRowId={(i) => i.id}
            loading={items.isPending}
            emptyMessage="No payables."
            {...(items.data
              ? {
                  pagination: {
                    page,
                    pageSize: 50,
                    total: items.data.total,
                    onPageChange: setPage,
                  },
                }
              : {})}
            footer={
              <span className="font-medium">
                Outstanding on this page:{' '}
                <span className="tabular-nums">{formatAmount(outstanding.toFixed(2))}</span>
              </span>
            }
            columns={[
              { id: 'vendor', header: 'Vendor', cell: (i) => `${i.partyCode} — ${i.partyName}` },
              {
                id: 'doc',
                header: 'Document',
                cell: (i) => <span className="font-mono text-xs">{i.documentNumber}</span>,
              },
              { id: 'ref', header: 'Supplier ref.', cell: (i) => i.reference ?? '' },
              { id: 'date', header: 'Date', cell: (i) => i.documentDate },
              { id: 'due', header: 'Due', cell: (i) => i.dueDate },
              {
                id: 'type',
                header: '',
                cell: (i) =>
                  i.originalAmount.startsWith('-') ? (
                    <Badge tone="info">Vendor credit</Badge>
                  ) : null,
              },
              {
                id: 'amount',
                header: 'Amount',
                align: 'right',
                cell: (i) => <span className="tabular-nums">{formatAmount(i.originalAmount)}</span>,
              },
              {
                id: 'outstanding',
                header: 'Outstanding',
                align: 'right',
                cell: (i) => (
                  <span className="tabular-nums">{formatAmount(i.outstandingAmount)}</span>
                ),
              },
            ]}
          />
        )}
      </CardContent>
    </Card>
  );
}
