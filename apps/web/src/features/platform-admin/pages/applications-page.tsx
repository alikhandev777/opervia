import {
  getApplicationProof,
  useApproveTenantApplication,
  useListSubscriptionPlans,
  useListTenantApplications,
  useRejectTenantApplication,
} from '@erp/api-client';
import type { TenantApplication, TenantApplicationStatus } from '@erp/contracts';
import {
  Button,
  DataTable,
  type DataTableColumn,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';
import { limitLabel } from '../api/platform-api.ts';

const PAGE_SIZE = 25;
const STATUS_TONE = { PENDING: 'warning', APPROVED: 'ok', REJECTED: 'unknown' } as const;
const STATUS_LABEL = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' } as const;

type Decision = { application: TenantApplication; kind: 'approve' | 'reject' };

function DecisionDialog({ decision, onClose }: { decision: Decision; onClose: () => void }) {
  const queryClient = useQueryClient();
  const plans = useListSubscriptionPlans({ status: 'ACTIVE', pageSize: 200 });
  const approve = useApproveTenantApplication();
  const reject = useRejectTenantApplication();
  const defaultPlan = plans.data?.items.find((p) => p.isDefault)?.id ?? '';
  const [planId, setPlanId] = useState('');
  const [reason, setReason] = useState('');
  const [verified, setVerified] = useState(false);
  const [loadingProof, setLoadingProof] = useState(false);
  const { application, kind } = decision;
  const chosenPlan = application.requestedPlanId || planId || defaultPlan;
  const downloadProof = async () => {
    setLoadingProof(true);
    try {
      const proof = await getApplicationProof(application.id);
      const bytes = Uint8Array.from(atob(proof.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url;
      link.download =
        'payment-proof.' +
        (proof.mime === 'image/png' ? 'png' : proof.mime === 'image/jpeg' ? 'jpg' : 'pdf');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast.error(problemMessage(error));
    } finally {
      setLoadingProof(false);
    }
  };
  const done = (message: string) => {
    toast.success(message);
    void invalidatePaths(queryClient, ['/platform']);
    onClose();
  };
  const fail = (error: unknown) => toast.error(problemMessage(error));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`${kind === 'approve' ? 'Approve' : 'Reject'} ${application.organizationName}`}
        description={`${application.organizationCode} · ${application.ownerDisplayName} <${application.ownerEmail}>`}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (kind === 'approve') {
              approve.mutate(
                {
                  id: application.id,
                  data: {
                    planId: chosenPlan,
                    version: application.version,
                    paymentVerified: verified,
                  },
                },
                {
                  onSuccess: (t) => done(`${t.name} is ready on the ${t.plan.name} plan`),
                  onError: fail,
                },
              );
            } else {
              reject.mutate(
                {
                  id: application.id,
                  data: { reason: reason.trim(), version: application.version },
                },
                { onSuccess: () => done('Application rejected'), onError: fail },
              );
            }
          }}
        >
          {kind === 'approve' ? (
            <>
              {application.ownerAccountExists ? (
                <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                  A user with this email already exists. Approval adds that existing account as the
                  owner; the password entered on the application is not used.
                </p>
              ) : null}
              {application.requestedPlanId ? (
                <div className="space-y-3 rounded-md border border-border p-3">
                  <p className="font-medium">{application.requestedPlanName}</p>
                  <p className="text-sm">
                    {application.quotedCurrency} {application.quotedPrice}
                  </p>
                  {application.hasPaymentProof && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={loadingProof}
                        onClick={() => void downloadProof()}
                      >
                        Download payment proof
                      </Button>
                      <label className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={verified}
                          onChange={(e) => setVerified(e.target.checked)}
                        />
                        I have verified the payment against the account records.
                      </label>
                    </>
                  )}
                </div>
              ) : (
                <FormField
                  label="Plan"
                  hint="Creates the organization with its main branch, warehouse, register, roles and chart of accounts."
                >
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={chosenPlan}
                      onChange={(e) => setPlanId(e.target.value)}
                    >
                      {(plans.data?.items ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {limitLabel(p.maxUsers)} users · {limitLabel(p.maxBranches)}{' '}
                          branches
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
              )}
            </>
          ) : (
            <FormField label="Reason" hint="Recorded in the platform audit trail.">
              {(c) => (
                <Textarea
                  {...c}
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              )}
            </FormField>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {kind === 'approve' ? (
              <Button
                type="submit"
                disabled={
                  !chosenPlan ||
                  approve.isPending ||
                  (Boolean(application.requestedPlanId) &&
                    (!application.hasPaymentProof || !verified))
                }
              >
                {approve.isPending ? 'Provisioning…' : 'Approve and create'}
              </Button>
            ) : (
              <Button
                type="submit"
                variant="destructive"
                disabled={reason.trim().length < 3 || reject.isPending}
              >
                Reject application
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ApplicationsPage() {
  const [status, setStatus] = useState<TenantApplicationStatus | ''>('PENDING');
  const [page, setPage] = useState(1);
  const [decision, setDecision] = useState<Decision | null>(null);
  const list = useListTenantApplications({
    page,
    pageSize: PAGE_SIZE,
    ...(status ? { status } : {}),
  });

  const columns: DataTableColumn<TenantApplication>[] = [
    { id: 'received', header: 'Received', cell: (a) => formatDateTime(a.createdAt) },
    {
      id: 'organization',
      header: 'Organization',
      cell: (a) => (
        <span>
          <span className="font-medium">{a.organizationName}</span>{' '}
          <span className="font-mono text-xs text-muted-foreground">{a.organizationCode}</span>
        </span>
      ),
    },
    {
      id: 'owner',
      header: 'Owner',
      cell: (a) => (
        <span>
          {a.ownerDisplayName} <span className="text-muted-foreground">{a.ownerEmail}</span>
        </span>
      ),
    },
    {
      id: 'region',
      header: 'Currency / timezone',
      cell: (a) => `${a.baseCurrency} · ${a.timezone}`,
    },
    {
      id: 'status',
      header: 'Status',
      cell: (a) => (
        <span title={a.decisionReason ?? undefined}>
          <StatusBadge status={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</StatusBadge>
        </span>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (a) =>
        a.status === 'PENDING' ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button size="sm" onClick={() => setDecision({ application: a, kind: 'approve' })}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDecision({ application: a, kind: 'reject' })}
            >
              Reject
            </Button>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{formatDateTime(a.decidedAt)}</span>
        ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Workspace applications"
        description="Sign-ups waiting for review. Approving one provisions the organization and lets its owner sign in."
      />
      <NativeSelect
        aria-label="Status"
        className="mb-4 w-44"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value as TenantApplicationStatus | '');
          setPage(1);
        }}
      >
        <option value="PENDING">Pending</option>
        <option value="APPROVED">Approved</option>
        <option value="REJECTED">Rejected</option>
        <option value="">All</option>
      </NativeSelect>
      {list.isError ? (
        <ErrorState title="Could not load applications" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Workspace applications"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(a) => a.id}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: PAGE_SIZE, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
      {decision ? <DecisionDialog decision={decision} onClose={() => setDecision(null)} /> : null}
    </PageContainer>
  );
}
