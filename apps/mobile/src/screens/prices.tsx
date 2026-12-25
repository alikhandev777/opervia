import { Save } from 'lucide-react-native';
import { useTheme } from '../theme.tsx';
import {
  useGetProduct,
  useListProducts,
  useListVariantPrices,
  useSetVariantPrice,
} from '@erp/api-client';
import type { ProductVariant } from '@erp/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Text } from 'react-native';
import { amount, nonNegativeDecimal, todayIn, validDate } from '../lib/format.ts';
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

export function PricesScreen() {
  const { s } = useTheme();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const products = useListProducts({
    q: search.trim() || undefined,
    status: 'ACTIVE',
    page,
    pageSize: 25,
  });
  const product = useGetProduct(productId, { query: { enabled: !!productId } });
  const variant =
    product.data?.variants.find((v) => v.id === variantId) ??
    product.data?.variants.find((v) => v.status === 'ACTIVE');
  return (
    <>
      <Text style={s.title}>Product prices</Text>
      {productId ? (
        <>
          <Button
            title="Choose another product"
            secondary
            onPress={() => {
              setProductId('');
              setVariantId('');
            }}
          />
          <QueryState query={product}>
            {product.data && (
              <>
                <Text style={s.heading}>{product.data.name}</Text>
                <Select
                  label="Variant"
                  value={variant?.id ?? ''}
                  onChange={setVariantId}
                  options={product.data.variants
                    .filter((v) => v.status === 'ACTIVE')
                    .map((v) => ({ value: v.id, label: `${v.sku} · ${v.name}` }))}
                />
                {variant ? (
                  <PriceEditor key={variant.id} variant={variant} />
                ) : (
                  <Text style={s.muted}>No active variant.</Text>
                )}
              </>
            )}
          </QueryState>
        </>
      ) : (
        <>
          <Field
            label="Search products"
            value={search}
            onChangeText={(value) => {
              setSearch(value);
              setPage(1);
            }}
            maxLength={100}
          />
          <QueryState query={products}>
            {products.data?.items.map((p) => (
              <Card key={p.id}>
                <Text style={s.heading}>{p.name}</Text>
                <Text style={s.muted}>
                  {p.defaultSku} · Retail {amount(p.retailPrice)}
                </Text>
                <Button
                  title={`Edit price: ${p.name}`}
                  onPress={() => setProductId(p.id)}
                  secondary
                />
              </Card>
            ))}
            {!products.data?.items.length && <Text style={s.muted}>No products found.</Text>}
            <Pagination page={page} total={products.data?.total ?? 0} onChange={setPage} />
          </QueryState>
        </>
      )}
    </>
  );
}

function PriceEditor({ variant }: { variant: ProductVariant }) {
  const { s } = useTheme();
  const today = todayIn(useSession().activeOrganization?.timezone);
  const history = useListVariantPrices(variant.id);
  const current = history.data?.items.find(
    (p) => p.priceType === 'RETAIL' && p.effectiveTo === null,
  );
  const next = new Date(`${current?.effectiveFrom ?? today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const earliest =
    current && current.effectiveFrom >= today ? next.toISOString().slice(0, 10) : today;
  const [date, setDate] = useState('');
  const effectiveFrom = date || earliest;
  const [price, setPrice] = useState(variant.currentPrices.retail ?? '');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const save = useSetVariantPrice();
  const client = useQueryClient();
  function review() {
    setError('');
    setMessage('');
    if (!nonNegativeDecimal.test(price) || !validDate(effectiveFrom) || effectiveFrom < earliest) {
      setError(`Enter a non-negative price and an effective date on or after ${earliest}.`);
      return;
    }
    Alert.alert(
      'Confirm price change',
      `${variant.sku}\nNew retail price: ${price}\nEffective: ${effectiveFrom}\n${reason}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save price',
          onPress: () => {
            void save
              .mutateAsync({
                id: variant.id,
                data: { priceType: 'RETAIL', amount: price, effectiveFrom, reason: reason || null },
              })
              .then(async () => {
                setMessage(`Price saved. Effective ${effectiveFrom}.`);
                setDate('');
                await client.invalidateQueries();
              })
              .catch((e: unknown) => {
                setError(errorMessage(e));
                void history.refetch();
              });
          },
        },
      ],
    );
  }
  return (
    <QueryState query={history}>
      <Card>
        <Text style={s.heading}>Current retail {amount(variant.currentPrices.retail)}</Text>
        <Text style={s.muted}>Available from {earliest}</Text>
        <Field
          label="New retail price"
          value={price}
          onChangeText={setPrice}
          keyboardType="decimal-pad"
        />
        <Field label="Effective date (YYYY-MM-DD)" value={effectiveFrom} onChangeText={setDate} />
        <Field label="Reason (optional)" value={reason} onChangeText={setReason} maxLength={300} />
        {error && <Message>{error}</Message>}
        {message && (
          <Text accessibilityRole="alert" style={s.text}>
            {message}
          </Text>
        )}
        <Button
          title={save.isPending ? 'Saving…' : 'Review price change'}
          icon={Save}
          tone="success"
          onPress={review}
          disabled={save.isPending || history.isFetching}
        />
      </Card>
      <Text style={s.heading}>Retail price history</Text>
      {history.data?.items
        .filter((p) => p.priceType === 'RETAIL')
        .map((p) => (
          <Card key={p.id}>
            <Text style={s.heading}>{amount(p.amount)}</Text>
            <Text style={s.muted}>
              {p.effectiveFrom} to {p.effectiveTo ?? 'Open ended'}
            </Text>
            {p.reason && <Text style={s.text}>{p.reason}</Text>}
          </Card>
        ))}
    </QueryState>
  );
}
