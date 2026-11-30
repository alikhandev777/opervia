import {
  useCreateCustomer,
  useListCreditTerms,
  useListCustomers,
  useListPriceLists,
  useUpdateCustomer,
} from '@erp/api-client';
import type { Customer } from '@erp/contracts';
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
  MoneyInput,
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

type CustomerType = Customer['customerType'];
interface Draft {
  c?: Customer;
  contact: ContactDraft;
  code: string;
  customerType: CustomerType;
  creditLimit: string;
  creditTermId: string;
  priceListId: string;
  status: 'ACTIVE' | 'INACTIVE';
}

export function CustomersPage() {
  const canManage = useCan('parties.manage');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useListCustomers({ page, pageSize: 25, ...(q.trim() ? { q: q.trim() } : {}) });
  const terms = useListCreditTerms();
  const priceLists = useListPriceLists(
    { pageSize: 200, status: 'ACTIVE' },
    { query: { enabled: useCan('catalog.read') } },
  );
  const create = useCreateCustomer();
  const update = useUpdateCustomer();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);

  const handlers = {
    onSuccess: () => {
      toast.success('Customer saved');
      setDraft(null);
      void invalidatePaths(queryClient, ['/customers', '/vendors']);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  };
  const save = () => {
    if (!draft) return;
    const common = {
      ...contactPayload(draft.contact),
      customerType: draft.customerType,
      creditLimit: draft.creditLimit || '0',
      creditTermId: draft.creditTermId || null,
      priceListId: draft.priceListId || null,
    };
    if (draft.c)
      update.mutate(
        { id: draft.c.id, data: { ...common, status: draft.status, version: draft.c.version } },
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

  const columns: DataTableColumn<Customer>[] = [
    {
      id: 'code',
      header: 'Code',
      cell: (c) => <span className="font-mono text-xs">{c.code}</span>,
    },
    {
      id: 'name',
      header: 'Customer',
      cell: (c) => (
        <span className="font-medium">
          {c.name} {c.isWalkIn ? <Badge tone="info">Walk-in</Badge> : null}{' '}
          {c.isVendor ? <Badge>Also vendor</Badge> : null}
        </span>
      ),
    },
    { id: 'phone', header: 'Phone', cell: (c) => c.phone ?? '' },
    { id: 'type', header: 'Type', cell: (c) => c.customerType.toLowerCase() },
    { id: 'terms', header: 'Terms', cell: (c) => termName(c.creditTermId) },
    {
      id: 'limit',
      header: 'Credit limit',
      align: 'right',
      cell: (c) => <span className="tabular-nums">{c.creditLimit}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      cell: (c) => (
        <Badge tone={c.status === 'ACTIVE' ? 'success' : 'neutral'}>{c.status.toLowerCase()}</Badge>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Customers"
        description="Credit customers, wholesale accounts and the walk-in profile (cash sales only)."
        actions={
          canManage ? (
            <Button
              onClick={() =>
                setDraft({
                  contact: EMPTY_CONTACT,
                  code: '',
                  customerType: 'RETAIL',
                  creditLimit: '0',
                  creditTermId: '',
                  priceListId: '',
                  status: 'ACTIVE',
                })
              }
            >
              <Plus aria-hidden="true" /> New customer
            </Button>
          ) : null
        }
      />
      <Input
        className="mb-4 max-w-md"
        aria-label="Search customers"
        placeholder="Search name, code or phone"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(1);
        }}
      />
      {list.isError ? (
        <ErrorState title="Could not load customers" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Customers"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(c) => c.id}
          loading={list.isPending}
          {...(list.data
            ? { pagination: { page, pageSize: 25, total: list.data.total, onPageChange: setPage } }
            : {})}
          {...(canManage
            ? {
                onRowClick: (c: Customer) =>
                  setDraft({
                    c,
                    contact: contactFrom(c),
                    code: c.code,
                    customerType: c.customerType,
                    creditLimit: c.creditLimit,
                    creditTermId: c.creditTermId ?? '',
                    priceListId: c.priceListId ?? '',
                    status: c.status,
                  }),
              }
            : {})}
        />
      )}
      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent
          title={draft?.c ? `Edit ${draft.c.code}` : 'New customer'}
          className="max-w-2xl"
        >
          {draft ? (
            <div className="flex flex-col gap-4">
              {!draft.c ? (
                <FormField label="Code" hint="Leave empty to auto-number (C-000001)">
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
                <FormField label="Customer type">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.customerType}
                      onChange={(e) =>
                        setDraft({ ...draft, customerType: e.target.value as CustomerType })
                      }
                    >
                      <option value="RETAIL">Retail</option>
                      <option value="WHOLESALE">Wholesale</option>
                      <option value="CORPORATE">Corporate</option>
                    </NativeSelect>
                  )}
                </FormField>
                <FormField
                  label="Credit limit"
                  hint={
                    draft.c?.isWalkIn
                      ? 'Walk-in customers never get credit'
                      : 'Zero means cash only'
                  }
                >
                  {(c) => (
                    <MoneyInput
                      {...c}
                      disabled={Boolean(draft.c?.isWalkIn)}
                      value={draft.creditLimit}
                      onValueChange={(v) => setDraft({ ...draft, creditLimit: v })}
                    />
                  )}
                </FormField>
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
                <FormField label="Price list">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.priceListId}
                      onChange={(e) => setDraft({ ...draft, priceListId: e.target.value })}
                    >
                      <option value="">Standard retail</option>
                      {priceLists.data?.items.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                {draft.c ? (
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
              <div className="flex justify-end">
                <Button
                  onClick={save}
                  disabled={create.isPending || update.isPending || !draft.contact.name.trim()}
                >
                  Save customer
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
