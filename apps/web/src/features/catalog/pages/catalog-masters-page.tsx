import {
  useCreateBrand,
  useCreateCategory,
  useCreateUnit,
  useListBrands,
  useListCategories,
  useListUnits,
  useUpdateBrand,
  useUpdateCategory,
  useUpdateUnit,
} from '@erp/api-client';
import {
  Button,
  DataTable,
  type DataTableColumn,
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
import { EditorDialog, StatusPill } from '../components/catalog-bits.tsx';

type Kind = 'categories' | 'brands' | 'units';
type Status = 'ACTIVE' | 'INACTIVE';
interface Row {
  id: string;
  code: string;
  name: string;
  status: Status;
  version: number;
  parentId?: string | null;
  decimals?: number;
}
interface Draft {
  id?: string;
  version?: number;
  code: string;
  name: string;
  status: Status;
  parentId: string;
  decimals: string;
}

const TABS: { kind: Kind; label: string; hint: string }[] = [
  {
    kind: 'categories',
    label: 'Categories',
    hint: 'Hierarchical product grouping for reports and filters.',
  },
  { kind: 'brands', label: 'Brands', hint: 'Manufacturer or label.' },
  { kind: 'units', label: 'Units', hint: 'Units of measure; decimals control quantity precision.' },
];

export function CatalogMastersPage() {
  const [kind, setKind] = useState<Kind>('categories');
  const canManage = useCan('catalog.manage');
  const queryClient = useQueryClient();
  const categories = useListCategories({ pageSize: 200 });
  const brands = useListBrands({ pageSize: 200 });
  const units = useListUnits({ pageSize: 200 });
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const createBrand = useCreateBrand();
  const updateBrand = useUpdateBrand();
  const createUnit = useCreateUnit();
  const updateUnit = useUpdateUnit();
  const [draft, setDraft] = useState<Draft | null>(null);

  const query = kind === 'categories' ? categories : kind === 'brands' ? brands : units;
  const rows: Row[] = (query.data?.items ?? []) as Row[];
  const handlers = {
    onSuccess: () => {
      toast.success('Saved');
      setDraft(null);
      void invalidatePaths(queryClient, [`/${kind}`]);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  };
  const pending = [
    createCategory,
    updateCategory,
    createBrand,
    updateBrand,
    createUnit,
    updateUnit,
  ].some((m) => m.isPending);

  const save = () => {
    if (!draft) return;
    const code = draft.code.trim().toUpperCase();
    if (kind === 'categories') {
      if (draft.id) {
        updateCategory.mutate(
          {
            id: draft.id,
            data: {
              name: draft.name,
              status: draft.status,
              parentId: draft.parentId || null,
              version: draft.version as number,
            },
          },
          handlers,
        );
      } else
        createCategory.mutate(
          { data: { code, name: draft.name, parentId: draft.parentId || null } },
          handlers,
        );
    } else if (kind === 'brands') {
      if (draft.id)
        updateBrand.mutate(
          {
            id: draft.id,
            data: { name: draft.name, status: draft.status, version: draft.version as number },
          },
          handlers,
        );
      else createBrand.mutate({ data: { code, name: draft.name } }, handlers);
    } else if (draft.id) {
      updateUnit.mutate(
        {
          id: draft.id,
          data: { name: draft.name, status: draft.status, version: draft.version as number },
        },
        handlers,
      );
    } else
      createUnit.mutate(
        { data: { code, name: draft.name, decimals: Number(draft.decimals || 0) } },
        handlers,
      );
  };

  const parentName = (id: string | null | undefined) =>
    categories.data?.items.find((c) => c.id === id)?.name ?? '';
  const columns: DataTableColumn<Row>[] = [
    {
      id: 'code',
      header: 'Code',
      cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
    },
    { id: 'name', header: 'Name', cell: (r) => <span className="font-medium">{r.name}</span> },
    ...(kind === 'categories'
      ? [{ id: 'parent', header: 'Parent', cell: (r: Row) => parentName(r.parentId) }]
      : []),
    ...(kind === 'units'
      ? [
          {
            id: 'decimals',
            header: 'Decimals',
            align: 'right' as const,
            cell: (r: Row) => r.decimals,
          },
        ]
      : []),
    { id: 'status', header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
  ];
  const tab = TABS.find((t) => t.kind === kind)!;

  return (
    <PageContainer>
      <PageHeader
        title="Catalog setup"
        description={tab.hint}
        actions={
          canManage ? (
            <Button
              onClick={() =>
                setDraft({ code: '', name: '', status: 'ACTIVE', parentId: '', decimals: '0' })
              }
            >
              <Plus aria-hidden="true" /> New{' '}
              {tab.label.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '')}
            </Button>
          ) : null
        }
      />
      <div role="tablist" aria-label="Catalog masters" className="mb-4 flex gap-1 border-b">
        {TABS.map((t) => (
          <button
            key={t.kind}
            role="tab"
            type="button"
            aria-selected={kind === t.kind}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${kind === t.kind ? 'border-primary font-medium' : 'border-transparent text-muted-foreground'}`}
            onClick={() => setKind(t.kind)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {query.isError ? (
        <ErrorState
          title={`Could not load ${tab.label.toLowerCase()}`}
          description={problemMessage(query.error)}
        />
      ) : (
        <DataTable
          label={tab.label}
          columns={columns}
          rows={rows}
          getRowId={(r) => r.id}
          loading={query.isPending}
          {...(canManage
            ? {
                onRowClick: (r: Row) =>
                  setDraft({
                    id: r.id,
                    version: r.version,
                    code: r.code,
                    name: r.name,
                    status: r.status,
                    parentId: r.parentId ?? '',
                    decimals: String(r.decimals ?? 0),
                  }),
              }
            : {})}
        />
      )}
      <EditorDialog
        open={draft !== null}
        onClose={() => setDraft(null)}
        title={draft?.id ? `Edit ${draft.code}` : `New ${tab.label.toLowerCase()}`}
      >
        {draft ? (
          <div className="flex flex-col gap-3">
            <FormField label="Code" hint="UPPER_CASE, unique">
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
            {kind === 'categories' ? (
              <FormField label="Parent category">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.parentId}
                    onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}
                  >
                    <option value="">None (top level)</option>
                    {categories.data?.items
                      .filter((x) => x.id !== draft.id)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </NativeSelect>
                )}
              </FormField>
            ) : null}
            {kind === 'units' && !draft.id ? (
              <FormField label="Decimals" hint="0 for countable units, 3 for weight/volume">
                {(c) => (
                  <Input
                    {...c}
                    type="number"
                    min={0}
                    max={6}
                    value={draft.decimals}
                    onChange={(e) => setDraft({ ...draft, decimals: e.target.value })}
                  />
                )}
              </FormField>
            ) : null}
            {draft.id ? (
              <FormField label="Status">
                {(c) => (
                  <NativeSelect
                    {...c}
                    value={draft.status}
                    onChange={(e) => setDraft({ ...draft, status: e.target.value as Status })}
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                  </NativeSelect>
                )}
              </FormField>
            ) : null}
            <div className="flex justify-end">
              <Button onClick={save} disabled={pending || !draft.code.trim() || !draft.name.trim()}>
                Save
              </Button>
            </div>
          </div>
        ) : null}
      </EditorDialog>
    </PageContainer>
  );
}
