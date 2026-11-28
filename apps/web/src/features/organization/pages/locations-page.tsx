import {
  useCreateBranch,
  useCreateRegister,
  useCreateWarehouse,
  useListBranches,
  useListRegisters,
  useListWarehouses,
  useUpdateBranch,
  useUpdateRegister,
  useUpdateWarehouse,
} from '@erp/api-client';
import type { Branch, Register, Warehouse } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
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
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

type Location = Branch | Warehouse | Register;

function useRefresh() {
  const queryClient = useQueryClient();
  // Session memberships list branches, so refresh it too.
  return () => invalidatePaths(queryClient, ['/branches', '/warehouses', '/registers', '/auth/me']);
}

function statusColumn<T extends Location>(
  canManage: boolean,
  toggle: (row: T) => void,
): DataTableColumn<T>[] {
  return [
    {
      id: 'status',
      header: 'Status',
      cell: (r) => (
        <StatusBadge status={r.status === 'ACTIVE' ? 'ok' : 'unknown'}>{r.status}</StatusBadge>
      ),
    },
    ...(canManage
      ? [
          {
            id: 'actions',
            header: <span className="sr-only">Actions</span>,
            align: 'right' as const,
            cell: (r: T) => (
              <Button variant="ghost" size="sm" onClick={() => toggle(r)}>
                {r.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
              </Button>
            ),
          },
        ]
      : []),
  ];
}

export function LocationsPage() {
  const canManage = useCan('organization.manage');
  const refresh = useRefresh();
  const branches = useListBranches({ pageSize: 200 });
  const warehouses = useListWarehouses({ pageSize: 200 });
  const registers = useListRegisters({ pageSize: 200 });
  const createBranch = useCreateBranch();
  const createWarehouse = useCreateWarehouse();
  const createRegister = useCreateRegister();
  const updateBranch = useUpdateBranch();
  const updateWarehouse = useUpdateWarehouse();
  const updateRegister = useUpdateRegister();
  const [branchForm, setBranchForm] = useState({ code: '', name: '' });
  const [whForm, setWhForm] = useState({ branchId: '', code: '', name: '' });
  const [regForm, setRegForm] = useState({ branchId: '', warehouseId: '', code: '', name: '' });

  const branchName = new Map((branches.data?.items ?? []).map((b) => [b.id, b.code]));
  const whName = new Map((warehouses.data?.items ?? []).map((w) => [w.id, w.code]));
  const handlers = (message: string, reset: () => void) => ({
    onSuccess: () => {
      toast.success(message);
      reset();
      void refresh();
    },
    onError: (error: unknown) => toast.error(problemMessage(error)),
  });
  const toggle =
    <T extends Location>(
      mutate: (
        v: { id: string; data: { status: 'ACTIVE' | 'INACTIVE'; version: number } },
        o: object,
      ) => void,
    ) =>
    (row: T) =>
      mutate(
        {
          id: row.id,
          data: { status: row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE', version: row.version },
        },
        handlers('Status updated', () => undefined),
      );

  const base = <T extends Location>(): DataTableColumn<T>[] => [
    { id: 'code', header: 'Code', cell: (r) => <span className="font-mono">{r.code}</span> },
    { id: 'name', header: 'Name', cell: (r) => r.name },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Branches, warehouses & registers"
        description="Operational locations of the active organization."
      />
      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Branches</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {canManage ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createBranch.mutate(
                    { data: branchForm },
                    handlers('Branch created', () => setBranchForm({ code: '', name: '' })),
                  );
                }}
              >
                <FormField label="Code" className="w-32">
                  {(c) => (
                    <Input
                      {...c}
                      value={branchForm.code}
                      onChange={(e) =>
                        setBranchForm({ ...branchForm, code: e.target.value.toUpperCase() })
                      }
                    />
                  )}
                </FormField>
                <FormField label="Name" className="min-w-56 flex-1">
                  {(c) => (
                    <Input
                      {...c}
                      value={branchForm.name}
                      onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                    />
                  )}
                </FormField>
                <Button type="submit" disabled={createBranch.isPending}>
                  Add branch
                </Button>
              </form>
            ) : null}
            {branches.isError ? (
              <ErrorState
                title="Could not load branches"
                description={problemMessage(branches.error)}
              />
            ) : (
              <DataTable
                label="Branches"
                columns={[
                  ...base<Branch>(),
                  ...statusColumn<Branch>(canManage, toggle<Branch>(updateBranch.mutate as never)),
                ]}
                rows={branches.data?.items ?? []}
                getRowId={(r) => r.id}
                loading={branches.isPending}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Warehouses</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {canManage ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createWarehouse.mutate(
                    { data: whForm },
                    handlers('Warehouse created', () =>
                      setWhForm({ branchId: '', code: '', name: '' }),
                    ),
                  );
                }}
              >
                <FormField label="Branch" className="w-48">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={whForm.branchId}
                      onChange={(e) => setWhForm({ ...whForm, branchId: e.target.value })}
                    >
                      <option value="">Select…</option>
                      {(branches.data?.items ?? []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code} · {b.name}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Code" className="w-32">
                  {(c) => (
                    <Input
                      {...c}
                      value={whForm.code}
                      onChange={(e) => setWhForm({ ...whForm, code: e.target.value.toUpperCase() })}
                    />
                  )}
                </FormField>
                <FormField label="Name" className="min-w-48 flex-1">
                  {(c) => (
                    <Input
                      {...c}
                      value={whForm.name}
                      onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                    />
                  )}
                </FormField>
                <Button type="submit" disabled={createWarehouse.isPending}>
                  Add warehouse
                </Button>
              </form>
            ) : null}
            <DataTable
              label="Warehouses"
              columns={[
                ...base<Warehouse>(),
                { id: 'branch', header: 'Branch', cell: (w) => branchName.get(w.branchId) ?? '—' },
                ...statusColumn<Warehouse>(
                  canManage,
                  toggle<Warehouse>(updateWarehouse.mutate as never),
                ),
              ]}
              rows={warehouses.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={warehouses.isPending}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Registers</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {canManage ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createRegister.mutate(
                    { data: regForm },
                    handlers('Register created', () =>
                      setRegForm({ branchId: '', warehouseId: '', code: '', name: '' }),
                    ),
                  );
                }}
              >
                <FormField label="Branch" className="w-44">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={regForm.branchId}
                      onChange={(e) =>
                        setRegForm({ ...regForm, branchId: e.target.value, warehouseId: '' })
                      }
                    >
                      <option value="">Select…</option>
                      {(branches.data?.items ?? []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Warehouse" className="w-44">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={regForm.warehouseId}
                      onChange={(e) => setRegForm({ ...regForm, warehouseId: e.target.value })}
                    >
                      <option value="">Select…</option>
                      {(warehouses.data?.items ?? [])
                        .filter((w) => w.branchId === regForm.branchId)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.code}
                          </option>
                        ))}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Code" className="w-32">
                  {(c) => (
                    <Input
                      {...c}
                      value={regForm.code}
                      onChange={(e) =>
                        setRegForm({ ...regForm, code: e.target.value.toUpperCase() })
                      }
                    />
                  )}
                </FormField>
                <FormField label="Name" className="min-w-40 flex-1">
                  {(c) => (
                    <Input
                      {...c}
                      value={regForm.name}
                      onChange={(e) => setRegForm({ ...regForm, name: e.target.value })}
                    />
                  )}
                </FormField>
                <Button type="submit" disabled={createRegister.isPending}>
                  Add register
                </Button>
              </form>
            ) : null}
            <DataTable
              label="Registers"
              columns={[
                ...base<Register>(),
                { id: 'branch', header: 'Branch', cell: (r) => branchName.get(r.branchId) ?? '—' },
                {
                  id: 'warehouse',
                  header: 'Warehouse',
                  cell: (r) => whName.get(r.warehouseId) ?? '—',
                },
                ...statusColumn<Register>(
                  canManage,
                  toggle<Register>(updateRegister.mutate as never),
                ),
              ]}
              rows={registers.data?.items ?? []}
              getRowId={(r) => r.id}
              loading={registers.isPending}
            />
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
