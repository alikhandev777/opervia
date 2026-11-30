import {
  useGetAgingReport,
  useGetBalanceSheet,
  useGetCashFlow,
  useGetGeneralLedger,
  useGetPartyStatement,
  useGetProfitAndLoss,
  useGetTaxSummary,
  useListAccounts,
  useListCustomers,
  useListVendors,
} from '@erp/api-client';
import type { LedgerLine, StatementSection } from '@erp/contracts';
import {
  Button,
  DataTable,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
} from '@erp/ui';
import { type ReactNode, useState } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan, useSession } from '../../../shared/session.tsx';

type Report = 'pl' | 'bs' | 'cf' | 'gl' | 'statement' | 'aging' | 'tax';
const REPORTS: { id: Report; label: string }[] = [
  { id: 'pl', label: 'Profit and loss' },
  { id: 'bs', label: 'Balance sheet' },
  { id: 'cf', label: 'Cash flow' },
  { id: 'gl', label: 'General ledger' },
  { id: 'statement', label: 'Customer / vendor statement' },
  { id: 'aging', label: 'AR / AP aging' },
  { id: 'tax', label: 'Tax summary' },
];

function Query<T>({
  q,
  children,
}: {
  q: { isPending: boolean; error: unknown; data?: T };
  children: (d: T) => ReactNode;
}) {
  if (q.error)
    return <ErrorState title="Report unavailable" description={problemMessage(q.error)} />;
  if (q.isPending || !q.data) return <LoadingSkeleton rows={4} />;
  return <>{children(q.data)}</>;
}

function Section({ s }: { s: StatementSection }) {
  return (
    <section className="mb-4" aria-label={s.label}>
      <h3 className="font-semibold">{s.label}</h3>
      <table className="w-full text-sm">
        <tbody>
          {s.accounts.map((a) => (
            <tr key={a.accountId} className="border-b">
              <td className="py-1">
                {a.code} {a.name}
              </td>
              <td className="text-right">{formatAmount(a.amount)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="py-1">Total {s.label.toLowerCase()}</td>
            <td className="text-right">{formatAmount(s.total)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function Ledger({ lines }: { lines: LedgerLine[] }) {
  return (
    <DataTable
      label="Ledger lines"
      rows={lines}
      getRowId={(r) => r.journalLineId}
      columns={[
        { id: 'date', header: 'Date', cell: (r) => r.businessDate },
        { id: 'entry', header: 'Entry', cell: (r) => r.entryNumber ?? '' },
        { id: 'desc', header: 'Description', cell: (r) => r.description },
        { id: 'src', header: 'Source', cell: (r) => r.sourceType ?? 'manual' },
        { id: 'party', header: 'Party', cell: (r) => r.partyName ?? '' },
        { id: 'dr', header: 'Debit', align: 'right', cell: (r) => formatAmount(r.debit) },
        { id: 'cr', header: 'Credit', align: 'right', cell: (r) => formatAmount(r.credit) },
        { id: 'bal', header: 'Balance', align: 'right', cell: (r) => formatAmount(r.balance) },
      ]}
    />
  );
}

/** Financial statements, ledgers and aging from the posted general ledger (spec §12.3, §14). */
export function FinancialReportsPage() {
  const allowed = useCan('reports.financial.read');
  const canItems = useCan('accounting.open_item.read');
  const session = useSession();
  const today = todayIn(session?.activeOrganization?.timezone);
  const [report, setReport] = useState<Report>('pl');
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [accountId, setAccountId] = useState('');
  const [kind, setKind] = useState<'AR' | 'AP'>('AR');
  const [partyId, setPartyId] = useState('');
  const range = { fromDate: from, toDate: to };
  const on = (r: Report, extra = true) => ({
    query: { enabled: allowed && report === r && extra && from <= to },
  });
  const pl = useGetProfitAndLoss(range, on('pl'));
  const bs = useGetBalanceSheet({ asOf: to }, on('bs'));
  const cf = useGetCashFlow(range, on('cf'));
  const tax = useGetTaxSummary(range, on('tax'));
  const gl = useGetGeneralLedger({ ...range, accountId }, on('gl', !!accountId));
  const st = useGetPartyStatement(
    { ...range, partyId, kind },
    on('statement', !!partyId && canItems),
  );
  const aging = useGetAgingReport({ kind, asOf: to }, on('aging', canItems));
  const accounts = useListAccounts(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { enabled: report === 'gl' } },
  );
  const customers = useListCustomers(
    { pageSize: 100 },
    { query: { enabled: report === 'statement' && kind === 'AR' } },
  );
  const vendors = useListVendors(
    { pageSize: 100 },
    { query: { enabled: report === 'statement' && kind === 'AP' } },
  );
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view financial reports." />
      </PageContainer>
    );
  const parties =
    kind === 'AR'
      ? (customers.data?.items ?? []).filter((c) => !c.isWalkIn)
      : (vendors.data?.items ?? []);
  return (
    <PageContainer>
      <PageHeader
        title="Financial reports"
        description="Built from posted journal lines only. Use the browser print command for a PDF copy."
        actions={
          <Button variant="outline" onClick={() => window.print()}>
            Print
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-2 print:hidden">
        <FormField label="Report">
          {(c) => (
            <NativeSelect
              {...c}
              value={report}
              onChange={(e) => setReport(e.target.value as Report)}
            >
              {REPORTS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {report !== 'bs' && report !== 'aging' && (
          <FormField label="From">
            {(c) => (
              <Input {...c} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            )}
          </FormField>
        )}
        <FormField label={report === 'bs' || report === 'aging' ? 'As of' : 'To'}>
          {(c) => <Input {...c} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}
        </FormField>
        {report === 'gl' && (
          <FormField label="Account">
            {(c) => (
              <NativeSelect {...c} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Select account</option>
                {accounts.data?.items
                  .filter((a) => a.isPosting)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
              </NativeSelect>
            )}
          </FormField>
        )}
        {(report === 'statement' || report === 'aging') && (
          <FormField label="Ledger">
            {(c) => (
              <NativeSelect
                {...c}
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as 'AR' | 'AP');
                  setPartyId('');
                }}
              >
                <option value="AR">Receivables (customers)</option>
                <option value="AP">Payables (vendors)</option>
              </NativeSelect>
            )}
          </FormField>
        )}
        {report === 'statement' && (
          <FormField label={kind === 'AR' ? 'Customer' : 'Vendor'}>
            {(c) => (
              <NativeSelect {...c} value={partyId} onChange={(e) => setPartyId(e.target.value)}>
                <option value="">Select</option>
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        )}
      </div>
      {report === 'pl' && (
        <Query q={pl}>
          {(d) => (
            <>
              <Section s={d.revenue} />
              <Section s={d.costOfSales} />
              <p className="mb-4 font-semibold">Gross profit {formatAmount(d.grossProfit)}</p>
              <Section s={d.expenses} />
              <p className="font-semibold">Net profit {formatAmount(d.netProfit)}</p>
            </>
          )}
        </Query>
      )}
      {report === 'bs' && (
        <Query q={bs}>
          {(d) => (
            <>
              <StatusBadge status={d.isBalanced ? 'ok' : 'error'}>
                {d.isBalanced ? 'Balanced' : 'Not balanced'}
              </StatusBadge>
              <Section s={d.assets} />
              <Section s={d.liabilities} />
              <Section s={d.equity} />
              <p>Current period earnings {formatAmount(d.currentEarnings)}</p>
              <p className="font-semibold">
                Liabilities and equity {formatAmount(d.totalLiabilitiesAndEquity)}
              </p>
            </>
          )}
        </Query>
      )}
      {report === 'cf' && (
        <Query q={cf}>
          {(d) => (
            <>
              <p>Opening cash {formatAmount(d.openingCash)}</p>
              <DataTable
                label="Cash flow"
                rows={d.lines}
                getRowId={(r) => r.label}
                columns={[
                  { id: 'cat', header: 'Activity', cell: (r) => r.category },
                  { id: 'label', header: 'Line', cell: (r) => r.label },
                  {
                    id: 'in',
                    header: 'Inflow',
                    align: 'right',
                    cell: (r) => formatAmount(r.inflow),
                  },
                  {
                    id: 'out',
                    header: 'Outflow',
                    align: 'right',
                    cell: (r) => formatAmount(r.outflow),
                  },
                  { id: 'net', header: 'Net', align: 'right', cell: (r) => formatAmount(r.net) },
                ]}
              />
              <p>
                Net change {formatAmount(d.netChange)} · closing cash {formatAmount(d.closingCash)}{' '}
                <StatusBadge status={d.reconciles ? 'ok' : 'error'}>
                  {d.reconciles ? 'Reconciles' : 'Does not reconcile'}
                </StatusBadge>
              </p>
            </>
          )}
        </Query>
      )}
      {report === 'gl' &&
        (accountId ? (
          <Query q={gl}>
            {(d) => (
              <>
                <p>
                  {d.accountCode} {d.accountName} · opening {formatAmount(d.openingBalance)} ·
                  closing {formatAmount(d.closingBalance)}
                </p>
                <Ledger lines={d.lines} />
              </>
            )}
          </Query>
        ) : (
          <p>Select an account.</p>
        ))}
      {report === 'statement' &&
        (partyId ? (
          <Query q={st}>
            {(d) => (
              <>
                <p>
                  {d.partyName} · opening {formatAmount(d.openingBalance)} · closing{' '}
                  {formatAmount(d.closingBalance)} (
                  {kind === 'AR' ? 'positive = customer owes' : 'positive = we owe'})
                </p>
                <Ledger lines={d.lines} />
                <h3 className="mt-4 font-semibold">Open items</h3>
                <DataTable
                  label="Open items"
                  rows={d.openItems}
                  getRowId={(r) => r.id}
                  columns={[
                    { id: 'doc', header: 'Document', cell: (r) => r.documentNumber },
                    { id: 'date', header: 'Date', cell: (r) => r.documentDate },
                    { id: 'due', header: 'Due', cell: (r) => r.dueDate },
                    { id: 'late', header: 'Days overdue', cell: (r) => r.daysOverdue },
                    {
                      id: 'out',
                      header: 'Outstanding',
                      align: 'right',
                      cell: (r) => formatAmount(r.outstandingAmount),
                    },
                  ]}
                />
              </>
            )}
          </Query>
        ) : (
          <p>Select a party.</p>
        ))}
      {report === 'aging' && (
        <Query q={aging}>
          {(d) => (
            <DataTable
              label="Aging"
              rows={[
                ...d.rows,
                { partyId: 'total', partyCode: '', partyName: 'Total', ...d.totals },
              ]}
              getRowId={(r) => r.partyId}
              columns={[
                { id: 'party', header: 'Party', cell: (r) => `${r.partyCode} ${r.partyName}` },
                {
                  id: 'cur',
                  header: 'Current',
                  align: 'right',
                  cell: (r) => formatAmount(r.current),
                },
                {
                  id: 'd30',
                  header: '1–30',
                  align: 'right',
                  cell: (r) => formatAmount(r.days1to30),
                },
                {
                  id: 'd60',
                  header: '31–60',
                  align: 'right',
                  cell: (r) => formatAmount(r.days31to60),
                },
                {
                  id: 'd90',
                  header: '61–90',
                  align: 'right',
                  cell: (r) => formatAmount(r.days61to90),
                },
                { id: 'over', header: '90+', align: 'right', cell: (r) => formatAmount(r.over90) },
                {
                  id: 'credit',
                  header: 'Credits',
                  align: 'right',
                  cell: (r) => formatAmount(r.credit),
                },
                {
                  id: 'total',
                  header: 'Total',
                  align: 'right',
                  cell: (r) => formatAmount(r.total),
                },
              ]}
            />
          )}
        </Query>
      )}
      {report === 'tax' && (
        <Query q={tax}>
          {(d) => (
            <table className="text-sm">
              <tbody>
                {[
                  { label: 'Output tax (collected)', t: d.outputTax },
                  { label: 'Input tax (recoverable)', t: d.inputTax },
                ].map(({ label, t }) => (
                  <tr key={label}>
                    <td className="pr-4">{label}</td>
                    <td className="pr-4">
                      {t.accountCode} {t.accountName}
                    </td>
                    <td className="text-right">{formatAmount(t.net)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td colSpan={2}>Net tax payable</td>
                  <td className="text-right">{formatAmount(d.netPayable)}</td>
                </tr>
              </tbody>
            </table>
          )}
        </Query>
      )}
    </PageContainer>
  );
}
