import {
  exportReportTable,
  useGetReportTable,
  useListReports,
  useListWarehouses,
} from '@erp/api-client';
import type { ReportDefinition, ReportTable } from '@erp/contracts';
import {
  Button,
  DataTable,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useState } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan, useSession } from '../../../shared/session.tsx';

type Cell = string | null | undefined;
const CATEGORY: Record<ReportDefinition['category'], string> = {
  SALES: 'Sales',
  INVENTORY: 'Inventory',
  PURCHASING: 'Purchasing',
  ACCOUNTING: 'Accounting',
  PAYROLL: 'HR and payroll',
  RECONCILIATION: 'Reconciliation',
};

function show(type: ReportTable['columns'][number]['type'], v: Cell) {
  if (v === null || v === undefined) return '';
  if (type === 'money') return formatAmount(v);
  if (type === 'percent') return `${v}%`;
  return v;
}

/** Operational report catalog: server-side filtering, paging and totals; CSV export. */
export function OperationalReportsPage() {
  const allowed = useCan('reports.operational.read');
  const canExport = useCan('reports.export');
  const session = useSession();
  const today = todayIn(session?.activeOrganization?.timezone);
  const catalog = useListReports({ query: { enabled: allowed } });
  const warehouses = useListWarehouses(
    { status: 'ACTIVE', pageSize: 100 },
    { query: { enabled: allowed } },
  );
  const [reportId, setReportId] = useState<ReportDefinition['id'] | ''>('');
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [asOf, setAsOf] = useState(today);
  const [groupBy, setGroupBy] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [days, setDays] = useState('');
  const [page, setPage] = useState(1);
  const def = catalog.data?.items.find((r) => r.id === reportId);
  const has = (p: ReportDefinition['parameters'][number]) => def?.parameters.includes(p) ?? false;
  const params = {
    ...(has('fromDate') ? { fromDate: from } : {}),
    ...(has('toDate') ? { toDate: to } : {}),
    ...(has('asOf') ? { asOf } : {}),
    ...(has('groupBy') && groupBy ? { groupBy } : {}),
    ...(has('warehouseId') && warehouseId ? { warehouseId } : {}),
    ...(has('days') && days ? { days: Number(days) } : {}),
  };
  const table = useGetReportTable(
    reportId || 'sales-by-period',
    { ...params, page, pageSize: 50 },
    { query: { enabled: allowed && !!def?.available } },
  );
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState
          title="Permission required"
          description="You cannot view operational reports."
        />
      </PageContainer>
    );
  async function download() {
    if (!reportId) return;
    try {
      const text = await exportReportTable(reportId, params);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportId}-${today}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(problemMessage(e));
    }
  }
  const t = table.data;
  const groups = Object.entries(CATEGORY).map(([key, label]) => ({
    label,
    items: (catalog.data?.items ?? []).filter((r) => r.category === key),
  }));
  return (
    <PageContainer>
      <PageHeader
        title="Operational reports"
        description="Sales, inventory, purchasing, payroll and reconciliation reports from posted data. Totals always cover every matching row."
        actions={
          reportId && canExport ? (
            <div className="flex gap-2 print:hidden">
              <Button variant="outline" onClick={() => void download()}>
                Export CSV
              </Button>
              <Button variant="outline" onClick={() => window.print()}>
                Print
              </Button>
            </div>
          ) : undefined
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-2 print:hidden">
        <FormField label="Report">
          {(c) => (
            <NativeSelect
              {...c}
              value={reportId}
              onChange={(e) => {
                setReportId(e.target.value as ReportDefinition['id']);
                setGroupBy('');
                setPage(1);
              }}
            >
              <option value="">Choose a report</option>
              {groups.map((g) =>
                g.items.length ? (
                  <optgroup key={g.label} label={g.label}>
                    {g.items.map((r) => (
                      <option key={r.id} value={r.id} disabled={!r.available}>
                        {r.title}
                        {r.available ? '' : ' (no access)'}
                      </option>
                    ))}
                  </optgroup>
                ) : null,
              )}
            </NativeSelect>
          )}
        </FormField>
        {has('fromDate') && (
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
        )}
        {has('toDate') && (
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
        )}
        {has('asOf') && (
          <FormField label="As of">
            {(c) => (
              <Input
                {...c}
                type="date"
                value={asOf}
                onChange={(e) => {
                  setAsOf(e.target.value);
                  setPage(1);
                }}
              />
            )}
          </FormField>
        )}
        {has('groupBy') && (
          <FormField label="Group by">
            {(c) => (
              <NativeSelect
                {...c}
                value={groupBy}
                onChange={(e) => {
                  setGroupBy(e.target.value);
                  setPage(1);
                }}
              >
                {def?.groupByOptions?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        )}
        {has('warehouseId') && (
          <FormField label="Warehouse">
            {(c) => (
              <NativeSelect
                {...c}
                value={warehouseId}
                onChange={(e) => {
                  setWarehouseId(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All warehouses</option>
                {warehouses.data?.items.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        )}
        {has('days') && (
          <FormField label="Days">
            {(c) => (
              <Input
                {...c}
                inputMode="numeric"
                className="w-24"
                value={days}
                placeholder={reportId === 'dead-stock' ? '90' : '30'}
                onChange={(e) => {
                  setDays(e.target.value.replace(/\D/g, ''));
                  setPage(1);
                }}
              />
            )}
          </FormField>
        )}
      </div>
      {!reportId ? (
        <p className="text-muted-foreground">Choose a report to run it.</p>
      ) : table.error ? (
        <ErrorState title="Report unavailable" description={problemMessage(table.error)} />
      ) : (
        <section aria-label={def?.title ?? 'Report'} className="grid gap-2">
          {t && (
            <p className="text-sm text-muted-foreground">
              {t.scope} Generated {t.generatedAt.slice(0, 16).replace('T', ' ')} UTC.
            </p>
          )}
          <DataTable
            label={def?.title ?? 'Report'}
            rows={[
              ...(t?.rows ?? []).map((r, i) => ({ id: String(i), r })),
              ...(t && t.rows.length ? [{ id: 'total', r: t.totals }] : []),
            ]}
            getRowId={(x) => x.id}
            loading={table.isPending}
            pagination={{ page, pageSize: 50, total: t?.total ?? 0, onPageChange: setPage }}
            columns={(t?.columns ?? []).map((col, index) => ({
              id: col.key,
              header: col.label,
              align: col.type === 'text' || col.type === 'date' ? undefined : ('right' as const),
              cell: (x: { id: string; r: Record<string, Cell> }) =>
                x.id === 'total' && index === 0 ? (
                  <strong>Total (all rows)</strong>
                ) : x.id === 'total' ? (
                  <strong>{show(col.type, x.r[col.key])}</strong>
                ) : (
                  show(col.type, x.r[col.key])
                ),
            }))}
          />
        </section>
      )}
    </PageContainer>
  );
}
