import {
  useCreateLeaveRequest,
  useDecideLeaveRequest,
  useListEmployees,
  useListLeaveRequests,
  useListLeaveTypes,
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
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const TONE = {
  PENDING: 'warning',
  APPROVED: 'ok',
  REJECTED: 'error',
  CANCELLED: 'unknown',
} as const;

/** Leave requests and approvals; approved unpaid leave reduces payable days in payroll. */
export function LeavePage() {
  const allowed = useCan('hr.read');
  const canRequest = useCan('hr.leave.request');
  const canApprove = useCan('hr.leave.approve');
  const session = useSession();
  const qc = useQueryClient();
  const today = todayIn(session?.activeOrganization?.timezone);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const list = useListLeaveRequests(
    { page, pageSize: 25, status: status || undefined },
    { query: { enabled: allowed } },
  );
  const employees = useListEmployees(
    { pageSize: 200, status: 'ACTIVE' },
    { query: { enabled: canRequest } },
  );
  const types = useListLeaveTypes({ query: { enabled: canRequest } });
  const create = useCreateLeaveRequest();
  const decide = useDecideLeaveRequest();
  const [form, setForm] = useState({
    employeeId: '',
    leaveTypeId: '',
    startDate: today,
    endDate: today,
    reason: '',
  });
  const refresh = () => invalidatePaths(qc, ['/leave-requests']);
  if (!allowed)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot view leave." />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Leave"
        description="Requests, approvals and history. Decisions are audited."
      />
      {canRequest && (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>New leave request</CardTitle>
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
            <FormField label="Leave type">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={form.leaveTypeId}
                  onChange={(e) => setForm({ ...form, leaveTypeId: e.target.value })}
                >
                  <option value="">Select</option>
                  {types.data?.items
                    .filter((t) => t.status === 'ACTIVE')
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} {t.paid ? '' : '(unpaid)'}
                      </option>
                    ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Reason">
              {(c) => (
                <Input
                  {...c}
                  maxLength={300}
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="From">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.startDate}
                  onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="To">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.endDate}
                  onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                />
              )}
            </FormField>
            <Button
              className="self-end"
              disabled={create.isPending || !form.employeeId || !form.leaveTypeId}
              onClick={() =>
                create.mutate(
                  { data: { ...form, reason: form.reason.trim() || null } },
                  {
                    onSuccess: () => {
                      toast.success('Leave requested');
                      void refresh();
                    },
                    onError: (e) => toast.error(problemMessage(e)),
                  },
                )
              }
            >
              Submit request
            </Button>
          </CardContent>
        </Card>
      )}
      <FormField label="Status" className="mb-2 w-48">
        {(c) => (
          <NativeSelect
            {...c}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All</option>
            {['PENDING', 'APPROVED', 'REJECTED'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      {list.error ? (
        <ErrorState title="Leave unavailable" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Leave requests"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          columns={[
            { id: 'employee', header: 'Employee', cell: (r) => r.employeeName },
            {
              id: 'type',
              header: 'Type',
              cell: (r) => `${r.leaveTypeName}${r.paid ? '' : ' (unpaid)'}`,
            },
            { id: 'dates', header: 'Dates', cell: (r) => `${r.startDate} – ${r.endDate}` },
            { id: 'days', header: 'Days', cell: (r) => r.days },
            {
              id: 'status',
              header: 'Status',
              cell: (r) => <StatusBadge status={TONE[r.status]}>{r.status}</StatusBadge>,
            },
            {
              id: 'actions',
              header: <span className="sr-only">Actions</span>,
              align: 'right',
              cell: (r) =>
                canApprove && r.status === 'PENDING' ? (
                  <div className="flex justify-end gap-1">
                    {(['APPROVED', 'REJECTED'] as const).map((decision) => (
                      <Button
                        key={decision}
                        size="sm"
                        variant={decision === 'APPROVED' ? 'outline' : 'ghost'}
                        disabled={decide.isPending}
                        onClick={() =>
                          decide.mutate(
                            { id: r.id, data: { decision } },
                            {
                              onSuccess: () => void refresh(),
                              onError: (e) => toast.error(problemMessage(e)),
                            },
                          )
                        }
                      >
                        {decision === 'APPROVED' ? 'Approve' : 'Reject'}
                      </Button>
                    ))}
                  </div>
                ) : null,
            },
          ]}
        />
      )}
    </PageContainer>
  );
}
