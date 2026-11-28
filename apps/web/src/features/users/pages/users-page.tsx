import {
  useCreateUser,
  useListBranches,
  useListRoles,
  useListUsers,
  useReplaceUserRoleAssignments,
  useUpdateUserMembership,
} from '@erp/api-client';
import type { RoleAssignmentInput, User } from '@erp/contracts';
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
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

function AssignmentsEditor({
  value,
  onChange,
}: {
  value: RoleAssignmentInput[];
  onChange: (v: RoleAssignmentInput[]) => void;
}) {
  const roles = useListRoles({ pageSize: 200 });
  const branches = useListBranches({ status: 'ACTIVE', pageSize: 200 });
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">Roles</legend>
      {value.map((a, i) => (
        <div key={i} className="flex gap-2">
          <NativeSelect
            aria-label={`Role ${i + 1}`}
            value={a.roleId}
            onChange={(e) =>
              onChange(value.map((x, j) => (j === i ? { ...x, roleId: e.target.value } : x)))
            }
          >
            <option value="">Select role…</option>
            {(roles.data?.items ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label={`Scope ${i + 1}`}
            value={a.branchId ?? ''}
            onChange={(e) =>
              onChange(
                value.map((x, j) => (j === i ? { ...x, branchId: e.target.value || null } : x)),
              )
            }
          >
            <option value="">Organization-wide</option>
            {(branches.data?.items ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                Branch {b.code}
              </option>
            ))}
          </NativeSelect>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            Remove
          </Button>
        </div>
      ))}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange([...value, { roleId: '', branchId: null }])}
        >
          Add role
        </Button>
      </div>
    </fieldset>
  );
}

export function UsersPage() {
  const session = useSession();
  const canManage = useCan('users.manage');
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useListUsers({ page, pageSize: 25, ...(q.trim() ? { q: q.trim() } : {}) });
  const create = useCreateUser();
  const membership = useUpdateUserMembership();
  const assign = useReplaceUserRoleAssignments();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [draft, setDraft] = useState({
    email: '',
    displayName: '',
    initialPassword: '',
    roleAssignments: [] as RoleAssignmentInput[],
  });
  const [assignments, setAssignments] = useState<RoleAssignmentInput[]>([]);
  const refresh = () => invalidatePaths(queryClient, ['/users', '/roles', '/audit-events']);
  const fail = (error: unknown) => toast.error(problemMessage(error));

  const columns: DataTableColumn<User>[] = [
    {
      id: 'name',
      header: 'Name',
      cell: (u) => <span className="font-medium">{u.displayName}</span>,
    },
    { id: 'email', header: 'Email', cell: (u) => u.email },
    {
      id: 'roles',
      header: 'Roles',
      cell: (u) => (
        <div className="flex flex-wrap gap-1">
          {u.roleAssignments.map((a) => (
            <Badge key={`${a.roleId}-${a.branchId}`}>
              {a.roleName}
              {a.branchId ? ' (branch)' : ''}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Membership',
      cell: (u) => (
        <StatusBadge status={u.membershipStatus === 'ACTIVE' ? 'ok' : 'unknown'}>
          {u.membershipStatus}
        </StatusBadge>
      ),
    },
    { id: 'last', header: 'Last sign-in', cell: (u) => formatDateTime(u.lastLoginAt) },
    ...(canManage
      ? [
          {
            id: 'actions',
            header: <span className="sr-only">Actions</span>,
            align: 'right' as const,
            cell: (u: User) =>
              u.id === session?.user.id ? null : (
                <div className="flex justify-end gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditing(u);
                      setAssignments(
                        u.roleAssignments.map(({ roleId, branchId }) => ({ roleId, branchId })),
                      );
                    }}
                  >
                    Roles
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      membership.mutate(
                        {
                          id: u.id,
                          data: {
                            membershipStatus:
                              u.membershipStatus === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                          },
                        },
                        { onSuccess: () => void refresh(), onError: fail },
                      )
                    }
                  >
                    {u.membershipStatus === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              ),
          },
        ]
      : []),
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Users"
        description="Members of the active organization and their scoped roles."
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New user
            </Button>
          ) : null
        }
      />
      <Input
        aria-label="Search users"
        placeholder="Search name or email"
        className="mb-4 max-w-xs"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(1);
        }}
      />
      {list.isError ? (
        <ErrorState title="Could not load users" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Users"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(u) => u.id}
          loading={list.isPending}
          pagination={
            list.data
              ? { page, pageSize: 25, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent
          title="New user"
          description="Share the initial password with the user through a secure channel."
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate(
                {
                  data: {
                    ...draft,
                    roleAssignments: draft.roleAssignments.filter((a) => a.roleId),
                  },
                },
                {
                  onSuccess: () => {
                    toast.success('User created');
                    setCreating(false);
                    setDraft({
                      email: '',
                      displayName: '',
                      initialPassword: '',
                      roleAssignments: [],
                    });
                    void refresh();
                  },
                  onError: fail,
                },
              );
            }}
          >
            <FormField label="Email">
              {(c) => (
                <Input
                  {...c}
                  type="email"
                  value={draft.email}
                  onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Display name">
              {(c) => (
                <Input
                  {...c}
                  value={draft.displayName}
                  onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Initial password" hint="At least 12 characters.">
              {(c) => (
                <Input
                  {...c}
                  type="password"
                  autoComplete="new-password"
                  value={draft.initialPassword}
                  onChange={(e) => setDraft({ ...draft, initialPassword: e.target.value })}
                />
              )}
            </FormField>
            <AssignmentsEditor
              value={draft.roleAssignments}
              onChange={(roleAssignments) => setDraft({ ...draft, roleAssignments })}
            />
            <div className="flex justify-end gap-2">
              <Button type="submit" disabled={create.isPending}>
                Create user
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent
          title={`Roles of ${editing?.displayName ?? ''}`}
          description="Branch-scoped roles apply only while that branch is active."
        >
          <AssignmentsEditor value={assignments} onChange={setAssignments} />
          <div className="flex justify-end gap-2">
            <Button
              disabled={assign.isPending}
              onClick={() =>
                editing &&
                assign.mutate(
                  { id: editing.id, data: { assignments: assignments.filter((a) => a.roleId) } },
                  {
                    onSuccess: () => {
                      toast.success('Roles updated');
                      setEditing(null);
                      void refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              Save roles
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
