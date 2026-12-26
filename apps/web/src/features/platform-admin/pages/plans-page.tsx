import { useListSubscriptionPlans, useUpdateSubscriptionPlan } from '@erp/api-client';
import type { SubscriptionPlan } from '@erp/contracts';
import {
  Badge,
  Button,
  DataTable,
  type DataTableColumn,
  ErrorState,
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { planMoney } from '../../../shared/plan-card.tsx';
import { invalidatePaths } from '../../../shared/session.tsx';
import { limitLabel, MODULE_LABELS, PLAN_MODULE_OPTIONS } from '../api/platform-api.ts';
import { PlanEditor } from '../components/plan-editor.tsx';

export function PlansPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<SubscriptionPlan | 'new' | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const list = useListSubscriptionPlans({ page, pageSize: 50 });
  const update = useUpdateSubscriptionPlan();
  const change = (
    plan: SubscriptionPlan,
    data: { status?: 'ACTIVE' | 'INACTIVE'; isDefault?: true; isPublic?: boolean },
  ) =>
    update.mutate(
      { id: plan.id, data: { ...data, version: plan.version } },
      {
        onSuccess: () => void invalidatePaths(queryClient, ['/platform', '/public/plans']),
        onError: (error) => toast.error(problemMessage(error)),
      },
    );

  const columns: DataTableColumn<SubscriptionPlan>[] = [
    {
      id: 'name',
      header: 'Plan',
      cell: (p) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{p.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{p.code}</span>
          {p.isDefault ? <Badge>Default</Badge> : null}
        </span>
      ),
    },
    {
      id: 'price',
      header: 'Price',
      cell: (p) =>
        p.monthlyPrice === null ? (
          p.trialDays ? (
            'Trial only'
          ) : (
            'Private'
          )
        ) : (
          <span>
            {planMoney(p.currency, p.monthlyPrice)}
            <span className="block text-xs text-muted-foreground">
              {p.billingInterval === 'YEAR' ? 'Yearly' : 'Monthly'}
              {p.trialDays ? ' ? ' + p.trialDays + ' days free' : ''}
            </span>
          </span>
        ),
    },
    {
      id: 'website',
      header: 'Website',
      cell: (p) => <Badge>{p.isPublic && p.status === 'ACTIVE' ? 'Listed' : 'Hidden'}</Badge>,
    },
    { id: 'users', header: 'Users', align: 'right', cell: (p) => limitLabel(p.maxUsers) },
    { id: 'branches', header: 'Branches', align: 'right', cell: (p) => limitLabel(p.maxBranches) },
    {
      id: 'modules',
      header: 'Modules',
      cell: (p) =>
        p.modules.length === PLAN_MODULE_OPTIONS.length
          ? 'All modules'
          : p.modules.length
            ? p.modules.map((m) => MODULE_LABELS[m]).join(', ')
            : 'Core only',
    },
    { id: 'tenants', header: 'Tenants', align: 'right', cell: (p) => p.tenantCount },
    {
      id: 'status',
      header: 'Status',
      cell: (p) => (
        <StatusBadge status={p.status === 'ACTIVE' ? 'ok' : 'unknown'}>
          {p.status === 'ACTIVE' ? 'Active' : 'Inactive'}
        </StatusBadge>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (p) => (
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDuplicate(false);
              setEditing(p);
            }}
          >
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDuplicate(true);
              setEditing(p);
            }}
          >
            Duplicate
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={update.isPending || p.status !== 'ACTIVE'}
            onClick={() => change(p, { isPublic: !p.isPublic })}
          >
            {p.isPublic ? 'Hide from website' : 'Publish'}
          </Button>
          {!p.isDefault && p.status === 'ACTIVE' ? (
            <Button variant="ghost" size="sm" onClick={() => change(p, { isDefault: true })}>
              Make default
            </Button>
          ) : null}
          {!p.isDefault ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => change(p, { status: p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })}
            >
              {p.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Subscription plans"
        description="Manage pricing, trials, website listings and tenant entitlements."
        actions={
          <Button
            onClick={() => {
              setDuplicate(false);
              setEditing('new');
            }}
          >
            <Plus aria-hidden="true" /> New plan
          </Button>
        }
      />
      {list.isError ? (
        <ErrorState title="Could not load plans" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Subscription plans"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(p) => p.id}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: 50, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
      {editing ? (
        <PlanEditor
          duplicate={duplicate}
          plan={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </PageContainer>
  );
}
