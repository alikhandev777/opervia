import { Plus, Save, Trash2 } from 'lucide-react-native';
import { useTheme } from '../theme.tsx';
import {
  useCreateCatalogDiscount,
  useDeleteCatalogDiscount,
  useListBrands,
  useListCatalogDiscounts,
  useListCategories,
  useListProducts,
  useUpdateCatalogDiscount,
} from '@erp/api-client';
import type { CatalogDiscount, CatalogDiscountType } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { amount, nonNegativeDecimal, todayIn, validRange } from '../lib/format.ts';
import { useSession } from '../lib/session.tsx';
import {
  Button,
  Card,
  errorMessage,
  Field,
  Message,
  Pagination,
  QueryState,
  Select,
} from '../ui.tsx';

export function PromotionsScreen() {
  const { s } = useTheme();
  const today = todayIn(useSession().activeOrganization?.timezone);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<CatalogDiscount | 'new' | null>(null);
  const [error, setError] = useState('');
  const query = useListCatalogDiscounts({ q: search.trim() || undefined, page, pageSize: 25 });
  const remove = useDeleteCatalogDiscount();
  const client = useQueryClient();
  const businessDate = query.data?.businessDate ?? today;
  if (editor)
    return (
      <PromotionEditor
        initial={editor === 'new' ? undefined : editor}
        today={businessDate}
        onClose={() => setEditor(null)}
      />
    );
  return (
    <>
      <Text style={s.title}>Promotions</Text>
      <Button icon={Plus} title="Create promotion" onPress={() => setEditor('new')} />
      <Field
        label="Search promotions"
        value={search}
        onChangeText={(v) => {
          setSearch(v);
          setPage(1);
        }}
        maxLength={100}
      />
      {error && <Message>{error}</Message>}
      <QueryState query={query}>
        {query.data?.items.map((discount) => (
          <Card key={discount.id}>
            <Text style={s.heading}>{discount.name}</Text>
            <Text style={s.text}>
              {amount(discount.value)}
              {discount.discountType === 'PERCENTAGE' ? '%' : ' per base unit'} off ·{' '}
              {discount.productCount} products
            </Text>
            <Text style={s.muted}>
              {discount.startDate} to {discount.endDate} ·{' '}
              {discount.startDate > businessDate
                ? 'Scheduled'
                : discount.endDate < businessDate
                  ? 'Expired'
                  : 'Active'}
            </Text>
            <View style={s.row}>
              <Button title="Edit schedule" secondary onPress={() => setEditor(discount)} />
              <Button
                title="Delete promotion"
                icon={Trash2}
                tone="danger"
                secondary
                disabled={remove.isPending}
                onPress={() =>
                  Alert.alert(
                    'Delete promotion?',
                    `${discount.name} will stop applying to future checkouts. Posted receipts keep their discount.`,
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () => {
                          setError('');
                          void remove
                            .mutateAsync({ id: discount.id, params: { version: discount.version } })
                            .then(() => client.invalidateQueries())
                            .catch((e: unknown) => {
                              setError(errorMessage(e));
                              void query.refetch();
                            });
                        },
                      },
                    ],
                  )
                }
              />
            </View>
          </Card>
        ))}
        {!query.data?.items.length && <Text style={s.muted}>No promotions found.</Text>}
        <Pagination page={page} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
    </>
  );
}

function PromotionEditor({
  initial,
  today,
  onClose,
}: {
  initial?: CatalogDiscount;
  today: string;
  onClose: () => void;
}) {
  const { s } = useTheme();
  const [name, setName] = useState(initial?.name ?? '');
  const [startDate, setStart] = useState(initial?.startDate ?? today);
  const [endDate, setEnd] = useState(initial?.endDate ?? today);
  const [discountType, setType] = useState<CatalogDiscountType>(
    initial?.discountType ?? 'PERCENTAGE',
  );
  const [value, setValue] = useState(initial?.value ?? '');
  const [target, setTarget] = useState('product');
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const create = useCreateCatalogDiscount();
  const update = useUpdateCatalogDiscount();
  const client = useQueryClient();
  const busy = create.isPending || update.isPending;
  function review() {
    if (
      !name.trim() ||
      !validRange({ fromDate: startDate, toDate: endDate }) ||
      !nonNegativeDecimal.test(value) ||
      new ExactDecimal(value).lte(0) ||
      (discountType === 'PERCENTAGE' && new ExactDecimal(value).gt(100)) ||
      (!initial && !Object.keys(targets).length)
    ) {
      setError(
        'Enter a name, valid dates, a positive discount (percentage up to 100), and at least one target.',
      );
      return;
    }
    setError('');
    Alert.alert(
      'Confirm promotion',
      `${name}\n${value}${discountType === 'PERCENTAGE' ? '%' : ''} off\n${startDate} to ${endDate}\n${initial ? 'Existing product membership is retained.' : `${Object.keys(targets).length} ${target} target(s)`}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save promotion',
          onPress: () => {
            const terms = { name: name.trim(), startDate, endDate, discountType, value };
            const request = initial
              ? update.mutateAsync({ id: initial.id, data: { ...terms, version: initial.version } })
              : create.mutateAsync({
                  data: {
                    ...terms,
                    productIds: target === 'product' ? Object.keys(targets) : [],
                    brandIds: target === 'brand' ? Object.keys(targets) : [],
                    categoryId: target === 'category' ? Object.keys(targets)[0] : null,
                  },
                });
            void request
              .then(async () => {
                await client.invalidateQueries();
                onClose();
              })
              .catch((e: unknown) => setError(errorMessage(e)));
          },
        },
      ],
    );
  }
  return (
    <>
      <Text style={s.title}>{initial ? 'Edit promotion' : 'New promotion'}</Text>
      <Button title="Back to promotions" secondary onPress={onClose} disabled={busy} />
      <Field label="Promotion name" value={name} onChangeText={setName} maxLength={200} />
      <Select
        label="Discount type"
        value={discountType}
        onChange={(v) => setType(v as CatalogDiscountType)}
        options={[
          { value: 'PERCENTAGE', label: 'Percentage' },
          { value: 'FIXED', label: 'Fixed amount per base unit' },
        ]}
      />
      <Field
        label={discountType === 'PERCENTAGE' ? 'Percentage' : 'Discount amount'}
        value={value}
        onChangeText={setValue}
        keyboardType="decimal-pad"
      />
      <Field label="Start date (YYYY-MM-DD)" value={startDate} onChangeText={setStart} />
      <Field label="End date (YYYY-MM-DD)" value={endDate} onChangeText={setEnd} />
      <Button
        title="Start today"
        secondary
        onPress={() => {
          setStart(today);
          if (endDate < today) setEnd(today);
        }}
      />
      {initial ? (
        <Text style={s.muted}>{initial.productCount} products</Text>
      ) : (
        <>
          <Select
            label="Apply to"
            value={target}
            onChange={(v) => {
              setTarget(v);
              setTargets({});
            }}
            options={[
              { value: 'product', label: 'Selected products' },
              { value: 'brand', label: 'Selected brands' },
              { value: 'category', label: 'One category' },
            ]}
          />
          {Object.entries(targets).map(([id, label]) => (
            <Button
              key={id}
              title={`Remove ${label}`}
              secondary
              onPress={() =>
                setTargets((old) => {
                  const next = { ...old };
                  delete next[id];
                  return next;
                })
              }
            />
          ))}
          <Targets
            key={target}
            kind={target}
            selected={targets}
            onPick={(id, label) =>
              setTargets((old) =>
                target === 'category' ? { [id]: label } : { ...old, [id]: label },
              )
            }
          />
        </>
      )}
      {error && <Message>{error}</Message>}
      <Button
        icon={Save}
        tone="success"
        title={busy ? 'Saving…' : 'Review promotion'}
        disabled={busy}
        onPress={review}
      />
    </>
  );
}

function Targets({
  kind,
  selected,
  onPick,
}: {
  kind: string;
  selected: Record<string, string>;
  onPick: (id: string, label: string) => void;
}) {
  const { s } = useTheme();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const params = { status: 'ACTIVE' as const, page, pageSize: 25 };
  const products = useListProducts(
    { ...params, q: search.trim() || undefined },
    { query: { enabled: kind === 'product' } },
  );
  const brands = useListBrands(params, { query: { enabled: kind === 'brand' } });
  const categories = useListCategories(params, { query: { enabled: kind === 'category' } });
  const query = kind === 'product' ? products : kind === 'brand' ? brands : categories;
  return (
    <Card>
      <Text style={s.heading}>Choose {kind} targets</Text>
      {kind === 'product' && (
        <Field
          label="Search products"
          value={search}
          onChangeText={(v) => {
            setSearch(v);
            setPage(1);
          }}
          maxLength={100}
        />
      )}
      <QueryState query={query}>
        {query.data?.items.map((item) => (
          <Button
            key={item.id}
            title={selected[item.id] ? `Selected: ${item.name}` : item.name}
            disabled={!!selected[item.id]}
            secondary
            onPress={() => onPick(item.id, item.name)}
          />
        ))}
        <Pagination page={page} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
    </Card>
  );
}
