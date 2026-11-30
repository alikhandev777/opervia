import {
  useCloseFiscalPeriod,
  useCloseFiscalYear,
  useCreateFiscalYear,
  useGetPeriodCloseChecklist,
  useReopenFiscalPeriod,
} from '@erp/api-client';
import type { FiscalPeriod } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  DataTable,
  type DataTableColumn,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { useFiscalYears, useInvalidateLedger } from '../api/accounting-api.ts';

type Action = { period: FiscalPeriod; target: 'SOFT_CLOSED' | 'CLOSED' | 'OPEN' } | null;
const STATUS_TONE = { OPEN: 'ok', SOFT_CLOSED: 'warning', CLOSED: 'error' } as const;
const LABEL = { SOFT_CLOSED: 'Soft-close', CLOSED: 'Close', OPEN: 'Reopen' } as const;

export function FiscalPeriodsPage() {
  const years = useFiscalYears();
  const canClose = useCan('accounting.period.close');
  const canReopen = useCan('accounting.period.reopen');
  const canManage = useCan('accounting.period.manage');
  const close = useCloseFiscalPeriod();
  const reopen = useReopenFiscalPeriod();
  const createYear = useCreateFiscalYear();
  const invalidate = useInvalidateLedger();
  const [action, setAction] = useState<Action>(null);
  const [reason, setReason] = useState('');
  const [yearForm, setYearForm] = useState({ code: '', startDate: '' });
  const canCloseYear = useCan('accounting.year_close');
  const canReports = useCan('reports.financial.read');
  const closeYear = useCloseFiscalYear();
  const [yearClose, setYearClose] = useState<{ id: string; code: string } | null>(null);
  const [checklistFor, setChecklistFor] = useState<FiscalPeriod | null>(null);
  const checklist = useGetPeriodCloseChecklist(
    { periodId: checklistFor?.id ?? '' },
    { query: { enabled: !!checklistFor && canReports } },
  );

  const submit = () => {
    if (!action) return;
    const done = {
      onSuccess: () => {
        toast.success(
          `Period ${action.period.periodNo} ${action.target === 'OPEN' ? 'reopened' : 'updated'}`,
        );
        setAction(null);
        setReason('');
        void invalidate();
      },
      onError: (error: unknown) => toast.error(problemMessage(error)),
    };
    if (action.target === 'OPEN') {
      reopen.mutate(
        { id: action.period.id, data: { reason, version: action.period.version } },
        done,
      );
    } else {
      close.mutate(
        {
          id: action.period.id,
          data: { targetStatus: action.target, reason, version: action.period.version },
        },
        done,
      );
    }
  };

  const columns: DataTableColumn<FiscalPeriod>[] = [
    { id: 'no', header: 'Period', cell: (p) => p.periodNo },
    { id: 'range', header: 'Dates', cell: (p) => `${p.startDate} – ${p.endDate}` },
    {
      id: 'status',
      header: 'Status',
      cell: (p) => (
        <StatusBadge status={STATUS_TONE[p.status]}>{p.status.replace('_', ' ')}</StatusBadge>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (p) => (
        <div className="flex justify-end gap-1">
          {canReports ? (
            <Button variant="ghost" size="sm" onClick={() => setChecklistFor(p)}>
              Checklist
            </Button>
          ) : null}
          {canClose && p.status === 'OPEN' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAction({ period: p, target: 'SOFT_CLOSED' })}
            >
              Soft-close
            </Button>
          ) : null}
          {canClose && p.status !== 'CLOSED' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAction({ period: p, target: 'CLOSED' })}
            >
              Close
            </Button>
          ) : null}
          {canReopen && p.status !== 'OPEN' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAction({ period: p, target: 'OPEN' })}
            >
              Reopen
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Fiscal periods"
        description="Soft-closed periods accept postings only from users with journal.post_soft_closed; closed periods accept none."
      />
      {canManage ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>New fiscal year</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                createYear.mutate(
                  { data: yearForm },
                  {
                    onSuccess: () => {
                      toast.success(`Fiscal year ${yearForm.code} created`);
                      setYearForm({ code: '', startDate: '' });
                      void invalidate();
                    },
                    onError: (error) => toast.error(problemMessage(error)),
                  },
                );
              }}
            >
              <FormField label="Code" className="w-40">
                {(c) => (
                  <Input
                    {...c}
                    placeholder="FY2027"
                    value={yearForm.code}
                    onChange={(e) => setYearForm({ ...yearForm, code: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="First day" className="w-48">
                {(c) => (
                  <Input
                    {...c}
                    type="date"
                    value={yearForm.startDate}
                    onChange={(e) => setYearForm({ ...yearForm, startDate: e.target.value })}
                  />
                )}
              </FormField>
              <Button
                type="submit"
                disabled={createYear.isPending || !yearForm.code || !yearForm.startDate}
              >
                Create with 12 monthly periods
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : null}
      {years.isPending ? (
        <LoadingSkeleton rows={4} />
      ) : years.isError ? (
        <ErrorState title="Could not load fiscal years" description={problemMessage(years.error)} />
      ) : (
        <div className="flex flex-col gap-6">
          {years.data.items.map((y) => (
            <section key={y.id} aria-label={`Fiscal year ${y.code}`}>
              <h2 className="mb-2 font-semibold">
                {y.code}{' '}
                <span className="text-sm font-normal text-muted-foreground">
                  ({y.startDate} – {y.endDate}) · {y.status}
                </span>
                {canCloseYear && y.status !== 'CLOSED' ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-3"
                    onClick={() => setYearClose({ id: y.id, code: y.code })}
                  >
                    Close year
                  </Button>
                ) : null}
              </h2>
              <DataTable
                label={`Periods of ${y.code}`}
                columns={columns}
                rows={y.periods}
                getRowId={(p) => p.id}
              />
            </section>
          ))}
        </div>
      )}
      {checklistFor ? (
        <Card className="mt-6" aria-label="Close checklist">
          <CardHeader>
            <CardTitle>
              Close checklist · period {checklistFor.periodNo} ({checklistFor.startDate} –{' '}
              {checklistFor.endDate})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {checklist.isPending ? (
              <LoadingSkeleton rows={3} />
            ) : checklist.isError ? (
              <ErrorState
                title="Checklist unavailable"
                description={problemMessage(checklist.error)}
              />
            ) : (
              <>
                {checklist.data.checks.map((c) => (
                  <div key={c.code} className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      status={
                        c.status === 'PASS' ? 'ok' : c.status === 'WARN' ? 'warning' : 'error'
                      }
                    >
                      {c.status}
                    </StatusBadge>
                    <strong>{c.label}</strong>
                    <span className="text-sm text-muted-foreground">{c.detail}</span>
                  </div>
                ))}
                <p role="status">
                  {checklist.data.readyToClose
                    ? 'No blocking issues. Review warnings before closing.'
                    : 'Blocking issues remain. Resolve FAIL items before closing.'}
                </p>
              </>
            )}
            <Button variant="outline" className="w-fit" onClick={() => setChecklistFor(null)}>
              Hide checklist
            </Button>
          </CardContent>
        </Card>
      ) : null}
      <ConfirmDialog
        open={yearClose !== null}
        onOpenChange={(o) => !o && setYearClose(null)}
        title={yearClose ? `Close fiscal year ${yearClose.code}` : ''}
        description="Soft-close the year-end period and close every other period first. Net profit moves to retained earnings in one closing journal dated the year end."
        confirmLabel="Close year"
        destructive
        pending={closeYear.isPending}
        onConfirm={() => {
          if (!yearClose) return;
          closeYear.mutate(
            { id: yearClose.id, data: { reason } },
            {
              onSuccess: () => {
                toast.success(`Fiscal year ${yearClose.code} closed`);
                setYearClose(null);
                setReason('');
                void invalidate();
              },
              onError: (error) => toast.error(problemMessage(error)),
            },
          );
        }}
      >
        <FormField label="Reason" hint="At least 3 characters.">
          {(c) => <Textarea {...c} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </FormField>
      </ConfirmDialog>
      <ConfirmDialog
        open={action !== null}
        onOpenChange={(o) => !o && setAction(null)}
        title={action ? `${LABEL[action.target]} period ${action.period.periodNo}` : ''}
        description="A reason is required and recorded in the audit trail."
        confirmLabel={action ? LABEL[action.target] : 'Confirm'}
        destructive={action?.target === 'CLOSED'}
        pending={close.isPending || reopen.isPending}
        onConfirm={submit}
      >
        <FormField label="Reason" hint="At least 3 characters.">
          {(c) => <Textarea {...c} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </FormField>
      </ConfirmDialog>
    </PageContainer>
  );
}
