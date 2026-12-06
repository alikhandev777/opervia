import {
  useCreateCatalogDiscount,
  useUpdateCatalogDiscount,
  useDeleteCatalogDiscount,
  useGetCatalogDiscount,
  useListCategories,
  useListBrands,
  useListCatalogDiscounts,
} from '@erp/api-client';
import type {
  CatalogDiscount,
  CatalogDiscountEditor,
  CatalogDiscountType,
  DiscountTargetLabel,
} from '@erp/contracts';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  DataTable,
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
import { ListPlus, Pencil, Plus, Save, Search, Tag, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { formatAmount, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { ProductLookupDialog } from '../../../shared/product-lookup-dialog.tsx';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

const scheduleDates = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function DiscountsPage() {
  const canSchedule = useCan('catalog.price.manage');
  const org = useSession()?.activeOrganization;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const query = search.trim();
  const [editing, setEditing] = useState('');
  const [removing, setRemoving] = useState<CatalogDiscount | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const details = useGetCatalogDiscount(editing, { query: { enabled: !!editing && canSchedule } });
  const remove = useDeleteCatalogDiscount();
  const queryClient = useQueryClient();
  async function confirmDelete() {
    if (!removing) return;
    try {
      await remove.mutateAsync({ id: removing.id, params: { version: removing.version } });
      if (editing === removing.id) setEditing('');
      setRemoving(null);
      setPage(1);
      await invalidatePaths(queryClient, ['/catalog-discounts']);
      toast.success('Discount deleted.');
    } catch (e) {
      setDeleteError(problemMessage(e));
      void invalidatePaths(queryClient, ['/catalog-discounts']);
    }
  }
  const schedules = useListCatalogDiscounts(
    { page, pageSize: 25, ...(query ? { q: query } : {}) },
    { query: { refetchInterval: 60000 } },
  );
  const today = schedules.data?.businessDate ?? todayIn(org?.timezone);
  return (
    <PageContainer>
      <PageHeader
        title="Discounts"
        description="Manage POS discounts by product, brand and category."
      />
      {canSchedule &&
        (editing && !details.data ? (
          <div className="mb-4" role="status">
            {details.isError ? problemMessage(details.error) : 'Loading discount...'}{' '}
            <Button variant="outline" onClick={() => setEditing('')}>
              Cancel
            </Button>
          </div>
        ) : (
          <DiscountForm
            key={editing || 'new'}
            initial={editing ? details.data : undefined}
            onCancel={() => setEditing('')}
            today={today}
            currency={org?.baseCurrency ?? ''}
            minorUnits={org?.currencyMinorUnits ?? 2}
            onSaved={() => {
              setEditing('');
              setPage(1);
            }}
          />
        ))}
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-baseline gap-2">
          <h2 className="text-lg font-semibold tracking-tight">Discount schedule</h2>
          {schedules.data && (
            <span className="text-sm tabular-nums text-muted-foreground">
              ({schedules.data.total})
            </span>
          )}
        </div>
        <div className="relative w-full sm:w-72">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search discounts by name"
            placeholder="Search discounts by name"
            maxLength={100}
            className="ps-9"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </div>
      </div>
      {schedules.isError ? (
        <ErrorState
          title="Could not load discounts"
          description={problemMessage(schedules.error)}
        />
      ) : (
        <DataTable
          label="Discount schedule"
          rows={schedules.data?.items ?? []}
          getRowId={(d) => d.id}
          loading={schedules.isPending}
          emptyMessage={query ? `No discounts match "${query}".` : 'No discounts scheduled.'}
          pagination={{
            page,
            pageSize: 25,
            total: schedules.data?.total ?? 0,
            onPageChange: setPage,
          }}
          columns={[
            {
              id: 'name',
              header: 'Discount name',
              cell: (d) => <span className="font-medium">{d.name}</span>,
            },
            {
              id: 'value',
              header: 'Discount',
              cell: (d) =>
                d.discountType === 'PERCENTAGE'
                  ? `${new ExactDecimal(d.value).toFixed()}%`
                  : `${formatAmount(new ExactDecimal(d.value).toFixed(org?.currencyMinorUnits ?? 2))} ${org?.baseCurrency ?? ''} / base unit`,
            },
            { id: 'products', header: 'Products', align: 'right', cell: (d) => d.productCount },
            {
              id: 'dates',
              header: 'Effective dates',
              cell: (d) => scheduleDates.formatRange(new Date(d.startDate), new Date(d.endDate)),
            },
            {
              id: 'status',
              header: 'Status',
              cell: (d) => {
                if (today < d.startDate) return <Badge tone="info">Scheduled</Badge>;
                if (today > d.endDate) return <Badge>Expired</Badge>;
                return <Badge tone="success">Active</Badge>;
              },
            },
            ...(canSchedule
              ? [
                  {
                    id: 'actions',
                    header: 'Actions',
                    align: 'right' as const,
                    cell: (d: CatalogDiscount) => (
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditing(d.id)}
                        >
                          <Pencil aria-hidden="true" /> Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => {
                            setDeleteError('');
                            setRemoving(d);
                          }}
                        >
                          <Trash2 aria-hidden="true" /> Delete
                        </Button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setRemoving(null);
        }}
        title={`Delete ${removing?.name ?? 'discount'}?`}
        description="New POS sales will stop receiving this discount. Posted bills keep their original amounts."
        destructive
        confirmLabel="Delete discount"
        pending={remove.isPending}
        onConfirm={() => void confirmDelete()}
      >
        {deleteError && <p role="alert">{deleteError}</p>}
      </ConfirmDialog>
    </PageContainer>
  );
}

function DiscountForm({
  today,
  currency,
  minorUnits,
  onSaved,
  initial,
  onCancel,
}: {
  today: string;
  currency: string;
  minorUnits: number;
  onSaved: () => void;
  initial: CatalogDiscountEditor | undefined;
  onCancel: () => void;
}) {
  // Keep the version the user started editing even if the query refetches in the background.
  const [original] = useState(initial);
  const [name, setName] = useState(original?.discount.name ?? '');
  const [startDate, setStartDate] = useState(original?.discount.startDate ?? today);
  const [endDate, setEndDate] = useState(original?.discount.endDate ?? today);
  const [discountType, setDiscountType] = useState<CatalogDiscountType>(
    original?.discount.discountType ?? 'PERCENTAGE',
  );
  const [value, setValue] = useState(
    original ? new ExactDecimal(original.discount.value).toFixed() : '',
  );
  const [selectedBrands, setSelectedBrands] = useState<DiscountTargetLabel[]>(
    original?.brands ?? [],
  );
  const [category, setCategory] = useState<DiscountTargetLabel | undefined>(original?.category);
  const [categoryPage, setCategoryPage] = useState(1);
  const [brandPage, setBrandPage] = useState(1);
  const [products, setProducts] = useState(
    () => new Map(original?.products.map((p) => [p.id, p.name])),
  );
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const brands = useListBrands({ status: 'ACTIVE', page: brandPage, pageSize: 200 });
  const categories = useListCategories({ status: 'ACTIVE', page: categoryPage, pageSize: 200 });
  const save = useCreateCatalogDiscount();
  const update = useUpdateCatalogDiscount();
  const pending = save.isPending || update.isPending;
  const queryClient = useQueryClient();

  const [attempted, setAttempted] = useState(false);
  const amount = DECIMAL_STRING_PATTERN.test(value) ? new ExactDecimal(value) : null;
  const hasTargets = selectedBrands.length > 0 || !!category || products.size > 0;
  const errors = {
    name: name.trim() ? undefined : 'Enter a discount name.',
    value:
      !amount || amount.lte(0)
        ? 'Enter an amount greater than zero.'
        : discountType === 'PERCENTAGE' && amount.gt(100)
          ? 'Enter a percentage of 100 or less.'
          : discountType === 'FIXED' && amount.decimalPlaces() > minorUnits
            ? `Use up to ${minorUnits} decimal places.`
            : undefined,
    startDate: startDate ? undefined : 'Choose a start date.',
    endDate: !endDate
      ? 'Choose an end date.'
      : endDate < startDate
        ? 'Choose an end date on or after the start date.'
        : undefined,
    targets: hasTargets ? undefined : 'Select at least one brand, category or product.',
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setAttempted(true);
    const firstInvalid = Object.entries(errors).find(([, message]) => message);
    if (firstInvalid) {
      event.currentTarget.querySelector<HTMLElement>(`[name="${firstInvalid[0]}"]`)?.focus();
      return;
    }
    try {
      const terms = { name: name.trim(), startDate, endDate, discountType, value };
      const targets = {
        brandIds: selectedBrands.map((b) => b.id),
        productIds: [...products.keys()],
        categoryId: category?.id ?? null,
      };
      const sameTargets =
        original &&
        original.category?.id === category?.id &&
        original.brands.length === selectedBrands.length &&
        original.brands.every((b) => targets.brandIds.includes(b.id)) &&
        original.products.length === products.size &&
        original.products.every((p) => products.has(p.id));
      const result = original
        ? await update.mutateAsync({
            id: original.discount.id,
            data: {
              ...terms,
              version: original.discount.version,
              ...(sameTargets ? {} : { targets }),
            },
          })
        : await save.mutateAsync({ data: { ...terms, ...targets } });
      toast.success(
        `${result.name} ${original ? 'updated' : 'created'} for ${result.productCount} product(s).`,
      );
      setAttempted(false);
      setProducts(new Map());
      setSelectedBrands([]);
      setCategory(undefined);
      setName('');
      setValue('');
      onSaved();
      await invalidatePaths(queryClient, ['/catalog-discounts']);
    } catch (e) {
      setError(problemMessage(e));
    }
  }

  return (
    <Card className="@container mb-6">
      <CardHeader className="flex-row items-center gap-3">
        <span className="grid size-8 place-items-center rounded-md bg-primary/10 text-primary">
          <Tag className="size-4" aria-hidden="true" />
        </span>
        <CardTitle>{original ? 'Edit discount' : 'New discount'}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <form noValidate onSubmit={(e) => void submit(e)}>
          <fieldset disabled={pending} className="min-w-0">
            <div className="grid divide-y @3xl:grid-cols-2 @3xl:divide-x @3xl:divide-y-0">
              <section
                aria-label="Discount details"
                className="grid min-w-0 content-start gap-4 p-5"
              >
                <FormField label="Discount name" error={attempted ? errors.name : undefined}>
                  {(field) => (
                    <Input
                      {...field}
                      name="name"
                      placeholder="e.g. Weekend skin care"
                      autoFocus={!!original}
                      required
                      maxLength={200}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  )}
                </FormField>
                <div className="grid min-w-0 gap-3 @sm:grid-cols-2">
                  <FormField label="Discount type">
                    {(field) => (
                      <NativeSelect
                        {...field}
                        value={discountType}
                        onChange={(e) => setDiscountType(e.target.value as CatalogDiscountType)}
                      >
                        <option value="PERCENTAGE">Percentage</option>
                        <option value="FIXED">Fixed amount per base unit</option>
                      </NativeSelect>
                    )}
                  </FormField>
                  <FormField
                    error={attempted ? errors.value : undefined}
                    label={
                      discountType === 'PERCENTAGE'
                        ? 'Percentage (%)'
                        : `Amount per base unit (${currency})`
                    }
                  >
                    {(field) => (
                      <MoneyInput
                        {...field}
                        name="value"
                        placeholder="0"
                        required
                        scale={discountType === 'PERCENTAGE' ? 6 : minorUnits}
                        value={value}
                        onValueChange={setValue}
                      />
                    )}
                  </FormField>
                </div>
                <div className="grid min-w-0 gap-3 @sm:grid-cols-2">
                  <FormField label="Start date" error={attempted ? errors.startDate : undefined}>
                    {(field) => (
                      <Input
                        {...field}
                        required
                        type="date"
                        name="startDate"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField
                    label="End date (inclusive)"
                    error={attempted ? errors.endDate : undefined}
                  >
                    {(field) => (
                      <Input
                        {...field}
                        required
                        type="date"
                        name="endDate"
                        min={startDate}
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                      />
                    )}
                  </FormField>
                </div>
              </section>
              <section aria-labelledby="discount-eligibility" className="min-w-0 space-y-4 p-5">
                <div>
                  <h3 id="discount-eligibility" className="text-sm font-semibold">
                    Eligible products
                  </h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Select a category on its own, or use it to narrow your brands and products.
                  </p>
                </div>
                <div className="grid min-w-0 items-start gap-3 @sm:grid-cols-2">
                  <div className="min-w-0">
                    <FormField label="Brand">
                      {(field) => (
                        <NativeSelect
                          {...field}
                          value=""
                          onChange={(e) => {
                            const brand = brands.data?.items.find((b) => b.id === e.target.value);
                            if (brand && !selectedBrands.some((b) => b.id === brand.id))
                              setSelectedBrands([...selectedBrands, brand]);
                          }}
                        >
                          <option value="">Add a brand</option>
                          {brands.data?.items.map((b) => (
                            <option
                              key={b.id}
                              value={b.id}
                              disabled={selectedBrands.some((item) => item.id === b.id)}
                            >
                              {b.name}
                            </option>
                          ))}
                        </NativeSelect>
                      )}
                    </FormField>
                    <MasterPages
                      label="brands"
                      page={brandPage}
                      total={brands.data?.total ?? 0}
                      setPage={setBrandPage}
                    />
                    <SelectedTargets
                      label="Selected brands"
                      items={selectedBrands}
                      onRemove={(id) =>
                        setSelectedBrands((current) => current.filter((brand) => brand.id !== id))
                      }
                    />
                  </div>
                  <div className="min-w-0">
                    <FormField label="Category">
                      {(field) => (
                        <NativeSelect
                          {...field}
                          value={category?.id ?? ''}
                          onChange={(e) =>
                            setCategory(categories.data?.items.find((c) => c.id === e.target.value))
                          }
                        >
                          <option value="">All categories</option>
                          {category &&
                            !categories.data?.items.some((c) => c.id === category.id) && (
                              <option value={category.id}>{category.name}</option>
                            )}
                          {categories.data?.items.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </NativeSelect>
                      )}
                    </FormField>
                    <MasterPages
                      label="categories"
                      page={categoryPage}
                      total={categories.data?.total ?? 0}
                      setPage={setCategoryPage}
                    />
                  </div>
                </div>
                <div>
                  <Button
                    name="targets"
                    type="button"
                    variant="outline"
                    aria-describedby={
                      attempted && errors.targets ? 'discount-target-error' : undefined
                    }
                    onClick={() => setPicking(true)}
                  >
                    <ListPlus aria-hidden="true" /> Select products
                  </Button>
                  <SelectedTargets
                    label="Selected products"
                    items={[...products].map(([id, name]) => ({ id, name }))}
                    onRemove={(id) =>
                      setProducts((current) => {
                        const next = new Map(current);
                        next.delete(id);
                        return next;
                      })
                    }
                  />
                </div>
                {attempted && errors.targets && (
                  <p id="discount-target-error" role="alert" className="text-xs text-destructive">
                    {errors.targets}
                  </p>
                )}
                {categories.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    {problemMessage(categories.error)}
                  </p>
                )}
                {brands.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    {problemMessage(brands.error)}
                  </p>
                )}
              </section>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t bg-muted/30 px-5 py-3">
              {error && (
                <p role="alert" className="me-auto text-sm text-destructive">
                  {error}
                </p>
              )}
              {original && (
                <Button type="button" variant="outline" onClick={onCancel}>
                  Cancel
                </Button>
              )}
              <Button type="submit">
                {original ? <Save aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {pending ? 'Saving...' : original ? 'Update discount' : 'Create discount'}
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
      {picking && (
        <ProductLookupDialog
          mode="products"
          title="Select products"
          initialQuery=""
          actionLabel="Add"
          showUnit={false}
          onClose={() => setPicking(false)}
          onPickMany={(entries) =>
            setProducts((old) => {
              const next = new Map(old);
              for (const entry of entries) next.set(entry.productId, entry.productName);
              return next;
            })
          }
        />
      )}
    </Card>
  );
}

function SelectedTargets({
  label,
  items,
  onRemove,
}: {
  label: 'Selected brands' | 'Selected products';
  items: DiscountTargetLabel[];
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <ul aria-label={label} className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto p-0.5">
      {items.map(({ id, name }) => (
        <li key={id} className="max-w-full">
          <button
            type="button"
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-primary/20 bg-primary/5 px-2 py-1 text-xs font-medium hover:bg-primary/10"
            aria-label={label === 'Selected brands' ? `Remove brand ${name}` : `Remove ${name}`}
            onClick={() => onRemove(id)}
          >
            <span className="truncate">{name}</span>
            <X className="size-3 shrink-0" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function MasterPages({
  label,
  page,
  total,
  setPage,
}: {
  label: string;
  page: number;
  total: number;
  setPage: (value: number) => void;
}) {
  if (total <= 200) return null;
  return (
    <div className="flex gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={page === 1}
        onClick={() => setPage(page - 1)}
      >
        Previous {label}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={page * 200 >= total}
        onClick={() => setPage(page + 1)}
      >
        More {label}
      </Button>
    </div>
  );
}
