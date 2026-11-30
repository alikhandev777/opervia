import {
  useCreateEmployee,
  useCreateEmployeeCompensation,
  useListDepartments,
  useListEmployeeCompensation,
  useListEmployees,
  useListSalaryComponents,
  useListSalespeople,
  useUpdateEmployee,
} from '@erp/api-client';
import type { CreateEmployeeRequest, Employee } from '@erp/contracts';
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
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const EMPTY = (date: string): CreateEmployeeRequest => ({
  code: '',
  fullName: '',
  hireDate: date,
  designation: null,
  departmentId: null,
  userId: null,
  email: null,
  phone: null,
  bankName: null,
  bankAccountTitle: null,
  bankAccountNumber: null,
});

function Compensation({ employee }: { employee: Employee }) {
  const canManage = useCan('hr.manage');
  const qc = useQueryClient();
  const list = useListEmployeeCompensation(employee.id);
  const components = useListSalaryComponents({ query: { enabled: canManage } });
  const create = useCreateEmployeeCompensation();
  const [from, setFrom] = useState(employee.hireDate);
  const [basic, setBasic] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>
          Compensation · {employee.code} {employee.fullName}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {list.error && <ErrorState title="Unavailable" description={problemMessage(list.error)} />}
        {list.data?.items.map((c) => (
          <p key={c.id} className="text-sm">
            From {c.effectiveFrom}: basic {formatAmount(c.basicSalary)}
            {c.components
              .map(
                (x) => ` · ${x.name} ${x.value}${x.calculation === 'PERCENT_OF_BASIC' ? '%' : ''}`,
              )
              .join('')}
          </p>
        ))}
        {canManage && (
          <div className="grid gap-2 sm:grid-cols-3">
            <FormField label="Effective from">
              {(c) => (
                <Input {...c} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              )}
            </FormField>
            <FormField label="Monthly basic salary">
              {(c) => <MoneyInput {...c} scale={6} value={basic} onValueChange={setBasic} />}
            </FormField>
            {components.data?.items
              .filter((x) => x.status === 'ACTIVE')
              .map((x) => (
                <FormField
                  key={x.id}
                  label={`${x.name} (${x.calculation === 'FIXED' ? 'amount' : '%'})`}
                >
                  {(c) => (
                    <Input
                      {...c}
                      inputMode="decimal"
                      value={values[x.id] ?? ''}
                      onChange={(e) => setValues((v) => ({ ...v, [x.id]: e.target.value }))}
                    />
                  )}
                </FormField>
              ))}
            <Button
              className="self-end"
              disabled={create.isPending || !basic}
              onClick={() =>
                create.mutate(
                  {
                    id: employee.id,
                    data: {
                      effectiveFrom: from,
                      basicSalary: basic,
                      components: Object.entries(values)
                        .filter(([, v]) => v.trim())
                        .map(([componentId, value]) => ({ componentId, value: value.trim() })),
                    },
                  },
                  {
                    onSuccess: () => {
                      toast.success('Compensation version added');
                      void invalidatePaths(qc, ['/employees']);
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Add version
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Employee master (spec §13). Bank numbers stay masked without hr.bank.read. */
export function EmployeesPage() {
  const allowed = useCan('hr.read');
  const canManage = useCan('hr.manage');
  const session = useSession();
  const qc = useQueryClient();
  const today = todayIn(session?.activeOrganization?.timezone);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const list = useListEmployees(
    { page, pageSize: 25, q: q || undefined },
    { query: { enabled: allowed } },
  );
  const departments = useListDepartments({ query: { enabled: canManage } });
  const users = useListSalespeople({ query: { enabled: canManage } });
  const create = useCreateEmployee();
  const update = useUpdateEmployee();
  const [form, setForm] = useState<CreateEmployeeRequest | null>(null);
  const [selected, setSelected] = useState<Employee | null>(null);
  const refresh = () => invalidatePaths(qc, ['/employees']);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view employees." />
      </PageContainer>
    );
  const set = (patch: Partial<CreateEmployeeRequest>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));
  return (
    <PageContainer>
      <PageHeader
        title="Employees"
        description="Employee master, logins used for sales attribution, and effective-dated compensation."
        actions={
          canManage ? (
            <Button onClick={() => setForm(EMPTY(today))}>New employee</Button>
          ) : undefined
        }
      />
      {form && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New employee</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-2 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate(
                  { data: form },
                  {
                    onSuccess: (emp) => {
                      toast.success(`${emp.code} created`);
                      setForm(null);
                      setSelected(emp);
                      void refresh();
                    },
                    onError: (err) => toast.error(problemMessage(err)),
                  },
                );
              }}
            >
              <FormField label="Code">
                {(c) => (
                  <Input
                    {...c}
                    value={form.code}
                    onChange={(e) => set({ code: e.target.value.toUpperCase() })}
                  />
                )}
              </FormField>
              <FormField label="Full name">
                {(c) => (
                  <Input
                    {...c}
                    value={form.fullName}
                    onChange={(e) => set({ fullName: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Hire date">
                {(c) => (
                  <Input
                    {...c}
                    type="date"
                    value={form.hireDate}
                    onChange={(e) => set({ hireDate: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Designation">
                {(c) => (
                  <Input
                    {...c}
                    value={form.designation ?? ''}
                    onChange={(e) => set({ designation: e.target.value || null })}
                  />
                )}
              </FormField>
              <FormField label="Department">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={form.departmentId ?? ''}
                    onChange={(e) => set({ departmentId: e.target.value || null })}
                  >
                    <option value="">None</option>
                    {departments.data?.items.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} · {d.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Login (for sales attribution)">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={form.userId ?? ''}
                    onChange={(e) => set({ userId: e.target.value || null })}
                  >
                    <option value="">No login</option>
                    {users.data?.items.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.displayName}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField label="Phone">
                {(c) => (
                  <Input
                    {...c}
                    value={form.phone ?? ''}
                    onChange={(e) => set({ phone: e.target.value || null })}
                  />
                )}
              </FormField>
              <FormField label="Bank name">
                {(c) => (
                  <Input
                    {...c}
                    value={form.bankName ?? ''}
                    onChange={(e) => set({ bankName: e.target.value || null })}
                  />
                )}
              </FormField>
              <FormField label="Account number">
                {(c) => (
                  <Input
                    {...c}
                    autoComplete="off"
                    value={form.bankAccountNumber ?? ''}
                    onChange={(e) =>
                      set({
                        bankAccountNumber: e.target.value || null,
                        bankAccountTitle: form.fullName || null,
                      })
                    }
                  />
                )}
              </FormField>
              <div className="flex gap-2 sm:col-span-3">
                <Button type="submit" disabled={create.isPending || !form.code || !form.fullName}>
                  Create employee
                </Button>
                <Button type="button" variant="outline" onClick={() => setForm(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
      <FormField label="Search" className="mb-2 w-72">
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
      {list.error ? (
        <ErrorState title="Employees unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Employees"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            {
              id: 'code',
              header: 'Employee',
              cell: (r) => (
                <Button variant="ghost" onClick={() => setSelected(r)}>
                  {r.code} · {r.fullName}
                </Button>
              ),
            },
            { id: 'designation', header: 'Designation', cell: (r) => r.designation ?? '' },
            { id: 'department', header: 'Department', cell: (r) => r.departmentName ?? '' },
            { id: 'hired', header: 'Hired', cell: (r) => r.hireDate },
            {
              id: 'basic',
              header: 'Basic',
              align: 'right',
              cell: (r) => formatAmount(r.currentBasicSalary),
            },
            { id: 'bank', header: 'Account', cell: (r) => r.bankAccountNumber ?? '' },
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
              align: 'right',
              cell: (r) =>
                canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate(
                        {
                          id: r.id,
                          data: {
                            version: r.version,
                            status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                            terminationDate: r.status === 'ACTIVE' ? today : null,
                          },
                        },
                        {
                          onSuccess: () => void refresh(),
                          onError: (e) => toast.error(problemMessage(e)),
                        },
                      )
                    }
                  >
                    {r.status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}
                  </Button>
                ) : null,
            },
          ]}
        />
      )}
      {selected && <Compensation key={selected.id} employee={selected} />}
    </PageContainer>
  );
}
