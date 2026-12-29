import { useListSubscriptionPlans, useUpdateSubscriptionPlan } from '@erp/api-client';
import type { SubscriptionPlan } from '@erp/contracts';
import {
  ActionMenu,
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
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { planMoney } from '../../../shared/plan-card.tsx';
import { invalidatePaths } from '../../../shared/session.tsx';
import { limitLabel, MODULE_LABELS, PLAN_MODULE_OPTIONS } from '../api/platform-api.ts';
import { PlanEditorPage } from './plan-editor-page.tsx';

export function PlansPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { editor?: string; duplicate?: boolean };
  const openEditor = (editor: string, duplicate = false) =>
    void navigate({
      to: '/platform/plans',
      search: { editor, ...(duplicate ? { duplicate: true } : {}) },
    });
  const closeEditor = () => void navigate({ to: '/platform/plans', search: {} });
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
          <span className="text-xs text-muted-foreground">v{p.revision}</span>
          {p.isDefault ? <Badge>Default</Badge> : null}
          {p.pricingModel === 'USAGE' ? <Badge>Custom</Badge> : null}
        </span>
      ),
    },
    {
      id: 'price',
      header: 'Price',
      cell: (p) =>
        p.pricingModel === 'USAGE' ? (
          'Per item'
        ) : p.monthlyPrice === null ? (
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
              {p.trialDays ? ' · ' + p.trialDays + ' days free' : ''}
            </span>
          </span>
        ),
    },
    {
      id: 'website',
      header: 'Website',
      cell: (p) => <Badge>{p.isPublic && p.status === 'ACTIVE' ? 'Listed' : 'Hidden'}</Badge>,
    },
    {
      id: 'users',
      header: 'Users',
      align: 'right',
      cell: (p) => (p.pricingModel === 'USAGE' ? 'Chosen' : limitLabel(p.maxUsers)),
    },
    {
      id: 'branches',
      header: 'Branches',
      align: 'right',
      cell: (p) => (p.pricingModel === 'USAGE' ? 'Chosen' : limitLabel(p.maxBranches)),
    },
    {
      id: 'modules',
      header: 'Modules',
      cell: (p) =>
        p.pricingModel === 'USAGE'
          ? 'Chosen'
          : p.modules.length === PLAN_MODULE_OPTIONS.length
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
      align: 'center',
      className: 'w-12',
      cell: (p) => (
        <ActionMenu
          label={`Actions for ${p.name}`}
          items={[
            {
              label: 'Edit',
              onSelect: () => openEditor(p.id),
            },
            {
              label: 'Duplicate',
              onSelect: () => openEditor(p.id, true),
            },
            {
              label: p.isPublic ? 'Hide from website' : 'Publish',
              disabled: update.isPending || p.status !== 'ACTIVE',
              onSelect: () => change(p, { isPublic: !p.isPublic }),
            },
            {
              label: 'Make default',
              hidden: p.isDefault || p.status !== 'ACTIVE',
              onSelect: () => change(p, { isDefault: true }),
            },
            {
              label: p.status === 'ACTIVE' ? 'Deactivate' : 'Activate',
              hidden: p.isDefault,
              destructive: p.status === 'ACTIVE',
              onSelect: () => change(p, { status: p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }),
            },
          ]}
        />
      ),
    },
  ];

  if (search.editor === 'new') return <PlanEditorPage plan={null} onClose={closeEditor} />;
  if (search.editor) {
    const target = list.data?.items.find((p) => p.id === search.editor);
    if (target)
      return (
        <PlanEditorPage
          key={`${target.id}-${search.duplicate ? 'dup' : 'edit'}`}
          plan={target}
          duplicate={search.duplicate === true}
          onClose={closeEditor}
        />
      );
    return (
      <PageContainer>
        {list.isPending ? (
          <p className="text-sm text-muted-foreground">Loading plan…</p>
        ) : (
          <>
            <ErrorState title="Plan not found" description="It may have been removed." />
            <Button className="mt-4" onClick={closeEditor}>
              Back to plans
            </Button>
          </>
        )}
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="Subscription plans"
        description="Manage pricing, trials, website listings and tenant entitlements."
        actions={
          <Button onClick={() => openEditor('new')}>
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
    </PageContainer>
  );
}
