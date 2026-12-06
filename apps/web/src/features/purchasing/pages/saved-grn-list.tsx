import { useListGoodsReceipts, useListVendors } from '@erp/api-client';
import type { ListGoodsReceiptsParams } from '@erp/contracts';
import { Button, Card, CardContent, FormField, Input, NativeSelect, DialogContent } from '@erp/ui';
import { useState } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

const statusLabel: Record<string, string> = {
  DRAFT: 'Draft / held',
  POSTED: 'Posted',
  CANCELLED: 'Cancelled',
};
const PAGE_SIZE = 50;

/** Saved GRNs, filtered by vendor, date range and status; a row opens in the GRN page. */
export function SavedGrnList({ onSelect }: { onSelect: (id: string) => void }) {
  const [vendorId, setVendorId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [status, setStatus] = useState<'' | 'DRAFT' | 'POSTED' | 'CANCELLED'>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);

  const vendors = useListVendors({ pageSize: 200 });
  const params: ListGoodsReceiptsParams = {
    page,
    pageSize: PAGE_SIZE,
    ...(vendorId ? { vendorId } : {}),
    ...(fromDate ? { fromDate } : {}),
    ...(toDate ? { toDate } : {}),
    ...(status ? { status } : {}),
    ...(q.trim() ? { q: q.trim() } : {}),
  };
  const list = useListGoodsReceipts(params);
  const filter =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setter(v);
      setPage(1);
    };
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <DialogContent
      title="Saved GRNs"
      className="max-w-6xl"
      description="Filter receipts and select one to open it."
    >
      <Card className="mb-4">
        <CardContent className="grid gap-3 py-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_10rem_10rem_10rem_minmax(0,1fr)]">
          <FormField label="Vendor">
            {(c) => (
              <NativeSelect
                {...c}
                value={vendorId}
                onChange={(e) => filter(setVendorId)(e.target.value)}
              >
                <option value="">All vendors</option>
                {vendors.data?.items.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.code})
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="From">
            {(c) => (
              <Input
                {...c}
                type="date"
                value={fromDate}
                max={toDate || undefined}
                onChange={(e) => filter(setFromDate)(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="To">
            {(c) => (
              <Input
                {...c}
                type="date"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => filter(setToDate)(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Status">
            {(c) => (
              <NativeSelect
                {...c}
                value={status}
                onChange={(e) => filter(setStatus)(e.target.value as typeof status)}
              >
                <option value="">All</option>
                <option value="DRAFT">Draft / held</option>
                <option value="POSTED">Posted</option>
                <option value="CANCELLED">Cancelled</option>
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Search">
            {(c) => (
              <Input
                {...c}
                type="search"
                placeholder="GRN number, vendor or reference"
                maxLength={100}
                value={q}
                onChange={(e) => filter(setQ)(e.target.value)}
              />
            )}
          </FormField>
        </CardContent>
      </Card>

      {list.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {problemMessage(list.error)}
        </p>
      ) : (
        <div className="scrollbar-brand overflow-auto rounded-md border bg-card">
          <table aria-label="Saved GRNs" className="w-full min-w-[760px] text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">GRN no.</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Vendor</th>
                <th className="px-3 py-2">Delivery note / reference</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {list.isPending ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              ) : !list.data.items.length ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                    No GRNs match these filters.
                  </td>
                </tr>
              ) : (
                list.data.items.map((d) => (
                  <tr
                    key={d.id}
                    tabIndex={0}
                    aria-label={`Open GRN ${d.documentNumber ?? 'draft'} from ${d.vendorName}`}
                    className="cursor-pointer border-t hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--primary)]"
                    onClick={() => onSelect(d.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(d.id);
                      }
                    }}
                  >
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                      {d.documentNumber ?? '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{d.businessDate}</td>
                    <td className="px-3 py-2 font-medium">{d.vendorName}</td>
                    <td className="px-3 py-2 text-muted-foreground">{d.reference ?? ''}</td>
                    <td className="px-3 py-2">
                      <span
                        className={
                          d.status === 'POSTED'
                            ? 'rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary'
                            : 'rounded bg-muted px-1.5 py-0.5 text-xs'
                        }
                      >
                        {statusLabel[d.status] ?? d.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {d.total ? formatAmount(d.total) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {list.data && list.data.total > PAGE_SIZE && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground">
            Page {page} of {pages} · {list.data.total} GRNs
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </DialogContent>
  );
}
