import {
  useCreateDepartment,
  useCreateLeaveType,
  useCreateSalaryComponent,
  useListDepartments,
  useListLeaveTypes,
  useListSalaryComponents,
} from '@erp/api-client';
import type { CreateSalaryComponentRequest } from '@erp/contracts';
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

/** Departments, salary components and leave types. */
export function HrSetupPage() {
  const allowed = useCan('hr.read');
  const canManage = useCan('hr.manage');
  const qc = useQueryClient();
  const departments = useListDepartments({ query: { enabled: allowed } });
  const components = useListSalaryComponents({ query: { enabled: allowed } });
  const leaveTypes = useListLeaveTypes({ query: { enabled: allowed } });
  const createDept = useCreateDepartment();
  const createComp = useCreateSalaryComponent();
  const createLeave = useCreateLeaveType();
  const [dept, setDept] = useState({ code: '', name: '' });
  const [comp, setComp] = useState<CreateSalaryComponentRequest>({
    code: '',
    name: '',
    kind: 'EARNING',
    calculation: 'FIXED',
  });
  const [leave, setLeave] = useState({ code: '', name: '', paid: true, days: '' });
  const done = (msg: string, paths: string[]) => ({
    onSuccess: () => {
      toast.success(msg);
      void invalidatePaths(qc, paths);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  });
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view HR setup." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="HR setup"
        description="Departments, typed salary components (fixed or percent of basic, no formulas) and leave types. Unpaid leave prorates payroll."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Departments</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            <DataTable
              label="Departments"
              rows={departments.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={departments.isPending}
              columns={[
                { id: 'code', header: 'Code', cell: (r) => r.code },
                { id: 'name', header: 'Name', cell: (r) => r.name },
              ]}
            />
            {canManage && (
              <>
                <FormField label="Code">
                  {(c) => (
                    <Input
                      {...c}
                      value={dept.code}
                      onChange={(e) => setDept({ ...dept, code: e.target.value.toUpperCase() })}
                    />
                  )}
                </FormField>
                <FormField label="Name">
                  {(c) => (
                    <Input
                      {...c}
                      value={dept.name}
                      onChange={(e) => setDept({ ...dept, name: e.target.value })}
                    />
                  )}
                </FormField>
                <Button
                  disabled={createDept.isPending || !dept.code || !dept.name}
                  onClick={() =>
                    createDept.mutate({ data: dept }, done('Department created', ['/departments']))
                  }
                >
                  Add department
                </Button>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Salary components</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            <DataTable
              label="Salary components"
              rows={components.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={components.isPending}
              columns={[
                { id: 'code', header: 'Code', cell: (r) => r.code },
                { id: 'name', header: 'Name', cell: (r) => r.name },
                { id: 'kind', header: 'Kind', cell: (r) => r.kind.replace('_', ' ') },
                {
                  id: 'calc',
                  header: 'Calculation',
                  cell: (r) => (r.calculation === 'FIXED' ? 'Fixed' : '% of basic'),
                },
              ]}
            />
            {canManage && (
              <>
                <FormField label="Code">
                  {(c) => (
                    <Input
                      {...c}
                      value={comp.code}
                      onChange={(e) => setComp({ ...comp, code: e.target.value.toUpperCase() })}
                    />
                  )}
                </FormField>
                <FormField label="Name">
                  {(c) => (
                    <Input
                      {...c}
                      value={comp.name}
                      onChange={(e) => setComp({ ...comp, name: e.target.value })}
                    />
                  )}
                </FormField>
                <FormField label="Kind">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={comp.kind}
                      onChange={(e) =>
                        setComp({
                          ...comp,
                          kind: e.target.value as CreateSalaryComponentRequest['kind'],
                        })
                      }
                    >
                      <option value="EARNING">Earning / allowance</option>
                      <option value="DEDUCTION">Employee deduction</option>
                      <option value="EMPLOYER_CONTRIBUTION">Employer contribution</option>
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Calculation">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={comp.calculation}
                      onChange={(e) =>
                        setComp({
                          ...comp,
                          calculation: e.target
                            .value as CreateSalaryComponentRequest['calculation'],
                        })
                      }
                    >
                      <option value="FIXED">Fixed monthly amount</option>
                      <option value="PERCENT_OF_BASIC">Percent of basic</option>
                    </NativeSelect>
                  )}
                </FormField>
                <Button
                  disabled={createComp.isPending || !comp.code || !comp.name}
                  onClick={() =>
                    createComp.mutate(
                      { data: comp },
                      done('Component created', ['/salary-components']),
                    )
                  }
                >
                  Add component
                </Button>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Leave types</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            <DataTable
              label="Leave types"
              rows={leaveTypes.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={leaveTypes.isPending}
              columns={[
                { id: 'code', header: 'Code', cell: (r) => r.code },
                { id: 'name', header: 'Name', cell: (r) => r.name },
                { id: 'paid', header: 'Paid', cell: (r) => (r.paid ? 'Yes' : 'No') },
                { id: 'days', header: 'Days / year', cell: (r) => r.annualEntitlementDays ?? '' },
              ]}
            />
            {canManage && (
              <>
                <FormField label="Code">
                  {(c) => (
                    <Input
                      {...c}
                      value={leave.code}
                      onChange={(e) => setLeave({ ...leave, code: e.target.value.toUpperCase() })}
                    />
                  )}
                </FormField>
                <FormField label="Name">
                  {(c) => (
                    <Input
                      {...c}
                      value={leave.name}
                      onChange={(e) => setLeave({ ...leave, name: e.target.value })}
                    />
                  )}
                </FormField>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={leave.paid}
                    onChange={(e) => setLeave({ ...leave, paid: e.target.checked })}
                  />
                  Paid leave
                </label>
                <Button
                  disabled={createLeave.isPending || !leave.code || !leave.name}
                  onClick={() =>
                    createLeave.mutate(
                      {
                        data: {
                          code: leave.code,
                          name: leave.name,
                          paid: leave.paid,
                          annualEntitlementDays: leave.days || null,
                        },
                      },
                      done('Leave type created', ['/leave-types']),
                    )
                  }
                >
                  Add leave type
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
