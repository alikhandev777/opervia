import {
  getPayrollBankSheet,
  useAddPayrollAdjustment,
  useApprovePayrollRun,
  useCancelPayrollRun,
  useCreatePayrollRun,
  useGetPayrollRun,
  useGetPayslip,
  useListFinancialAccounts,
  useListPayrollRuns,
  usePayPayrollRun,
} from '@erp/api-client';
import type { PayrollAdjustmentRequest, PayrollRun } from '@erp/contracts';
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
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const PAY_TONE = { UNPAID: 'warning', PARTIALLY_PAID: 'warning', PAID: 'ok' } as const;
const RUN_TONE = { DRAFT: 'warning', APPROVED: 'ok', CANCELLED: 'error' } as const;
const PATHS = [
  '/payroll-runs',
  '/commission-balances',
  '/employee-advances',
  '/financial-accounts',
  '/journal-entries',
  '/reports',
];

function monthBounds(date: string) {
  const [y, mo] = date.split('-').map(Number) as [number, number];
  return {
    start: `${date.slice(0, 7)}-01`,
    end: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10),
  };
}

function csv(rows: (string | null)[][]) {
  return rows
    .map((r) => r.map((c) => `"${(c ?? '').replaceAll('"', '""')}"`).join(','))
    .join('\r\n');
}

function Payslip({
  runId,
  employeeId,
  onClose,
}: {
  runId: string;
  employeeId: string;
  onClose: () => void;
}) {
  const slip = useGetPayslip(runId, employeeId);
  if (slip.error)
    return <ErrorState title="Payslip unavailable" description={problemMessage(slip.error)} />;
  if (!slip.data) return null;
  const p = slip.data;
  return (
    <Card className="mt-4">
      <CardContent className="grid gap-2 pt-4">
        <div className="flex gap-2 print:hidden">
          <Button onClick={() => window.print()}>Print payslip</Button>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
        <section aria-label="Payslip" className="grid gap-1 text-sm">
          <strong>{p.organizationName}</strong>
          <span>
            Payslip {p.runNumber} · {p.periodStart} – {p.periodEnd}
          </span>
          <span>
            {p.employeeCode} {p.employeeName} {p.designation ? `· ${p.designation}` : ''}{' '}
            {p.departmentName ? `· ${p.departmentName}` : ''}
          </span>
          <span>
            Payable days {p.payableDays} of {p.periodDays}
          </span>
          <table className="mt-2 w-full">
            <tbody>
              {p.earnings.map((l) => (
                <tr key={l.id}>
                  <td>{l.name}</td>
                  <td className="text-right">{formatAmount(l.amount)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td>Gross</td>
                <td className="text-right">{formatAmount(p.gross)}</td>
              </tr>
              {p.deductions.map((l) => (
                <tr key={l.id}>
                  <td>{l.name}</td>
                  <td className="text-right">-{formatAmount(l.amount)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td>Net pay</td>
                <td className="text-right">{formatAmount(p.net)}</td>
              </tr>
            </tbody>
          </table>
          <span>
            Paid {formatAmount(p.paidAmount)} · {p.paymentStatus.replace('_', ' ')} (as of{' '}
            {p.generatedAt.slice(0, 16).replace('T', ' ')})
          </span>
        </section>
      </CardContent>
    </Card>
  );
}

function RunDetail({ id }: { id: string }) {
  const canPrepare = useCan('payroll.prepare');
  const canApprove = useCan('payroll.approve');
  const canPay = useCan('payroll.pay');
  const canExportSheet = useCan('payroll.export');
  const canReadBank = useCan('hr.bank.read');
  const canExport = canExportSheet && canReadBank;
  const session = useSession();
  const qc = useQueryClient();
  const run = useGetPayrollRun(id);
  const accounts = useListFinancialAccounts({ query: { enabled: canPay } });
  const adjust = useAddPayrollAdjustment();
  const approve = useApprovePayrollRun();
  const cancel = useCancelPayrollRun();
  const pay = usePayPayrollRun();
  const [slipFor, setSlipFor] = useState('');
  const [adj, setAdj] = useState<Omit<PayrollAdjustmentRequest, 'version'>>({
    employeeId: '',
    kind: 'EARNING',
    name: '',
    amount: '',
    reason: '',
  });
  const [accountId, setAccountId] = useState('');
  const [payAmounts, setPayAmounts] = useState<Record<string, string>>({});
  const [payKey, setPayKey] = useState(newIdempotencyKey);
  const refresh = () => invalidatePaths(qc, PATHS);
  const fail = (e: unknown) => toast.error(problemMessage(e));
  if (run.error)
    return <ErrorState title="Run unavailable" description={problemMessage(run.error)} />;
  if (!run.data) return null;
  const r: PayrollRun = run.data;
  async function bankSheet() {
    try {
      const sheet = await getPayrollBankSheet(r.id);
      const text = csv([
        ['Employee code', 'Name', 'Bank', 'Account title', 'Account number', 'Amount'],
        ...sheet.rows.map((x) => [
          x.employeeCode,
          x.employeeName,
          x.bankName,
          x.accountTitle,
          x.accountNumber,
          x.amount,
        ]),
      ]);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sheet.runNumber}-bank-sheet.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Bank sheet downloaded. It does not mark salaries as paid.');
    } catch (e) {
      fail(e);
    }
  }
  return (
    <section className="mt-6 grid gap-3" aria-label={`Payroll run ${r.documentNumber}`}>
      <h2 className="flex flex-wrap items-center gap-2 font-semibold">
        {r.documentNumber} · {r.kind} · {r.periodStart} – {r.periodEnd}
        <StatusBadge status={RUN_TONE[r.status]}>{r.status}</StatusBadge>
        {r.status === 'APPROVED' && (
          <StatusBadge status={PAY_TONE[r.paymentStatus]}>
            {r.paymentStatus.replace('_', ' ')}
          </StatusBadge>
        )}
      </h2>
      <p>
        Gross {formatAmount(r.totals.gross)} · commission {formatAmount(r.totals.commission)} ·
        deductions {formatAmount(r.totals.deductions)} · advances{' '}
        {formatAmount(r.totals.advanceRecovery)} · employer {formatAmount(r.totals.employerCost)} ·{' '}
        <strong>net {formatAmount(r.totals.net)}</strong> · paid {formatAmount(r.totals.paid)}
      </p>
      <DataTable
        label="Run employees"
        rows={r.employees}
        getRowId={(e) => e.id}
        columns={[
          { id: 'emp', header: 'Employee', cell: (e) => `${e.employeeCode} ${e.employeeName}` },
          { id: 'days', header: 'Days', cell: (e) => `${e.payableDays}/${e.periodDays}` },
          { id: 'gross', header: 'Gross', align: 'right', cell: (e) => formatAmount(e.gross) },
          {
            id: 'comm',
            header: 'Commission',
            align: 'right',
            cell: (e) => formatAmount(e.commission),
          },
          {
            id: 'ded',
            header: 'Deductions',
            align: 'right',
            cell: (e) => formatAmount(e.deductions),
          },
          {
            id: 'adv',
            header: 'Advance',
            align: 'right',
            cell: (e) => formatAmount(e.advanceRecovery),
          },
          { id: 'net', header: 'Net', align: 'right', cell: (e) => formatAmount(e.net) },
          { id: 'paid', header: 'Paid', align: 'right', cell: (e) => formatAmount(e.paidAmount) },
          {
            id: 'status',
            header: 'Status',
            cell: (e) =>
              e.exception ? (
                <StatusBadge status="error">{e.exception}</StatusBadge>
              ) : r.status === 'APPROVED' ? (
                <StatusBadge status={PAY_TONE[e.paymentStatus]}>
                  {e.paymentStatus.replace('_', ' ')}
                </StatusBadge>
              ) : null,
          },
          {
            id: 'pay',
            header: 'Pay now',
            cell: (e) =>
              r.status === 'APPROVED' && canPay && e.paymentStatus !== 'PAID' ? (
                <MoneyInput
                  aria-label={`Pay ${e.employeeCode}`}
                  scale={6}
                  value={payAmounts[e.employeeId] ?? ''}
                  onValueChange={(v) => setPayAmounts((p) => ({ ...p, [e.employeeId]: v }))}
                />
              ) : null,
          },
          {
            id: 'slip',
            header: <span className="sr-only">Payslip</span>,
            cell: (e) =>
              r.status !== 'CANCELLED' ? (
                <Button size="sm" variant="ghost" onClick={() => setSlipFor(e.employeeId)}>
                  Payslip
                </Button>
              ) : null,
          },
        ]}
      />
      {slipFor && <Payslip runId={r.id} employeeId={slipFor} onClose={() => setSlipFor('')} />}
      {r.status === 'DRAFT' && canPrepare && (
        <Card>
          <CardHeader>
            <CardTitle>Adjustment (bonus, overtime, allowance or deduction)</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-3">
            <FormField label="Employee">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={adj.employeeId}
                  onChange={(e) => setAdj({ ...adj, employeeId: e.target.value })}
                >
                  <option value="">Select</option>
                  {r.employees.map((e) => (
                    <option key={e.employeeId} value={e.employeeId}>
                      {e.employeeCode} · {e.employeeName}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Kind">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={adj.kind}
                  onChange={(e) =>
                    setAdj({ ...adj, kind: e.target.value as PayrollAdjustmentRequest['kind'] })
                  }
                >
                  <option value="EARNING">Earning</option>
                  <option value="DEDUCTION">Deduction</option>
                  <option value="EMPLOYER_CONTRIBUTION">Employer contribution</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Name">
              {(c) => (
                <Input
                  {...c}
                  value={adj.name}
                  onChange={(e) => setAdj({ ...adj, name: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Amount">
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  value={adj.amount}
                  onValueChange={(v) => setAdj({ ...adj, amount: v })}
                />
              )}
            </FormField>
            <FormField label="Reason">
              {(c) => (
                <Input
                  {...c}
                  value={adj.reason}
                  onChange={(e) => setAdj({ ...adj, reason: e.target.value })}
                />
              )}
            </FormField>
            <Button
              className="self-end"
              disabled={
                adjust.isPending ||
                !adj.employeeId ||
                !adj.name ||
                !adj.amount ||
                adj.reason.trim().length < 3
              }
              onClick={() =>
                adjust.mutate(
                  { id: r.id, data: { ...adj, version: r.version } },
                  {
                    onSuccess: () => {
                      setAdj({ ...adj, name: '', amount: '', reason: '' });
                      void refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              Add adjustment
            </Button>
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        {r.status === 'DRAFT' && canApprove && (
          <Button
            disabled={approve.isPending}
            onClick={() => {
              if (
                window.confirm('Approve and post this payroll? Approved payroll cannot be edited.')
              )
                approve.mutate(
                  { id: r.id, data: { version: r.version } },
                  { onSuccess: () => void refresh(), onError: fail },
                );
            }}
          >
            Approve and post
          </Button>
        )}
        {r.status === 'DRAFT' && canPrepare && (
          <Button
            variant="outline"
            disabled={cancel.isPending}
            onClick={() =>
              cancel.mutate(
                { id: r.id, data: { version: r.version } },
                { onSuccess: () => void refresh(), onError: fail },
              )
            }
          >
            Cancel draft
          </Button>
        )}
        {r.status === 'APPROVED' && canExport && (
          <Button variant="outline" onClick={() => void bankSheet()}>
            Download bank sheet (CSV)
          </Button>
        )}
      </div>
      {r.status === 'APPROVED' && canPay && r.paymentStatus !== 'PAID' && (
        <Card>
          <CardHeader>
            <CardTitle>Pay salaries</CardTitle>
            <p className="text-sm text-muted-foreground">
              Leave amounts empty to pay every unpaid balance; enter amounts for partial payment.
            </p>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <FormField label="Pay from">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                >
                  <option value="">Select account</option>
                  {accounts.data?.items
                    .filter(
                      (a) => a.status === 'ACTIVE' && ['CASH', 'BANK', 'WALLET'].includes(a.kind),
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name} ({formatAmount(a.balance)})
                      </option>
                    ))}
                </NativeSelect>
              )}
            </FormField>
            <Button
              disabled={pay.isPending || !accountId}
              onClick={() => {
                const allocations = Object.entries(payAmounts)
                  .filter(([, v]) => v)
                  .map(([employeeId, amount]) => ({ employeeId, amount }));
                pay.mutate(
                  {
                    id: r.id,
                    data: {
                      financialAccountId: accountId,
                      businessDate: todayIn(session?.activeOrganization?.timezone),
                      ...(allocations.length ? { allocations } : {}),
                    },
                    headers: { 'Idempotency-Key': payKey },
                  },
                  {
                    onSuccess: (p) => {
                      toast.success(`${p.documentNumber} paid ${formatAmount(p.amount)}`);
                      setPayAmounts({});
                      setPayKey(newIdempotencyKey());
                      void refresh();
                    },
                    onError: fail,
                  },
                );
              }}
            >
              Post payment
            </Button>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

/** Payroll runs (spec §13): calculate, adjust, approve and post, pay, payslips and bank sheet. */
export function PayrollPage() {
  const allowed = useCan('payroll.read');
  const canPrepare = useCan('payroll.prepare');
  const session = useSession();
  const qc = useQueryClient();
  const bounds = monthBounds(todayIn(session?.activeOrganization?.timezone));
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState('');
  const [form, setForm] = useState({
    kind: 'REGULAR' as 'REGULAR' | 'SUPPLEMENTAL',
    periodStart: bounds.start,
    periodEnd: bounds.end,
  });
  const list = useListPayrollRuns({ page, pageSize: 25 }, { query: { enabled: allowed } });
  const create = useCreatePayrollRun();
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view payroll." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Payroll"
        description="Regular runs are unique per employee and period; supplemental runs pay adjustments and commission. Approved payroll is immutable."
      />
      {canPrepare && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>Calculate a run</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <FormField label="Kind">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}
                >
                  <option value="REGULAR">Regular</option>
                  <option value="SUPPLEMENTAL">Supplemental</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Period start">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.periodStart}
                  onChange={(e) => setForm({ ...form, periodStart: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Period end">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.periodEnd}
                  onChange={(e) => setForm({ ...form, periodEnd: e.target.value })}
                />
              )}
            </FormField>
            <Button
              disabled={create.isPending}
              onClick={() =>
                create.mutate(
                  { data: form },
                  {
                    onSuccess: (r) => {
                      toast.success(`${r.documentNumber} calculated`);
                      setSelected(r.id);
                      void invalidatePaths(qc, PATHS);
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Calculate draft
            </Button>
          </CardContent>
        </Card>
      )}
      {list.error ? (
        <ErrorState title="Payroll unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Payroll runs"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            {
              id: 'doc',
              header: 'Run',
              cell: (r) => (
                <Button variant="ghost" onClick={() => setSelected(r.id)}>
                  {r.documentNumber}
                </Button>
              ),
            },
            { id: 'kind', header: 'Kind', cell: (r) => r.kind },
            { id: 'period', header: 'Period', cell: (r) => `${r.periodStart} – ${r.periodEnd}` },
            { id: 'count', header: 'Employees', cell: (r) => r.employeeCount },
            { id: 'net', header: 'Net', align: 'right', cell: (r) => formatAmount(r.totals.net) },
            {
              id: 'paid',
              header: 'Paid',
              align: 'right',
              cell: (r) => formatAmount(r.totals.paid),
            },
            {
              id: 'status',
              header: 'Status',
              cell: (r) => <StatusBadge status={RUN_TONE[r.status]}>{r.status}</StatusBadge>,
            },
            {
              id: 'payment',
              header: 'Payment',
              cell: (r) =>
                r.status === 'APPROVED' ? (
                  <StatusBadge status={PAY_TONE[r.paymentStatus]}>
                    {r.paymentStatus.replace('_', ' ')}
                  </StatusBadge>
                ) : null,
            },
          ]}
        />
      )}
      {selected && <RunDetail key={selected} id={selected} />}
    </PageContainer>
  );
}
