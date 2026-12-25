import { randomUUID } from 'node:crypto';
import {
  configureApiClient,
  createNativeTransport,
  resetCsrfToken,
  login,
  logout,
  getCurrentSession,
  getDashboard,
  listInventoryItems,
  listSalesInvoices,
  listSalesReturns,
  getProfitAndLoss,
  getReportTable,
  exportReportTable,
  listFinancialAccounts,
  getFinancialAccountStatement,
  listUnits,
  createProduct,
  getProduct,
  setVariantPrice,
  createCatalogDiscount,
  updateCatalogDiscount,
  deleteCatalogDiscount,
  getCatalogDiscount,
  listTransactionNotifications,
} from '@erp/api-client';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

test('native session transport shares reports, prices and promotions with the web app', async ({
  page,
}) => {
  test.setTimeout(90_000);
  let saved: string | null = null;
  const baseUrl = 'http://127.0.0.1:3100/api/v1';
  const storage = {
    read: async () => saved,
    write: async (v: string) => {
      saved = v;
    },
    clear: async () => {
      saved = null;
    },
  };
  const transport = createNativeTransport({ baseUrl, fetch: globalThis.fetch, store: storage });
  configureApiClient({
    baseUrl,
    fetch: transport.fetch,
    getScope: () => ({}),
    onUnauthenticated: () => undefined,
  });
  resetCsrfToken();
  const session = await login({
    email: 'owner@erp.example',
    password: process.env.ERP_E2E_PASSWORD!,
  });
  resetCsrfToken();
  expect(session.activeOrganization).not.toBeNull();
  expect(saved).toContain('erp_session');
  expect(saved).not.toContain('csrf');
  const restored = createNativeTransport({ baseUrl, fetch: globalThis.fetch, store: storage });
  await restored.restore();
  configureApiClient({ fetch: restored.fetch });
  expect((await getCurrentSession()).user.id).toBe(session.user.id);
  const dashboard = await getDashboard();
  const range = { fromDate: dashboard.asOf, toDate: dashboard.asOf };
  await listInventoryItems({ pageSize: 25 });
  await listSalesInvoices(range);
  await listSalesReturns(range);
  const profit = await getProfitAndLoss(range);
  expect(typeof profit.netProfit).toBe('string');
  await getReportTable('journal-register', range);
  expect(typeof (await exportReportTable('sales-by-period', range))).toBe('string');
  const accounts = await listFinancialAccounts();
  const cash = accounts.items.find((a) => a.kind === 'CASH');
  if (cash)
    expect(typeof (await getFinancialAccountStatement(cash.id, range)).closingBalance).toBe(
      'string',
    );

  const suffix = randomUUID().slice(0, 8);
  const unit = (await listUnits({ pageSize: 1 })).items[0]!;
  const product = await createProduct({
    name: `Mobile fixture ${suffix}`,
    productType: 'SERVICE',
    baseUnitId: unit.id,
    defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
  });
  await setVariantPrice(product.variants[0]!.id, {
    priceType: 'RETAIL',
    amount: '125.50',
    effectiveFrom: dashboard.asOf,
    reason: 'Native integration test',
  });
  expect((await getProduct(product.id)).variants[0]!.currentPrices.retail).toMatch(/^125\.50*$/);
  const discount = await createCatalogDiscount({
    name: `Mobile promotion ${suffix}`,
    startDate: dashboard.asOf,
    endDate: dashboard.asOf,
    discountType: 'PERCENTAGE',
    value: '10',
    productIds: [product.id],
    brandIds: [],
  });
  const edited = await updateCatalogDiscount(discount.id, {
    version: discount.version,
    name: discount.name,
    startDate: discount.startDate,
    endDate: discount.endDate,
    discountType: 'PERCENTAGE',
    value: '15',
  });
  expect((await getCatalogDiscount(discount.id)).discount.value).toMatch(/^15(?:\.0+)?$/);

  // A separate browser session sees the same writes made by the native transport.
  await signIn(page, '/catalog/discounts');
  await page.getByRole('searchbox', { name: 'Search discounts by name' }).fill(discount.name);
  await expect(page.getByRole('table', { name: 'Discount schedule' })).toContainText('15%');
  const browserProduct = await page.request.get(`/api/v1/products/${product.id}`);
  expect((await browserProduct.json()).variants[0].currentPrices.retail).toMatch(/^125\.50*$/);
  const previousIds = new Set(
    (await listTransactionNotifications({ pageSize: 200 })).items.map((item) => item.id),
  );
  const browserCsrf = await page.request.get('/api/v1/auth/csrf');
  const browserEdit = await page.request.put(`/api/v1/catalog-discounts/${discount.id}`, {
    headers: { 'x-csrf-token': (await browserCsrf.json()).token },
    data: {
      version: edited.version,
      name: edited.name,
      startDate: edited.startDate,
      endDate: edited.endDate,
      discountType: 'PERCENTAGE',
      value: '20',
    },
  });
  expect(browserEdit.status()).toBe(200);
  await expect
    .poll(async () =>
      (await listTransactionNotifications({ pageSize: 200 })).items
        .filter((item) => !previousIds.has(item.id))
        .map((item) => item.title),
    )
    .toContain('Promotion updated');
  expect((await getCatalogDiscount(discount.id)).discount.value).toMatch(/^20(?:\.0+)?$/);
  await deleteCatalogDiscount(discount.id, { version: (await browserEdit.json()).version });
  await page.reload();
  await expect(page.getByRole('table', { name: 'Discount schedule' })).not.toContainText(
    discount.name,
  );
  await logout();
  resetCsrfToken();
  expect(saved).toBeNull();
  await expect(getCurrentSession()).rejects.toMatchObject({ status: 401 });
});
