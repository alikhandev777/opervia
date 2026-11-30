import {
  useCreateEmployeeAdvance,
  useListEmployeeAdvances,
  useListEmployees,
  useListFinancialAccounts,
} from '@erp/api-client';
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

/** Employee advances: paid from a cash/bank account, recovered by payroll installments. */
export function AdvancesPage() {
  const allowed = useCan('payroll.read');
  const canPrepare = useCan('payroll.prepare');
  const canPayOut = useCan('treasury.payment');
  const canCreate = canPrepare && canPayOut;
  const session = useSession();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const list = useListEmployeeAdvances({ page, pageSize: 25 }, { query: { enabled: allowed } });
  const employees = useListEmployees(
    { pageSize: 200, status: 'ACTIVE' },
    { query: { enabled: canCreate } },
  );
  const accounts = useListFinancialAccounts({ query: { enabled: canCreate } });
  const create = useCreateEmployeeAdvance();
  const [form, setForm] = useState({
    employeeId: '',
    financialAccountId: '',
    amount: '',
    installmentAmount: '',
    reason: '',
    businessDate: todayIn(session?.activeOrganization?.timezone),
  });
  const [key, setKey] = useState(newIdempotencyKey);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view advances." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Employee advances"
        description="Dr employee advances / Cr cash or bank. Payroll recovers one installment per run."
      />
      {canCreate && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New advance</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-3">
            <FormField label="Employee">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.employeeId}
                  onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
                >
                  <option value="">Select</option>
                  {employees.data?.items.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.code} · {e.fullName}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Pay from">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.financialAccountId}
                  onChange={(e) => setForm({ ...form, financialAccountId: e.target.value })}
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
            <FormField label="Date">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.businessDate}
                  onChange={(e) => setForm({ ...form, businessDate: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Amount">
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  value={form.amount}
                  onValueChange={(v) => setForm({ ...form, amount: v })}
                />
              )}
            </FormField>
            <FormField label="Installment per payroll">
              {(c) => (
                <MoneyInput
                  {...c}
                  scale={6}
                  value={form.installmentAmount}
                  onValueChange={(v) => setForm({ ...form, installmentAmount: v })}
                />
              )}
            </FormField>
            <FormField label="Reason">
              {(c) => (
                <Input
                  {...c}
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              )}
            </FormField>
            <Button
              className="w-fit"
              disabled={
                create.isPending ||
                !form.employeeId ||
                !form.financialAccountId ||
                !form.amount ||
                !form.installmentAmount ||
                form.reason.trim().length < 3
              }
              onClick={() =>
                create.mutate(
                  { data: form, headers: { 'Idempotency-Key': key } },
                  {
                    onSuccess: (a) => {
                      toast.success(`${a.documentNumber} paid`);
                      setKey(newIdempotencyKey());
                      setForm({ ...form, amount: '', installmentAmount: '', reason: '' });
                      void invalidatePaths(qc, [
                        '/employee-advances',
                        '/financial-accounts',
                        '/journal-entries',
                      ]);
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Pay advance
            </Button>
          </CardContent>
        </Card>
      )}
      {list.error ? (
        <ErrorState title="Advances unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Employee advances"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'doc', header: 'Number', cell: (r) => r.documentNumber },
            { id: 'date', header: 'Date', cell: (r) => r.businessDate },
            { id: 'employee', header: 'Employee', cell: (r) => r.employeeName },
            { id: 'amount', header: 'Amount', align: 'right', cell: (r) => formatAmount(r.amount) },
            {
              id: 'inst',
              header: 'Installment',
              align: 'right',
              cell: (r) => formatAmount(r.installmentAmount),
            },
            {
              id: 'rec',
              header: 'Recovered',
              align: 'right',
              cell: (r) => formatAmount(r.recoveredAmount),
            },
            {
              id: 'out',
              header: 'Outstanding',
              align: 'right',
              cell: (r) => formatAmount(r.outstanding),
            },
            { id: 'reason', header: 'Reason', cell: (r) => r.reason },
          ]}
        />
      )}
    </PageContainer>
  );
}
