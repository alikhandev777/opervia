import {
  useCreateSubscriptionPlan,
  useListSubscriptionPlans,
  useUpdateSubscriptionPlan,
} from '@erp/api-client';
import type { PlanModule, SubscriptionPlan } from '@erp/contracts';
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
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';
import { limitLabel, MODULE_LABELS, PLAN_MODULE_OPTIONS } from '../api/platform-api.ts';

interface Draft {
  code: string;
  name: string;
  description: string;
  monthlyPrice: string;
  currency: string;
  trialDays: string;
  paymentInstructions: string;
  maxUsers: string;
  maxBranches: string;
  modules: PlanModule[];
}

const emptyDraft: Draft = {
  code: '',
  name: '',
  description: '',
  monthlyPrice: '',
  currency: 'PKR',
  trialDays: '',
  paymentInstructions: '',
  maxUsers: '',
  maxBranches: '',
  modules: [...PLAN_MODULE_OPTIONS],
};

/** Blank = unlimited; otherwise a whole number of at least 1. */
function parseLimit(text: string): number | null | 'invalid' {
  const value = text.trim();
  if (!value) return null;
  return /^[1-9]\d{0,5}$/.test(value) && Number(value) <= 100000 ? Number(value) : 'invalid';
}

function PlanDialog({ plan, onClose }: { plan: SubscriptionPlan | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const create = useCreateSubscriptionPlan();
  const update = useUpdateSubscriptionPlan();
  const [draft, setDraft] = useState<Draft>(
    plan
      ? {
          code: plan.code,
          name: plan.name,
          description: plan.description ?? '',
          monthlyPrice: plan.monthlyPrice ?? '',
          currency: plan.currency,
          trialDays: plan.trialDays === null ? '' : String(plan.trialDays),
          paymentInstructions: plan.paymentInstructions ?? '',
          maxUsers: plan.maxUsers === null ? '' : String(plan.maxUsers),
          maxBranches: plan.maxBranches === null ? '' : String(plan.maxBranches),
          modules: plan.modules,
        }
      : emptyDraft,
  );
  const maxUsers = parseLimit(draft.maxUsers);
  const maxBranches = parseLimit(draft.maxBranches);
  const invalid =
    !draft.name.trim() ||
    (!plan && !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(draft.code)) ||
    !/^[A-Z]{3}$/.test(draft.currency) ||
    (Boolean(draft.monthlyPrice) &&
      !/^(?=.*[1-9])[0-9]{1,12}(\.[0-9]{1,2})?$/.test(draft.monthlyPrice)) ||
    (Boolean(draft.trialDays) &&
      (!/^[0-9]+$/.test(draft.trialDays) ||
        Number(draft.trialDays) < 1 ||
        Number(draft.trialDays) > 365)) ||
    Boolean(draft.monthlyPrice && draft.trialDays) ||
    maxUsers === 'invalid' ||
    maxBranches === 'invalid';
  const pending = create.isPending || update.isPending;
  const done = (message: string) => {
    toast.success(message);
    void invalidatePaths(queryClient, ['/platform']);
    onClose();
  };
  const fail = (error: unknown) => toast.error(problemMessage(error));
  const toggle = (module: PlanModule) =>
    setDraft({
      ...draft,
      modules: draft.modules.includes(module)
        ? draft.modules.filter((m) => m !== module)
        : [...draft.modules, module],
    });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={plan ? `Edit ${plan.name}` : 'New plan'}
        description="Changes apply to every subscribed tenant on their members' next request."
      >
        <form
          className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto pr-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (invalid) return;
            const common = {
              name: draft.name.trim(),
              monthlyPrice: draft.monthlyPrice.trim() || null,
              currency: draft.currency,
              trialDays: draft.trialDays ? Number(draft.trialDays) : null,
              paymentInstructions: draft.paymentInstructions.trim() || null,
              description: draft.description.trim() || null,
              maxUsers,
              maxBranches,
              modules: draft.modules,
            };
            if (plan) {
              update.mutate(
                { id: plan.id, data: { ...common, version: plan.version } },
                { onSuccess: () => done('Plan saved'), onError: fail },
              );
            } else {
              create.mutate(
                { data: { ...common, code: draft.code } },
                { onSuccess: () => done('Plan created'), onError: fail },
              );
            }
          }}
        >
          {!plan ? (
            <FormField label="Code" hint="Upper-case letters, digits, '-' or '_'.">
              {(c) => (
                <Input
                  {...c}
                  value={draft.code}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
                />
              )}
            </FormField>
          ) : null}
          <FormField label="Name">
            {(c) => (
              <Input
                {...c}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Description">
            {(c) => (
              <Textarea
                {...c}
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            )}
          </FormField>
          <fieldset className="space-y-3 rounded-lg border border-border p-3">
            <legend className="px-1 font-medium">Public pricing</legend>
            <p className="text-xs text-muted-foreground">
              Set a monthly price for a paid plan or trial days for a free trial. Leave both blank
              to keep the plan private.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Monthly price">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.monthlyPrice}
                    inputMode="decimal"
                    onChange={(e) => setDraft({ ...draft, monthlyPrice: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Currency">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.currency}
                    onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })}
                  />
                )}
              </FormField>
              <FormField label="Trial days">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.trialDays}
                    inputMode="numeric"
                    onChange={(e) => setDraft({ ...draft, trialDays: e.target.value })}
                  />
                )}
              </FormField>
            </div>
            <FormField
              label="Payment instructions"
              hint="Shown publicly for paid plans. Include the account details customers should use."
            >
              {(c) => (
                <Textarea
                  {...c}
                  rows={3}
                  value={draft.paymentInstructions}
                  onChange={(e) => setDraft({ ...draft, paymentInstructions: e.target.value })}
                />
              )}
            </FormField>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              label="Maximum active users"
              hint="Leave blank for unlimited."
              error={maxUsers === 'invalid' ? 'Enter a whole number from 1 to 100000' : undefined}
            >
              {(c) => (
                <Input
                  {...c}
                  inputMode="numeric"
                  value={draft.maxUsers}
                  onChange={(e) => setDraft({ ...draft, maxUsers: e.target.value })}
                />
              )}
            </FormField>
            <FormField
              label="Maximum active branches"
              hint="Leave blank for unlimited."
              error={
                maxBranches === 'invalid' ? 'Enter a whole number from 1 to 100000' : undefined
              }
            >
              {(c) => (
                <Input
                  {...c}
                  inputMode="numeric"
                  value={draft.maxBranches}
                  onChange={(e) => setDraft({ ...draft, maxBranches: e.target.value })}
                />
              )}
            </FormField>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Modules</legend>
            <p className="text-xs text-muted-foreground">
              Organization settings, users, roles, accounting and the audit trail are always
              included.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {PLAN_MODULE_OPTIONS.map((module) => (
                <label key={module} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={draft.modules.includes(module)}
                    onChange={() => toggle(module)}
                  />
                  {MODULE_LABELS[module]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalid || pending}>
              {plan ? 'Save plan' : 'Create plan'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PlansPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<SubscriptionPlan | 'new' | null>(null);
  const list = useListSubscriptionPlans({ page, pageSize: 50 });
  const update = useUpdateSubscriptionPlan();
  const change = (
    plan: SubscriptionPlan,
    data: { status?: 'ACTIVE' | 'INACTIVE'; isDefault?: true },
  ) =>
    update.mutate(
      { id: plan.id, data: { ...data, version: plan.version } },
      {
        onSuccess: () => void invalidatePaths(queryClient, ['/platform']),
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
          <Button variant="ghost" size="sm" onClick={() => setEditing(p)}>
            Edit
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
        description="Module access and user and branch limits for tenants. Inactive plans keep their tenants but cannot be chosen."
        actions={
          <Button onClick={() => setEditing('new')}>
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
        <PlanDialog plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </PageContainer>
  );
}
