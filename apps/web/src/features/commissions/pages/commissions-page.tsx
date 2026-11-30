import {
  useCreateCommissionRule,
  useGetCommissionBalances,
  useListCategories,
  useListCommissionEvents,
  useListCommissionRules,
  useListEmployees,
  useRetireCommissionRule,
} from '@erp/api-client';
import type { CreateCommissionRuleRequest } from '@erp/contracts';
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
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

/** Commission rules (effective-dated, most specific wins), employee balances and events. */
export function CommissionsPage() {
  const allowed = useCan('commissions.read');
  const canManage = useCan('commissions.manage');
  const session = useSession();
  const qc = useQueryClient();
  const today = todayIn(session?.activeOrganization?.timezone);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [employeeId, setEmployeeId] = useState('');
  const [page, setPage] = useState(1);
  const rules = useListCommissionRules({ query: { enabled: allowed } });
  const balances = useGetCommissionBalances(
    { fromDate: from, toDate: to },
    { query: { enabled: allowed } },
  );
  const events = useListCommissionEvents(
    { page, pageSize: 25, employeeId: employeeId || undefined, fromDate: from, toDate: to },
    { query: { enabled: allowed } },
  );
  const employees = useListEmployees({ pageSize: 200 }, { query: { enabled: allowed } });
  const categories = useListCategories({ pageSize: 200 }, { query: { enabled: canManage } });
  const create = useCreateCommissionRule();
  const retire = useRetireCommissionRule();
  const [form, setForm] = useState<CreateCommissionRuleRequest>({
    name: '',
    basis: 'NET_REVENUE',
    rate: '',
    fixedPerUnit: null,
    effectiveFrom: today,
    employeeId: null,
    categoryId: null,
  });
  const refresh = () =>
    invalidatePaths(qc, ['/commission-rules', '/commission-balances', '/commission-events']);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view commissions." />
      </PageContainer>
    );
  const fixed = form.basis === 'FIXED_PER_UNIT';
  return (
    <PageContainer>
      <PageHeader
        title="Sales commission"
        description="Earned at sale on the salesperson's linked employee, reversed proportionally on returns, settled through payroll without a second expense."
      />
      {canManage && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New rule version</CardTitle>
            <p className="text-sm text-muted-foreground">
              Most specific scope wins (product, category, employee, branch), then the latest
              effective date. Earned events keep their original rate.
            </p>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-4">
            <FormField label="Name">
              {(c) => (
                <Input
                  {...c}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Basis">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.basis}
                  onChange={(e) => {
                    const basis = e.target.value as CreateCommissionRuleRequest['basis'];
                    setForm({
                      ...form,
                      basis,
                      rate: basis === 'FIXED_PER_UNIT' ? null : '',
                      fixedPerUnit: basis === 'FIXED_PER_UNIT' ? '' : null,
                    });
                  }}
                >
                  <option value="NET_REVENUE">% of net revenue</option>
                  <option value="GROSS_PROFIT">% of gross profit</option>
                  <option value="FIXED_PER_UNIT">Fixed per unit</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField label={fixed ? 'Amount per unit' : 'Rate %'}>
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  value={(fixed ? form.fixedPerUnit : form.rate) ?? ''}
                  onChange={(e) =>
                    setForm(
                      fixed
                        ? { ...form, fixedPerUnit: e.target.value }
                        : { ...form, rate: e.target.value },
                    )
                  }
                />
              )}
            </FormField>
            <FormField label="Effective from">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.effectiveFrom}
                  onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Employee (optional)">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.employeeId ?? ''}
                  onChange={(e) => setForm({ ...form, employeeId: e.target.value || null })}
                >
                  <option value="">All employees</option>
                  {employees.data?.items.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.code} · {e.fullName}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Category (optional)">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.categoryId ?? ''}
                  onChange={(e) => setForm({ ...form, categoryId: e.target.value || null })}
                >
                  <option value="">All categories</option>
                  {categories.data?.items.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <Button
              className="self-end"
              disabled={create.isPending || !form.name || !(fixed ? form.fixedPerUnit : form.rate)}
              onClick={() =>
                create.mutate(
                  { data: form },
                  {
                    onSuccess: () => {
                      toast.success('Rule created');
                      void refresh();
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Create rule
            </Button>
          </CardContent>
        </Card>
      )}
      <h2 className="mb-2 font-semibold">Rules</h2>
      <DataTable
        label="Commission rules"
        rows={rules.data?.items ?? []}
        getRowId={(r) => r.id}
        loading={rules.isPending}
        columns={[
          { id: 'name', header: 'Name', cell: (r) => r.name },
          { id: 'basis', header: 'Basis', cell: (r) => r.basis.replaceAll('_', ' ') },
          {
            id: 'value',
            header: 'Rate / amount',
            cell: (r) => (r.rate ? `${r.rate}%` : formatAmount(r.fixedPerUnit)),
          },
          {
            id: 'scope',
            header: 'Scope',
            cell: (r) =>
              [
                r.productId && 'product',
                r.categoryId && 'category',
                r.employeeName,
                r.branchId && 'branch',
              ]
                .filter(Boolean)
                .join(', ') || 'Default',
          },
          { id: 'from', header: 'From', cell: (r) => r.effectiveFrom },
          {
            id: 'status',
            header: 'Status',
            cell: (r) => (
              <StatusBadge status={r.status === 'ACTIVE' ? 'ok' : 'warning'}>
                {r.status}
              </StatusBadge>
            ),
          },
          {
            id: 'actions',
            header: <span className="sr-only">Actions</span>,
            cell: (r) =>
              canManage && r.status === 'ACTIVE' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    retire.mutate(
                      { id: r.id, data: { version: r.version } },
                      {
                        onSuccess: () => void refresh(),
                        onError: (e) => toast.error(problemMessage(e)),
                      },
                    )
                  }
                >
                  Retire
                </Button>
              ) : null,
          },
        ]}
      />
      <div className="my-4 flex flex-wrap gap-2">
        <FormField label="From">
          {(c) => (
            <Input {...c} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          )}
        </FormField>
        <FormField label="To">
          {(c) => <Input {...c} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}
        </FormField>
      </div>
      <h2 className="mb-2 font-semibold">Balances by employee</h2>
      {balances.error ? (
        <ErrorState title="Balances unavailable" description={problemMessage(balances.error)} />
      ) : (
        <DataTable
          label="Commission balances"
          rows={balances.data?.items ?? []}
          getRowId={(r) => r.employeeId}
          loading={balances.isPending}
          columns={[
            {
              id: 'employee',
              header: 'Employee',
              cell: (r) => (
                <Button variant="ghost" onClick={() => setEmployeeId(r.employeeId)}>
                  {r.employeeCode} · {r.employeeName}
                </Button>
              ),
            },
            { id: 'earned', header: 'Earned', align: 'right', cell: (r) => formatAmount(r.earned) },
            {
              id: 'reversed',
              header: 'Reversed',
              align: 'right',
              cell: (r) => formatAmount(r.reversed),
            },
            {
              id: 'settled',
              header: 'Settled',
              align: 'right',
              cell: (r) => formatAmount(r.settled),
            },
            {
              id: 'outstanding',
              header: 'Outstanding',
              align: 'right',
              cell: (r) => formatAmount(r.outstanding),
            },
          ]}
        />
      )}
      <h2 className="my-2 font-semibold">
        Events{' '}
        {employeeId && (
          <Button variant="ghost" size="sm" onClick={() => setEmployeeId('')}>
            Show all
          </Button>
        )}
      </h2>
      <DataTable
        label="Commission events"
        rows={events.data?.items ?? []}
        getRowId={(r) => r.id}
        loading={events.isPending}
        pagination={{ page, pageSize: 25, total: events.data?.total ?? 0, onPageChange: setPage }}
        columns={[
          { id: 'date', header: 'Date', cell: (r) => r.businessDate },
          { id: 'doc', header: 'Document', cell: (r) => r.documentNumber },
          { id: 'employee', header: 'Employee', cell: (r) => r.employeeName },
          { id: 'kind', header: 'Kind', cell: (r) => r.kind },
          {
            id: 'basis',
            header: 'Basis',
            align: 'right',
            cell: (r) => formatAmount(r.basisAmount),
          },
          { id: 'amount', header: 'Amount', align: 'right', cell: (r) => formatAmount(r.amount) },
          { id: 'settled', header: 'Settled', cell: (r) => (r.settled ? 'Yes' : '') },
        ]}
      />
    </PageContainer>
  );
}
