import {
  lookupBarcode,
  useCreatePriceList,
  useListPriceListItems,
  useListPriceLists,
  useSetPriceListItem,
} from '@erp/api-client';
import type { PriceList } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';
import { EditorDialog, StatusPill, todayIso } from '../components/catalog-bits.tsx';

export function PriceListsPage() {
  const canPrice = useCan('catalog.price.manage');
  const lists = useListPriceLists({ pageSize: 200 });
  const create = useCreatePriceList();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<PriceList | null>(null);
  const [draft, setDraft] = useState<{ code: string; name: string } | null>(null);

  return (
    <PageContainer>
      <PageHeader
        title="Price lists"
        description="Customer-specific prices (e.g. wholesale). Assign a price list on the customer."
        actions={
          canPrice ? (
            <Button onClick={() => setDraft({ code: '', name: '' })}>
              <Plus aria-hidden="true" /> New price list
            </Button>
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
        {lists.isError ? (
          <ErrorState
            title="Could not load price lists"
            description={problemMessage(lists.error)}
          />
        ) : (
          <DataTable
            label="Price lists"
            rows={lists.data?.items ?? []}
            getRowId={(r) => r.id}
            loading={lists.isPending}
            onRowClick={setSelected}
            columns={[
              {
                id: 'code',
                header: 'Code',
                cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
              },
              {
                id: 'name',
                header: 'Name',
                cell: (r) => (
                  <span className={r.id === selected?.id ? 'font-semibold' : ''}>{r.name}</span>
                ),
              },
              { id: 'status', header: '', cell: (r) => <StatusPill status={r.status} /> },
            ]}
          />
        )}
        {selected ? (
          <PriceListItems key={selected.id} list={selected} canPrice={canPrice} />
        ) : (
          <p className="text-sm text-muted-foreground">Select a price list to see its prices.</p>
        )}
      </div>
      <EditorDialog open={draft !== null} onClose={() => setDraft(null)} title="New price list">
        {draft ? (
          <div className="flex flex-col gap-3">
            <FormField label="Code">
              {(c) => (
                <Input
                  {...c}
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
            <div className="flex justify-end">
              <Button
                disabled={create.isPending || !draft.code.trim() || !draft.name.trim()}
                onClick={() =>
                  create.mutate(
                    { data: { code: draft.code.trim().toUpperCase(), name: draft.name } },
                    {
                      onSuccess: (list) => {
                        toast.success('Price list created');
                        setDraft(null);
                        setSelected(list);
                        void invalidatePaths(queryClient, ['/price-lists']);
                      },
                      onError: (e) => toast.error(problemMessage(e)),
                    },
                  )
                }
              >
                Create
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>
    </PageContainer>
  );
}

function PriceListItems({ list, canPrice }: { list: PriceList; canPrice: boolean }) {
  const [page, setPage] = useState(1);
  const items = useListPriceListItems(list.id, { page, pageSize: 50 });
  const setItem = useSetPriceListItem();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ code: '', price: '', effectiveFrom: todayIso() });
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    try {
      const match = await lookupBarcode({ code: form.code.trim() });
      setItem.mutate(
        {
          id: list.id,
          data: {
            variantId: match.variantId,
            price: form.price,
            effectiveFrom: form.effectiveFrom,
          },
        },
        {
          onSuccess: () => {
            toast.success(`Price set for ${match.sku}`);
            setForm({ ...form, code: '', price: '' });
            void invalidatePaths(queryClient, [`/price-lists/${list.id}/items`]);
          },
          onError: (e) => toast.error(problemMessage(e)),
        },
      );
    } catch (e) {
      toast.error(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{list.name}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canPrice ? (
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_9rem_10rem_auto]">
            <FormField label="SKU or barcode">
              {(c) => (
                <Input
                  {...c}
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })}
                />
              )}
            </FormField>
            <FormField label="Price">
              {(c) => (
                <MoneyInput
                  {...c}
                  value={form.price}
                  onValueChange={(v) => setForm({ ...form, price: v })}
                />
              )}
            </FormField>
            <FormField label="Effective from">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={form.effectiveFrom}
                  onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
                />
              )}
            </FormField>
            <Button
              disabled={busy || setItem.isPending || !form.code.trim() || !form.price}
              onClick={() => void add()}
            >
              Set price
            </Button>
          </div>
        ) : null}
        {items.isError ? (
          <ErrorState title="Could not load items" description={problemMessage(items.error)} />
        ) : (
          <DataTable
            label="Price list items"
            rows={items.data?.items ?? []}
            getRowId={(r) => r.id}
            loading={items.isPending}
            emptyMessage="No prices in this list yet."
            {...(items.data
              ? {
                  pagination: {
                    page,
                    pageSize: 50,
                    total: items.data.total,
                    onPageChange: setPage,
                  },
                }
              : {})}
            columns={[
              {
                id: 'sku',
                header: 'SKU',
                cell: (r) => <span className="font-mono text-xs">{r.sku}</span>,
              },
              { id: 'name', header: 'Variant', cell: (r) => r.variantName },
              {
                id: 'price',
                header: 'Price',
                align: 'right',
                cell: (r) => <span className="tabular-nums">{r.price}</span>,
              },
              { id: 'from', header: 'From', cell: (r) => r.effectiveFrom },
              { id: 'to', header: 'To', cell: (r) => r.effectiveTo ?? 'open' },
            ]}
          />
        )}
      </CardContent>
    </Card>
  );
}
