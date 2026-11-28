import { useCreateRole, useListPermissions, useListRoles, useUpdateRole } from '@erp/api-client';
import type { Role } from '@erp/contracts';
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

interface RoleDraft {
  id?: string;
  version?: number;
  code: string;
  name: string;
  permissions: string[];
}

export function RolesPage() {
  const canManage = useCan('roles.manage');
  const roles = useListRoles({ pageSize: 200 });
  const catalog = useListPermissions();
  const create = useCreateRole();
  const update = useUpdateRole();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<RoleDraft | null>(null);

  const modules = [...new Set((catalog.data?.items ?? []).map((p) => p.module))];
  const save = () => {
    if (!draft) return;
    const handlers = {
      onSuccess: () => {
        toast.success('Role saved');
        setDraft(null);
        void invalidatePaths(queryClient, ['/roles', '/auth/me', '/users']);
      },
      onError: (error: unknown) => toast.error(problemMessage(error)),
    };
    if (draft.id)
      update.mutate(
        {
          id: draft.id,
          data: {
            name: draft.name,
            permissions: draft.permissions,
            version: draft.version as number,
          },
        },
        handlers,
      );
    else
      create.mutate(
        { data: { code: draft.code, name: draft.name, permissions: draft.permissions } },
        handlers,
      );
  };

  const columns: DataTableColumn<Role>[] = [
    { id: 'name', header: 'Role', cell: (r) => <span className="font-medium">{r.name}</span> },
    {
      id: 'code',
      header: 'Code',
      cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
    },
    { id: 'perms', header: 'Permissions', cell: (r) => r.permissions.length },
    { id: 'users', header: 'Users', cell: (r) => r.assignedUserCount },
    {
      id: 'system',
      header: '',
      cell: (r) => (r.isSystem ? <Badge tone="info">System</Badge> : null),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Roles"
        description="Permission bundles assigned to users. The owner role is fixed."
        actions={
          canManage ? (
            <Button onClick={() => setDraft({ code: '', name: '', permissions: [] })}>
              <Plus aria-hidden="true" /> New role
            </Button>
          ) : null
        }
      />
      {roles.isError ? (
        <ErrorState title="Could not load roles" description={problemMessage(roles.error)} />
      ) : (
        <DataTable
          label="Roles"
          columns={columns}
          rows={roles.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={roles.isPending}
          {...(canManage
            ? {
                onRowClick: (r: Role) =>
                  !r.isSystem &&
                  setDraft({
                    id: r.id,
                    version: r.version,
                    code: r.code,
                    name: r.name,
                    permissions: r.permissions,
                  }),
              }
            : {})}
        />
      )}
      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent title={draft?.id ? `Edit ${draft.name}` : 'New role'} className="max-w-2xl">
          {draft ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <FormField label="Code" hint="lower_case, unique">
                  {(c) => (
                    <Input
                      {...c}
                      disabled={Boolean(draft.id)}
                      value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                    />
                  )}
                </FormField>
                <FormField label="Name">
                  {(c) => (
                    <Input
                      {...c}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  )}
                </FormField>
              </div>
              {modules.map((m) => (
                <fieldset key={m} className="rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium capitalize">{m}</legend>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {(catalog.data?.items ?? [])
                      .filter((p) => p.module === m)
                      .map((p) => (
                        <label key={p.code} className="flex items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={draft.permissions.includes(p.code)}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                permissions: e.target.checked
                                  ? [...draft.permissions, p.code]
                                  : draft.permissions.filter((x) => x !== p.code),
                              })
                            }
                          />
                          <span>
                            <span className="font-mono text-xs">{p.code}</span>
                            <span className="block text-xs text-muted-foreground">
                              {p.description}
                            </span>
                          </span>
                        </label>
                      ))}
                  </div>
                </fieldset>
              ))}
              <div className="flex justify-end">
                <Button onClick={save} disabled={create.isPending || update.isPending}>
                  Save role
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
