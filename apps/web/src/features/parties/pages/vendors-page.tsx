import {
  useCreateVendor,
  useListCreditTerms,
  useListVendors,
  useUpdateVendor,
} from '@erp/api-client';
import type { Vendor } from '@erp/contracts';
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
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';
import {
  ContactFields,
  contactFrom,
  contactPayload,
  type ContactDraft,
  EMPTY_CONTACT,
} from '../components/contact-fields.tsx';

interface Draft {
  v?: Vendor;
  contact: ContactDraft;
  code: string;
  creditTermId: string;
  bankName: string;
  bankAccountTitle: string;
  bankAccountNumber: string;
  status: 'ACTIVE' | 'INACTIVE';
}

const nul = (s: string) => (s.trim() === '' ? null : s.trim());

export function VendorsPage() {
  const canManage = useCan('parties.manage');
  const canBank = useCan('parties.vendor_bank.read');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useListVendors({ page, pageSize: 25, ...(q.trim() ? { q: q.trim() } : {}) });
  const terms = useListCreditTerms();
  const create = useCreateVendor();
  const update = useUpdateVendor();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);

  const handlers = {
    onSuccess: () => {
      toast.success('Vendor saved');
      setDraft(null);
      void invalidatePaths(queryClient, ['/vendors', '/customers']);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  };
  const save = () => {
    if (!draft) return;
    const common = {
      ...contactPayload(draft.contact),
      creditTermId: draft.creditTermId || null,
      ...(canBank
        ? {
            bankName: nul(draft.bankName),
            bankAccountTitle: nul(draft.bankAccountTitle),
            bankAccountNumber: nul(draft.bankAccountNumber),
          }
        : {}),
    };
    if (draft.v)
      update.mutate(
        { id: draft.v.id, data: { ...common, status: draft.status, version: draft.v.version } },
        handlers,
      );
    else
      create.mutate(
        {
          data: {
            ...common,
            ...(draft.code.trim() ? { code: draft.code.trim().toUpperCase() } : {}),
          },
        },
        handlers,
      );
  };
  const termName = (id: string | null) => terms.data?.items.find((t) => t.id === id)?.name ?? '—';

  const columns: DataTableColumn<Vendor>[] = [
    {
      id: 'code',
      header: 'Code',
      cell: (v) => <span className="font-mono text-xs">{v.code}</span>,
    },
    {
      id: 'name',
      header: 'Vendor',
      cell: (v) => (
        <span className="font-medium">
          {v.name} {v.isCustomer ? <Badge>Also customer</Badge> : null}
        </span>
      ),
    },
    { id: 'phone', header: 'Phone', cell: (v) => v.phone ?? '' },
    { id: 'tax', header: 'Tax reg.', cell: (v) => v.taxRegistrationNo ?? '' },
    { id: 'terms', header: 'Terms', cell: (v) => termName(v.creditTermId) },
    {
      id: 'status',
      header: 'Status',
      cell: (v) => (
        <Badge tone={v.status === 'ACTIVE' ? 'success' : 'neutral'}>{v.status.toLowerCase()}</Badge>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Vendors"
        description="Suppliers you purchase from. Bank details are visible only with the vendor bank permission."
        actions={
          canManage ? (
            <Button
              onClick={() =>
                setDraft({
                  contact: EMPTY_CONTACT,
                  code: '',
                  creditTermId: '',
                  bankName: '',
                  bankAccountTitle: '',
                  bankAccountNumber: '',
                  status: 'ACTIVE',
                })
              }
            >
              <Plus aria-hidden="true" /> New vendor
            </Button>
          ) : null
        }
      />
      <Input
        className="mb-4 max-w-md"
        aria-label="Search vendors"
        placeholder="Search name, code or phone"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(1);
        }}
      />
      {list.isError ? (
        <ErrorState title="Could not load vendors" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Vendors"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(v) => v.id}
          loading={list.isPending}
          {...(list.data
            ? { pagination: { page, pageSize: 25, total: list.data.total, onPageChange: setPage } }
            : {})}
          {...(canManage
            ? {
                onRowClick: (v: Vendor) =>
                  setDraft({
                    v,
                    contact: contactFrom(v),
                    code: v.code,
                    creditTermId: v.creditTermId ?? '',
                    bankName: v.bankName ?? '',
                    bankAccountTitle: v.bankAccountTitle ?? '',
                    bankAccountNumber: v.bankAccountNumber ?? '',
                    status: v.status,
                  }),
              }
            : {})}
        />
      )}
      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent
          title={draft?.v ? `Edit ${draft.v.code}` : 'New vendor'}
          className="max-w-2xl"
        >
          {draft ? (
            <div className="flex flex-col gap-4">
              {!draft.v ? (
                <FormField label="Code" hint="Leave empty to auto-number (V-000001)">
                  {(c) => (
                    <Input
                      {...c}
                      value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                    />
                  )}
                </FormField>
              ) : null}
              <ContactFields
                value={draft.contact}
                onChange={(contact) => setDraft({ ...draft, contact })}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Credit terms">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.creditTermId}
                      onChange={(e) => setDraft({ ...draft, creditTermId: e.target.value })}
                    >
                      <option value="">None</option>
                      {terms.data?.items.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                {draft.v ? (
                  <FormField label="Status">
                    {(c) => (
                      <NativeSelect
                        {...c}
                        value={draft.status}
                        onChange={(e) =>
                          setDraft({ ...draft, status: e.target.value as 'ACTIVE' | 'INACTIVE' })
                        }
                      >
                        <option value="ACTIVE">Active</option>
                        <option value="INACTIVE">Inactive</option>
                      </NativeSelect>
                    )}
                  </FormField>
                ) : null}
              </div>
              {canBank ? (
                <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-3">
                  <legend className="px-1 text-sm font-medium">Bank details</legend>
                  <FormField label="Bank">
                    {(c) => (
                      <Input
                        {...c}
                        value={draft.bankName}
                        onChange={(e) => setDraft({ ...draft, bankName: e.target.value })}
                      />
                    )}
                  </FormField>
                  <FormField label="Account title">
                    {(c) => (
                      <Input
                        {...c}
                        value={draft.bankAccountTitle}
                        onChange={(e) => setDraft({ ...draft, bankAccountTitle: e.target.value })}
                      />
                    )}
                  </FormField>
                  <FormField label="Account number / IBAN">
                    {(c) => (
                      <Input
                        {...c}
                        value={draft.bankAccountNumber}
                        onChange={(e) => setDraft({ ...draft, bankAccountNumber: e.target.value })}
                      />
                    )}
                  </FormField>
                </fieldset>
              ) : null}
              <div className="flex justify-end">
                <Button
                  onClick={save}
                  disabled={create.isPending || update.isPending || !draft.contact.name.trim()}
                >
                  Save vendor
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
