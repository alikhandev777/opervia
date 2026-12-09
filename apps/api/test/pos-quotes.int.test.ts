import type {
  PosQuote,
  PosShift,
  Product,
  ProductList,
  BarcodeLookup,
  TaxComponent,
  TaxGroup,
  UnitList,
} from '@erp/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  idem,
  ownerSession,
  provisionTenant,
  type ApiResponse,
  type ApiSession,
  type Tenant,
} from './helpers/session.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function ok<T>(response: ApiResponse<T>): T {
  expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(200);
  expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
  return response.body;
}

describe('POS cart quote: real PostgreSQL and HTTP contract', () => {
  let t: TestApp;
  let owner: ApiSession;
  let other: ApiSession;
  let tenant: Tenant;

  beforeAll(async () => {
    t = await startTestApp();
    tenant = await provisionTenant(t.app, 'POSQUOTE');
    owner = await ownerSession(t.app, tenant);
    other = await ownerSession(t.app, await provisionTenant(t.app, 'QUOTEOTHER'));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('ranks exact codes ahead of descriptions, matches effective retail prices and isolates tenants', async () => {
    const unit = ok(await owner.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const exact = ok(
      await owner.post<Product>('/products', {
        name: 'Z lookup exact',
        productType: 'SERVICE',
        baseUnitId: unit.id,
        description: 'Keyboard lookup special description',
        defaultVariant: { retailPrice: '987.65', priceEffectiveFrom: yesterday },
      }),
    );
    const sku = exact.variants[0]!.sku;
    const otherMatch = ok(
      await owner.post<Product>('/products', {
        name: 'A lookup text match',
        productType: 'SERVICE',
        baseUnitId: unit.id,
        description: `A description containing ${sku}`,
      }),
    );
    const search = async (q: string) =>
      ok(
        await owner.get<ProductList>(
          `/products?status=ACTIVE&pageSize=1&q=${encodeURIComponent(q)}`,
        ),
      );
    const ranked = await search(sku);
    expect(ranked.items[0]?.id).toBe(exact.id);
    expect(ranked.total).toBeGreaterThanOrEqual(2);
    expect((await search('Keyboard lookup special description')).items[0]?.id).toBe(exact.id);
    expect((await search('987.65')).items[0]?.id).toBe(exact.id);
    const barcode = 'LOOKUP-TEST-98765';
    ok(await owner.post(`/product-variants/${exact.variants[0]!.id}/barcodes`, { barcode }));
    expect((await search(barcode)).items[0]?.id).toBe(exact.id);
    expect((await search('8765')).items[0]?.id).toBe(exact.id);
    const filtered = async (query: string) =>
      ok(await owner.get<ProductList>(`/products?status=ACTIVE&pageSize=1&${query}`));
    expect(
      (await filtered('barcode=8765&description=special&retailPrice=987.650')).items[0]?.id,
    ).toBe(exact.id);
    expect((await filtered('barcode=8765&description=not-present')).total).toBe(0);
    expect((await filtered('barcode=8765&retailPrice=1')).total).toBe(0);
    expect((await filtered('barcode=%25')).total).toBe(0); // literal wildcard
    expect((await owner.get('/products?retailPrice=not-a-price')).status).toBe(400);
    expect(
      ok(await other.get<ProductList>('/products?barcode=8765&retailPrice=987.65')).total,
    ).toBe(0);
    const withVariant = ok(
      await owner.post<Product>(`/products/${exact.id}/variants`, {
        name: 'Second variant',
        barcode: 'SECOND-1234',
      }),
    );
    const second = withVariant.variants.find((v) => v.id !== exact.variants[0]!.id)!;
    ok(
      await owner.post(`/product-variants/${second.id}/prices`, {
        priceType: 'RETAIL',
        amount: '123.45',
        effectiveFrom: yesterday,
      }),
    );
    expect((await filtered('barcode=8765&retailPrice=123.45')).total).toBe(0);
    expect((await filtered('barcode=1234&retailPrice=123.45')).items[0]?.id).toBe(exact.id);
    expect(ok(await owner.get<BarcodeLookup>(`/barcodes/lookup?code=${barcode}`)).variantId).toBe(
      exact.variants[0]!.id,
    );
    expect(
      ok(await other.get<ProductList>('/products?q=Keyboard%20lookup%20special%20description'))
        .total,
    ).toBe(0);
    expect((await other.get(`/barcodes/lookup?code=${barcode}`)).status).toBe(404);
    expect(otherMatch.id).not.toBe(exact.id);
    ok(
      await owner.request<Product>('PATCH', `/products/${exact.id}`, {
        version: exact.version,
        status: 'INACTIVE',
      }),
    );
    expect((await owner.get(`/barcodes/lookup?code=${barcode}`)).status).toBe(404);
  });

  it('quotes configured output tax, enforces the final price floor and never posts stock or accounting', async () => {
    const shift = ok(
      await owner.post<PosShift>('/pos/shifts', {
        registerId: tenant.registerId,
        openingFloat: '0',
      }),
    );
    const date = shift.businessDate;
    const prior = new Date(`${date}T00:00:00Z`);
    prior.setUTCDate(prior.getUTCDate() - 1);
    const before = prior.toISOString().slice(0, 10);
    const tax = ok(
      await owner.post<TaxComponent>('/tax-components', {
        code: 'TESTSALE',
        name: 'Test sales tax',
        appliesTo: 'SALE',
        basis: 'SALE_NET',
        behavior: 'EXCLUSIVE',
        rate: '0.1',
        effectiveFrom: before,
      }),
    );
    const group = ok(
      await owner.post<TaxGroup>('/tax-groups', {
        code: 'TESTGROUP',
        name: 'Test tax group',
        componentIds: [tax.id],
      }),
    );
    const unit = ok(await owner.get<UnitList>('/units')).items.find((u) => u.decimals === 0)!;
    const product = ok(
      await owner.post<Product>('/products', {
        name: 'Quote item',
        productType: 'STOCK',
        baseUnitId: unit.id,
        saleTaxGroupId: group.id,
        defaultVariant: { retailPrice: '100', priceEffectiveFrom: before },
      }),
    );
    const variantId = product.variants[0]!.id;
    ok(
      await owner.post(`/product-variants/${variantId}/prices`, {
        priceType: 'MIN_SALE',
        amount: '90',
        effectiveFrom: before,
      }),
    );
    const input = { shiftId: shift.id, lines: [{ variantId, quantity: '2' }] };
    const path = '/pos/quotes';
    const quote = ok(await owner.post<PosQuote>(path, input));
    expect(quote.totals).toMatchObject({ net: '200.00', tax: '20.00', gross: '220.00' });
    expect(quote.lines[0]).toMatchObject({ unitId: unit.id, available: '0' });
    expect(quote.quoteVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(ok(await owner.post<PosQuote>(path, input)).quoteVersion).toBe(quote.quoteVersion);
    const discounted = ok(await owner.post<PosQuote>(path, { ...input, orderDiscount: '20' }));
    expect(discounted.totals).toMatchObject({ net: '180.00', tax: '18.00', gross: '198.00' });
    expect(discounted.quoteVersion).not.toBe(quote.quoteVersion);
    const tooLow = await owner.post(path, { ...input, orderDiscount: '21' });
    expect(tooLow.status).toBe(422);
    expect(tooLow.body).toMatchObject({ code: 'BELOW_MIN_SALE_PRICE' });
    expect(
      (await owner.post(path, { ...input, lines: [{ variantId, quantity: '1.5' }] })).status,
    ).toBe(422);
    expect((await owner.post(path, { ...input, orderDiscount: '0.001' })).status).toBe(422);
    expect((await other.post(path, input)).status).toBe(404);
    const missingLocation = await owner.post(path, { lines: input.lines });
    expect(missingLocation.status).toBe(422);
    expect(missingLocation.body).toMatchObject({ code: 'POS_LOCATION_REQUIRED' });
    const ambiguousLocation = await owner.post(path, { ...input, warehouseId: shift.warehouseId });
    expect(ambiguousLocation.status).toBe(422);
    expect(ambiguousLocation.body).toMatchObject({ code: 'POS_LOCATION_REQUIRED' });
    const missingLines = await owner.post(path, { shiftId: shift.id });
    expect(missingLines.status).toBe(400);
    expect(missingLines.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    ok(
      await owner.post(`/product-variants/${variantId}/prices`, {
        priceType: 'RETAIL',
        amount: '120',
        effectiveFrom: date,
      }),
    );
    const changed = ok(await owner.post<PosQuote>(path, input));
    expect(changed.totals.gross).toBe('264.00');
    expect(changed.quoteVersion).not.toBe(quote.quoteVersion);
    for (const table of ['sales_invoices', 'stock_movements', 'journal_entries', 'open_items']) {
      const result = await t.database!.pool.query(
        `select count(*)::int as n from ${table} where org_id = $1`,
        [tenant.orgId],
      );
      expect(result.rows[0].n).toBe(0);
    }
    ok(
      await owner.post(
        `/pos/shifts/${shift.id}/close`,
        { version: shift.version, countedCash: '0' },
        idem(),
      ),
    );
    expect((await owner.post(path, input)).status).toBe(409);
  });
});
