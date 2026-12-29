import {
  useChangeTenantPlan,
  useGetTenant,
  useListSubscriptionPlans,
  useListTenants,
  useReactivateTenant,
  useSuspendTenant,
} from '@erp/api-client';
import type { Tenant, TenantStatus } from '@erp/contracts';
import {
  Badge,
  Button,
  DataTable,
  type DataTableColumn,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Eye } from 'lucide-react';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';
import { limitLabel, useStartImpersonationCommand } from '../api/platform-api.ts';

const PAGE_SIZE = 25;

function TenantStatusBadge({ status }: { status: TenantStatus }) {
  return (
    <StatusBadge status={status === 'ACTIVE' ? 'ok' : 'error'}>
      {status === 'ACTIVE' ? 'Active' : 'Suspended'}
    </StatusBadge>
  );
}

function TenantDialog({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const detail = useGetTenant(tenantId);
  const plans = useListSubscriptionPlans({ status: 'ACTIVE', pageSize: 200 });
  const changePlan = useChangeTenantPlan();
  const suspend = useSuspendTenant();
  const reactivate = useReactivateTenant();
  const impersonate = useStartImpersonationCommand();
  const [planId, setPlanId] = useState('');
  const [suspendReason, setSuspendReason] = useState('');
  const [viewAs, setViewAs] = useState('');
  const [viewReason, setViewReason] = useState('');
  const refresh = () => invalidatePaths(queryClient, ['/platform']);
  const fail = (error: unknown) => toast.error(problemMessage(error));

  const tenant = detail.data?.tenant;
  const subscription = detail.data?.subscription;
  const members = detail.data?.members ?? [];
  const activeMembers = members.filter((m) => m.membershipStatus === 'ACTIVE');

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={tenant ? `${tenant.name} (${tenant.code})` : 'Tenant'}
        description={
          tenant
            ? `${tenant.baseCurrency} · ${tenant.timezone} · created ${formatDateTime(tenant.createdAt)}`
            : undefined
        }
      >
        {detail.isError ? (
          <ErrorState
            title="Could not load the tenant"
            description={problemMessage(detail.error)}
          />
        ) : !tenant ? (
          <LoadingSkeleton rows={4} />
        ) : (
          <div className="flex max-h-[70vh] flex-col gap-6 overflow-y-auto pr-1">
            <section aria-label="Status" className="flex flex-wrap items-center gap-3 text-sm">
              <TenantStatusBadge status={tenant.status} />
              <span>
                Plan <strong>{tenant.plan.name}</strong>
              </span>
              <span>{tenant.activeUsers} active users</span>
              <span>{tenant.activeBranches} active branches</span>
              {tenant.suspensionReason ? (
                <span className="w-full text-muted-foreground">
                  Suspended {formatDateTime(tenant.suspendedAt)}: {tenant.suspensionReason}
                </span>
              ) : null}
            </section>

            <section aria-labelledby="tenant-plan" className="flex flex-col gap-2">
              <h3 id="tenant-plan" className="text-sm font-semibold">
                Subscription plan
              </h3>
              <div className="flex flex-wrap items-end gap-2">
                <NativeSelect
                  aria-label="New plan"
                  className="min-w-56"
                  value={planId}
                  onChange={(e) => setPlanId(e.target.value)}
                >
                  <option value="">Choose a plan…</option>
                  {(plans.data?.items ?? [])
                    .filter((p) => p.pricingModel !== 'USAGE')
                    .filter((p) => p.id !== tenant.plan.id || Boolean(subscription?.trialEndsAt))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {limitLabel(p.maxUsers)} users · {limitLabel(p.maxBranches)}{' '}
                        branches
                      </option>
                    ))}
                </NativeSelect>
                <Button
                  variant="outline"
                  disabled={!planId || changePlan.isPending}
                  onClick={() =>
                    changePlan.mutate(
                      { id: tenant.id, data: { planId, version: tenant.version } },
                      {
                        onSuccess: (t) => {
                          toast.success(`Moved to ${t.plan.name}`);
                          setPlanId('');
                          void refresh();
                        },
                        onError: fail,
                      },
                    )
                  }
                >
                  {planId === tenant.plan.id && subscription?.trialEndsAt
                    ? 'Activate paid plan'
                    : 'Change plan'}
                </Button>
              </div>
              {subscription?.trialEndsAt && (
                <p className="text-sm text-muted-foreground">
                  Trial {new Date(subscription.trialEndsAt) <= new Date() ? 'expired' : 'ends'}{' '}
                  {formatDateTime(subscription.trialEndsAt)}. Assign a paid plan after verifying
                  payment to activate continued access.
                </p>
              )}
            </section>

            {subscription && (
              <section aria-label="Plan usage" className="space-y-3 rounded-lg border p-3">
                <h3 className="text-sm font-semibold">Entitlements and usage</h3>
                <dl className="space-y-2 text-sm">
                  {[
                    ['Active users', tenant.activeUsers, subscription.plan.maxUsers],
                    ['Active branches', tenant.activeBranches, subscription.plan.maxBranches],
                    ['Total parties', subscription.parties, subscription.plan.maxParties],
                    [
                      'Transactions today',
                      subscription.dailyTransactions,
                      subscription.plan.maxDailyTransactions,
                    ],
                    [
                      'Storage (MB)',
                      (subscription.storageBytes / 1048576).toFixed(2),
                      subscription.plan.maxStorageMb,
                    ],
                  ].map(([label, used, limit]) => (
                    <div key={String(label)} className="flex justify-between gap-3">
                      <dt>{label}</dt>
                      <dd className="font-medium tabular-nums">
                        {used} / {limit ?? 'Unlimited'}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs text-muted-foreground">
                  Daily allowance resets at midnight in {tenant.timezone}.
                </p>
              </section>
            )}

            <section aria-labelledby="tenant-access" className="flex flex-col gap-2">
              <h3 id="tenant-access" className="text-sm font-semibold">
                Access
              </h3>
              {tenant.status === 'ACTIVE' ? (
                <>
                  <FormField
                    label="Suspension reason"
                    hint="Members lose access on their next request. Data is kept."
                  >
                    {(c) => (
                      <Textarea
                        {...c}
                        rows={2}
                        value={suspendReason}
                        onChange={(e) => setSuspendReason(e.target.value)}
                      />
                    )}
                  </FormField>
                  <div>
                    <Button
                      variant="destructive"
                      disabled={suspendReason.trim().length < 3 || suspend.isPending}
                      onClick={() =>
                        suspend.mutate(
                          {
                            id: tenant.id,
                            data: { reason: suspendReason.trim(), version: tenant.version },
                          },
                          {
                            onSuccess: () => {
                              toast.success('Tenant suspended');
                              setSuspendReason('');
                              void refresh();
                            },
                            onError: fail,
                          },
                        )
                      }
                    >
                      Suspend tenant
                    </Button>
                  </div>
                </>
              ) : (
                <div>
                  <Button
                    disabled={reactivate.isPending}
                    onClick={() =>
                      reactivate.mutate(
                        { id: tenant.id, data: { version: tenant.version } },
                        {
                          onSuccess: () => {
                            toast.success('Tenant reactivated');
                            void refresh();
                          },
                          onError: fail,
                        },
                      )
                    }
                  >
                    Reactivate tenant
                  </Button>
                </div>
              )}
            </section>

            {tenant.status === 'ACTIVE' ? (
              <section aria-labelledby="tenant-view-as" className="flex flex-col gap-2">
                <h3 id="tenant-view-as" className="text-sm font-semibold">
                  View workspace as a member
                </h3>
                <p className="text-sm text-muted-foreground">
                  Read-only for up to one hour. You are signed out of this console until you end it.
                  The tenant&apos;s audit trail records the start, the end and your reason.
                </p>
                <NativeSelect
                  aria-label="Member to view as"
                  value={viewAs}
                  onChange={(e) => setViewAs(e.target.value)}
                >
                  <option value="">Organization owner</option>
                  {activeMembers.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName} · {m.email}
                    </option>
                  ))}
                </NativeSelect>
                <FormField label="Reason for viewing">
                  {(c) => (
                    <Input
                      {...c}
                      placeholder="Support ticket or request"
                      value={viewReason}
                      onChange={(e) => setViewReason(e.target.value)}
                    />
                  )}
                </FormField>
                <div>
                  <Button
                    variant="outline"
                    disabled={viewReason.trim().length < 3 || impersonate.isPending}
                    onClick={() =>
                      impersonate.mutate(
                        {
                          id: tenant.id,
                          data: { userId: viewAs || null, reason: viewReason.trim() },
                        },
                        {
                          onSuccess: () => void navigate({ to: '/workspace' }),
                          onError: fail,
                        },
                      )
                    }
                  >
                    <Eye aria-hidden="true" /> View as member
                  </Button>
                </div>
              </section>
            ) : null}

            <section aria-labelledby="tenant-members" className="flex flex-col gap-2">
              <h3 id="tenant-members" className="text-sm font-semibold">
                Members
              </h3>
              <ul className="divide-y rounded-md border text-sm">
                {members.map((m) => (
                  <li key={m.userId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="font-medium">{m.displayName}</span>
                    <span className="text-muted-foreground">{m.email}</span>
                    <span className="ml-auto flex flex-wrap gap-1">
                      {m.roles.map((r) => (
                        <Badge key={r}>{r}</Badge>
                      ))}
                      {m.membershipStatus !== 'ACTIVE' ? (
                        <StatusBadge status="unknown">Inactive</StatusBadge>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function TenantsPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<TenantStatus | ''>('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useListTenants({
    page,
    pageSize: PAGE_SIZE,
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(status ? { status } : {}),
  });

  const columns: DataTableColumn<Tenant>[] = [
    {
      id: 'name',
      header: 'Tenant',
      cell: (t) => (
        <span>
          <span className="font-medium">{t.name}</span>{' '}
          <span className="font-mono text-xs text-muted-foreground">{t.code}</span>
        </span>
      ),
    },
    { id: 'plan', header: 'Plan', cell: (t) => t.plan.name },
    { id: 'users', header: 'Users', align: 'right', cell: (t) => t.activeUsers },
    { id: 'branches', header: 'Branches', align: 'right', cell: (t) => t.activeBranches },
    { id: 'status', header: 'Status', cell: (t) => <TenantStatusBadge status={t.status} /> },
    { id: 'created', header: 'Created', cell: (t) => formatDateTime(t.createdAt) },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (t) => (
        <Button variant="outline" size="sm" onClick={() => setOpenId(t.id)}>
          Manage
        </Button>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Tenants"
        description="Every organization on the platform, with its plan, usage and access."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <Input
          aria-label="Search tenants"
          placeholder="Search code or name"
          className="max-w-xs"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <NativeSelect
          aria-label="Status"
          className="w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as TenantStatus | '');
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="SUSPENDED">Suspended</option>
        </NativeSelect>
      </div>
      {list.isError ? (
        <ErrorState title="Could not load tenants" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Tenants"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(t) => t.id}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: PAGE_SIZE, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
      {openId ? <TenantDialog tenantId={openId} onClose={() => setOpenId(null)} /> : null}
    </PageContainer>
  );
}
