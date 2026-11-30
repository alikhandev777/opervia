import { useCreateCreditTerm, useListCreditTerms } from '@erp/api-client';
import {
  Button,
  DataTable,
  ErrorState,
  FormField,
  Input,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

export function CreditTermsPage() {
  const canManage = useCan('parties.manage');
  const list = useListCreditTerms();
  const create = useCreateCreditTerm();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ code: '', name: '', netDays: '30' });
  return (
    <PageContainer>
      <PageHeader
        title="Credit terms"
        description="Payment due periods for customers and vendors."
      />
      {canManage ? (
        <div className="mb-4 grid max-w-2xl items-end gap-3 sm:grid-cols-[8rem_1fr_6rem_auto]">
          <FormField label="Code">
            {(c) => (
              <Input
                {...c}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Name">
            {(c) => (
              <Input
                {...c}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Net days">
            {(c) => (
              <Input
                {...c}
                type="number"
                min={0}
                max={365}
                value={form.netDays}
                onChange={(e) => setForm({ ...form, netDays: e.target.value })}
              />
            )}
          </FormField>
          <Button
            disabled={create.isPending || !form.code.trim() || !form.name.trim()}
            onClick={() =>
              create.mutate(
                {
                  data: {
                    code: form.code.trim().toUpperCase(),
                    name: form.name,
                    netDays: Number(form.netDays || 0),
                  },
                },
                {
                  onSuccess: () => {
                    toast.success('Credit term added');
                    setForm({ code: '', name: '', netDays: '30' });
                    void invalidatePaths(queryClient, ['/credit-terms']);
                  },
                  onError: (e) => toast.error(problemMessage(e)),
                },
              )
            }
          >
            Add
          </Button>
        </div>
      ) : null}
      {list.isError ? (
        <ErrorState title="Could not load credit terms" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Credit terms"
          rows={list.data?.items ?? []}
          getRowId={(r) => r.id}
          loading={list.isPending}
          columns={[
            {
              id: 'code',
              header: 'Code',
              cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
            },
            { id: 'name', header: 'Name', cell: (r) => r.name },
            { id: 'days', header: 'Net days', align: 'right', cell: (r) => r.netDays },
            { id: 'status', header: 'Status', cell: (r) => r.status.toLowerCase() },
          ]}
        />
      )}
    </PageContainer>
  );
}
