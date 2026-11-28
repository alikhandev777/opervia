import { useCreateAccount, useListAccounts, useUpdateAccount } from '@erp/api-client';
import type { Account, AccountType } from '@erp/contracts';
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
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useForm } from '@tanstack/react-form';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import {
  applyServerErrors,
  clearServerError,
  fieldError,
  problemMessage,
} from '../../../shared/forms.ts';
import { useCan } from '../../../shared/session.tsx';
import { useAccountOptions, useInvalidateLedger } from '../api/accounting-api.ts';

const TYPES: AccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];

function CreateAccountDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const create = useCreateAccount();
  const invalidate = useInvalidateLedger();
  const { headers } = useAccountOptions();
  const [banner, setBanner] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      code: '',
      name: '',
      accountType: 'ASSET' as AccountType,
      parentId: '',
      isPosting: true,
      isControl: false,
    },
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      try {
        await create.mutateAsync({
          data: {
            code: value.code.trim(),
            name: value.name.trim(),
            accountType: value.accountType,
            parentId: value.parentId || null,
            isPosting: value.isPosting,
            isControl: value.isPosting && value.isControl,
          },
        });
        await invalidate();
        toast.success('Account created');
        formApi.reset();
        onOpenChange(false);
      } catch (error) {
        setBanner(applyServerErrors(formApi, error));
      }
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New account"
        description="Header accounts group posting accounts; only posting accounts receive journal lines."
      >
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void form.handleSubmit();
          }}
        >
          {banner ? <ErrorState title="Could not create the account" description={banner} /> : null}
          <div className="grid grid-cols-2 gap-3">
            <form.Field name="code" listeners={clearServerError as never}>
              {(f) => (
                <FormField label="Code" error={fieldError(f.state.meta.errors)}>
                  {(c) => (
                    <Input
                      {...c}
                      value={f.state.value}
                      onChange={(e) => f.handleChange(e.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>
            <form.Field name="accountType">
              {(f) => (
                <FormField label="Type">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={f.state.value}
                      onChange={(e) => f.handleChange(e.target.value as AccountType)}
                    >
                      {TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
              )}
            </form.Field>
          </div>
          <form.Field name="name" listeners={clearServerError as never}>
            {(f) => (
              <FormField label="Name" error={fieldError(f.state.meta.errors)}>
                {(c) => (
                  <Input
                    {...c}
                    value={f.state.value}
                    onChange={(e) => f.handleChange(e.target.value)}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.values.accountType}>
            {(type) => (
              <form.Field name="parentId">
                {(f) => (
                  <FormField
                    label="Parent (header account)"
                    hint="Optional; must be a header of the same type."
                  >
                    {(c) => (
                      <NativeSelect
                        {...c}
                        value={f.state.value}
                        onChange={(e) => f.handleChange(e.target.value)}
                      >
                        <option value="">None (top level)</option>
                        {headers
                          .filter((h) => h.accountType === type)
                          .map((h) => (
                            <option key={h.id} value={h.id}>
                              {h.code} · {h.name}
                            </option>
                          ))}
                      </NativeSelect>
                    )}
                  </FormField>
                )}
              </form.Field>
            )}
          </form.Subscribe>
          <div className="flex gap-6 text-sm">
            <form.Field name="isPosting">
              {(f) => (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={f.state.value}
                    onChange={(e) => f.handleChange(e.target.checked)}
                  />
                  Posting account
                </label>
              )}
            </form.Field>
            <form.Field name="isControl">
              {(f) => (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={f.state.value}
                    onChange={(e) => f.handleChange(e.target.checked)}
                  />
                  Control account (subledger)
                </label>
              )}
            </form.Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(busy) => (
                <Button type="submit" disabled={busy}>
                  {busy ? 'Saving…' : 'Create account'}
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ChartOfAccountsPage() {
  const [q, setQ] = useState('');
  const [type, setType] = useState<AccountType | ''>('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const canManage = useCan('accounting.account.manage');
  const update = useUpdateAccount();
  const invalidate = useInvalidateLedger();
  const list = useListAccounts({
    page,
    pageSize: 50,
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(type ? { accountType: type } : {}),
  });

  const toggleStatus = (account: Account) =>
    update.mutate(
      {
        id: account.id,
        data: {
          status: account.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
          version: account.version,
        },
      },
      {
        onSuccess: () => void invalidate(),
        onError: (error) => toast.error(problemMessage(error)),
      },
    );

  const columns: DataTableColumn<Account>[] = [
    { id: 'code', header: 'Code', cell: (a) => <span className="font-mono">{a.code}</span> },
    {
      id: 'name',
      header: 'Name',
      cell: (a) => <span className={a.isPosting ? '' : 'font-semibold'}>{a.name}</span>,
    },
    { id: 'type', header: 'Type', cell: (a) => a.accountType },
    { id: 'normal', header: 'Normal', cell: (a) => a.normalBalance },
    {
      id: 'flags',
      header: 'Kind',
      cell: (a) => (
        <div className="flex gap-1">
          <Badge>{a.isPosting ? 'Posting' : 'Header'}</Badge>
          {a.isControl ? <Badge tone="info">Control</Badge> : null}
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (a) => (
        <StatusBadge status={a.status === 'ACTIVE' ? 'ok' : 'unknown'}>{a.status}</StatusBadge>
      ),
    },
    ...(canManage
      ? [
          {
            id: 'actions',
            header: <span className="sr-only">Actions</span>,
            align: 'right' as const,
            cell: (a: Account) => (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => toggleStatus(a)}
                disabled={update.isPending}
              >
                {a.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Chart of accounts"
        description="Illustrative retail chart; review with your accountant before production."
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New account
            </Button>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap gap-3">
        <Input
          aria-label="Search accounts"
          placeholder="Search code or name"
          className="max-w-xs"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <NativeSelect
          aria-label="Account type"
          className="max-w-48"
          value={type}
          onChange={(e) => {
            setType(e.target.value as AccountType | '');
            setPage(1);
          }}
        >
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </NativeSelect>
      </div>
      {list.isError ? (
        <ErrorState
          title="Could not load accounts"
          description={problemMessage(list.error)}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <DataTable
          label="Chart of accounts"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(a) => a.id}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: 50, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
      <CreateAccountDialog open={creating} onOpenChange={setCreating} />
    </PageContainer>
  );
}
