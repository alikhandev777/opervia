import { Download } from 'lucide-react-native';
import { useTheme } from '../theme.tsx';
import {
  exportReportTable,
  useGetFinancialAccountStatement,
  useGetProfitAndLoss,
  useGetReportTable,
  useListFinancialAccounts,
  useListReports,
  useListWarehouses,
} from '@erp/api-client';
import type { ReportDefinition, ReportId, StatementSection } from '@erp/contracts';
import { useState } from 'react';
import { Text } from 'react-native';
import { amount, csv, presetRange, todayIn, validRange, type DateRange } from '../lib/format.ts';
import { shareCsv, sharePdf } from '../lib/export.ts';
import { useCan, useSession } from '../lib/session.tsx';
import {
  Button,
  Card,
  errorMessage,
  Message,
  Pagination,
  QueryState,
  RangePicker,
  Select,
} from '../ui.tsx';

export function ReportsScreen({ initialView }: { initialView?: string }) {
  const { s } = useTheme();
  const session = useSession();
  const today = todayIn(session.activeOrganization?.timezone);
  const operational = useCan('reports.operational.read');
  const financial = useCan('reports.financial.read');
  const treasury = useCan('treasury.read');
  const catalog = useListReports({ query: { enabled: operational } });
  const [view, setView] = useState(
    initialView ?? (financial ? 'profit' : treasury ? 'cashbook' : 'sales-by-period'),
  );
  const [range, setRange] = useState(() => presetRange(today, 'daily'));
  const definition = catalog.data?.items.find((r) => r.id === view && r.available);
  const options = [
    ...(financial ? [{ value: 'profit', label: 'Profit and loss' }] : []),
    ...(treasury ? [{ value: 'cashbook', label: 'Cashbook' }] : []),
    ...(catalog.data?.items ?? [])
      .filter((r) => r.available)
      .map((r) => ({
        value: r.id,
        label: r.id === 'journal-register' ? 'Day book' : r.title,
      })),
  ];
  return (
    <>
      <Text style={s.title}>Reports</Text>
      <Select label="Report" value={view} onChange={setView} options={options} />
      {catalog.error && operational && <Message>{errorMessage(catalog.error)}</Message>}
      <RangePicker today={today} value={range} onChange={setRange} />
      <Text style={s.muted}>
        {range.fromDate} to {range.toDate} · {session.activeOrganization?.baseCurrency}
      </Text>
      {validRange(range) &&
        (view === 'profit' && financial ? (
          <ProfitReport range={range} />
        ) : view === 'cashbook' && treasury ? (
          <Cashbook range={range} />
        ) : definition ? (
          <OperationalReport
            key={JSON.stringify([view, range])}
            definition={definition}
            range={range}
          />
        ) : (
          <Text style={s.muted}>Choose an available report.</Text>
        ))}
    </>
  );
}

function ExportButton({
  title = 'Share CSV',
  filename,
  getContent,
}: {
  title?: string;
  filename: string;
  getContent: () => Promise<string>;
}) {
  const session = useSession();
  const allowed = useCan('reports.export');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!allowed) return null;
  return (
    <>
      <Button
        title={busy ? 'Preparing report…' : title}
        icon={Download}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          setError('');
          void getContent()
            .then((data) => shareCsv(filename, data))
            .catch((e: unknown) => setError(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
        secondary
      />
      <Button
        title={busy ? 'Preparing report?' : 'Share PDF'}
        icon={Download}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          setError('');
          void getContent()
            .then((data) =>
              sharePdf(
                filename,
                data,
                [
                  session.activeOrganization?.name,
                  session.activeBranch?.name ?? 'All branches',
                  session.activeOrganization?.baseCurrency,
                ]
                  .filter(Boolean)
                  .join(' ? '),
              ),
            )
            .catch((e: unknown) => setError(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
        secondary
      />
      {error && <Message>{error}</Message>}
    </>
  );
}

function Statement({ section }: { section: StatementSection }) {
  const { s } = useTheme();
  return (
    <Card>
      <Text style={s.heading}>{section.label}</Text>
      {section.accounts.map((a) => (
        <Text key={a.accountId} style={s.text}>
          {a.code} {a.name}: {amount(a.amount)}
        </Text>
      ))}
      <Text style={s.heading}>Total {amount(section.total)}</Text>
    </Card>
  );
}
function ProfitReport({ range }: { range: DateRange }) {
  const { s } = useTheme();
  const query = useGetProfitAndLoss(range);
  const data = query.data;
  return (
    <QueryState query={query}>
      {data && (
        <>
          <ExportButton
            filename={`profit-loss-${range.fromDate}-${range.toDate}`}
            getContent={async () =>
              csv([
                ['Profit and loss', range.fromDate, range.toDate],
                ['Section', 'Account', 'Amount'],
                ...[data.revenue, data.costOfSales, data.expenses].flatMap((section) => [
                  ...section.accounts.map((a) => [section.label, `${a.code} ${a.name}`, a.amount]),
                  [section.label, 'Total', section.total],
                ]),
                ['Gross profit', '', data.grossProfit],
                ['Net profit', '', data.netProfit],
              ])
            }
          />
          <Statement section={data.revenue} />
          <Statement section={data.costOfSales} />
          <Card>
            <Text style={s.heading}>Gross profit {amount(data.grossProfit)}</Text>
          </Card>
          <Statement section={data.expenses} />
          <Card>
            <Text style={s.title}>Net profit {amount(data.netProfit)}</Text>
          </Card>
        </>
      )}
    </QueryState>
  );
}

function Cashbook({ range }: { range: DateRange }) {
  const { s } = useTheme();
  const accounts = useListFinancialAccounts();
  const [selected, setSelected] = useState('');
  const cash = accounts.data?.items.filter((a) => a.kind === 'CASH') ?? [];
  const id = selected || cash[0]?.id || '';
  const query = useGetFinancialAccountStatement(id, range, { query: { enabled: !!id } });
  const data = query.data;
  return (
    <QueryState query={accounts}>
      <Select
        label="Cash account"
        value={id}
        onChange={setSelected}
        options={cash.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))}
      />
      {!cash.length ? (
        <Text style={s.muted}>No cash accounts configured in this workspace.</Text>
      ) : (
        <QueryState query={query}>
          {data && (
            <>
              <ExportButton
                filename={`cashbook-${range.fromDate}-${range.toDate}`}
                getContent={async () =>
                  csv([
                    [
                      'Cashbook',
                      cash.find((a) => a.id === id)?.name ?? '',
                      range.fromDate,
                      range.toDate,
                    ],
                    ['Opening balance', data.openingBalance],
                    ['Closing balance', data.closingBalance],
                    ['Date', 'Entry', 'Description', 'Debit', 'Credit', 'Balance'],
                    ...data.lines.map((l) => [
                      l.businessDate,
                      l.entryNumber,
                      l.description,
                      l.debit,
                      l.credit,
                      l.balance,
                    ]),
                  ])
                }
              />
              <Card>
                <Text style={s.text}>Opening {amount(data.openingBalance)}</Text>
                <Text style={s.text}>Receipts / debits {amount(data.totalDebit)}</Text>
                <Text style={s.text}>Payments / credits {amount(data.totalCredit)}</Text>
                <Text style={s.heading}>Closing {amount(data.closingBalance)}</Text>
              </Card>
              {data.lines.map((line) => (
                <Card key={line.journalLineId}>
                  <Text style={s.heading}>{line.entryNumber ?? 'Journal entry'}</Text>
                  <Text style={s.muted}>
                    {line.businessDate} · {line.sourceType?.replaceAll('_', ' ') ?? 'Manual'}
                  </Text>
                  <Text style={s.text}>{line.description}</Text>
                  <Text style={s.text}>
                    Debit {amount(line.debit)} · Credit {amount(line.credit)}
                  </Text>
                  <Text style={s.heading}>Balance {amount(line.balance)}</Text>
                </Card>
              ))}
              {!data.lines.length && (
                <Text style={s.muted}>No cash movements in this date range.</Text>
              )}
            </>
          )}
        </QueryState>
      )}
    </QueryState>
  );
}

function OperationalReport({
  definition,
  range,
}: {
  definition: ReportDefinition;
  range: DateRange;
}) {
  const { s } = useTheme();
  const [page, setPage] = useState(1);
  const [groupBy, setGroupBy] = useState(definition.groupByOptions?.[0] ?? '');
  const [warehouseId, setWarehouseId] = useState('');
  const has = (name: ReportDefinition['parameters'][number]) =>
    definition.parameters.includes(name);
  const warehouses = useListWarehouses(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { enabled: has('warehouseId') } },
  );
  const params = {
    ...(has('fromDate') ? { fromDate: range.fromDate } : {}),
    ...(has('toDate') ? { toDate: range.toDate } : {}),
    ...(has('asOf') ? { asOf: range.toDate } : {}),
    ...(has('groupBy') && groupBy ? { groupBy } : {}),
    ...(has('warehouseId') && warehouseId ? { warehouseId } : {}),
  };
  const query = useGetReportTable(definition.id as ReportId, { ...params, page, pageSize: 25 });
  const data = query.data;
  return (
    <>
      {has('groupBy') && (
        <Select
          label="Group by"
          value={groupBy}
          onChange={(v) => {
            setGroupBy(v);
            setPage(1);
          }}
          options={(definition.groupByOptions ?? []).map((v) => ({
            value: v,
            label: v.replaceAll('_', ' '),
          }))}
        />
      )}
      {has('warehouseId') && (
        <Select
          label="Warehouse"
          value={warehouseId}
          onChange={(v) => {
            setWarehouseId(v);
            setPage(1);
          }}
          options={[
            { value: '', label: 'All warehouses' },
            ...(warehouses.data?.items ?? []).map((w) => ({ value: w.id, label: w.name })),
          ]}
        />
      )}
      <QueryState query={query}>
        {data && (
          <>
            <Text style={s.muted}>
              Generated {data.generatedAt.slice(0, 19).replace('T', ' ')} UTC
            </Text>
            <ExportButton
              filename={`${definition.id}-${range.fromDate}-${range.toDate}`}
              getContent={() => exportReportTable(definition.id, params)}
            />
            <Card>
              <Text style={s.heading}>Totals · all {data.total} matching rows</Text>
              {data.columns
                .filter((c) => data.totals[c.key] != null)
                .map((c) => (
                  <Text key={c.key} style={s.text}>
                    {c.label}: {amount(data.totals[c.key])}
                  </Text>
                ))}
            </Card>
            {data.rows.map((row, index) => (
              <Card key={index}>
                {data.columns.map((column) => (
                  <Text key={column.key} style={s.text}>
                    {column.label}:{' '}
                    {column.type === 'money' ? amount(row[column.key]) : (row[column.key] ?? '—')}
                  </Text>
                ))}
              </Card>
            ))}
            {!data.rows.length && <Text style={s.muted}>No posted data matches this report.</Text>}
            <Pagination page={page} total={data.total} onChange={setPage} />
          </>
        )}
      </QueryState>
    </>
  );
}
