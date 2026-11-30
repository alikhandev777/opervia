import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Product, UnitList, SalesInvoiceList } from '@erp/contracts';
import { signIn } from './sign-in.ts';

test('sell an actual catalog service from the terminal, print preview data and refund it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1365, height: 630 });
  await signIn(page, '/pos-terminal');
  await expect(page.getByRole('table', { name: 'Sale items' })).toBeVisible();
  await expect(page.getByLabel('Select your open register shift')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toBeVisible();
  await expect(page.getByText('Register unavailable')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await page.getByRole('button', { name: 'Close sidebar' }).click();
  const origin = new URL(page.url()).origin;
  async function get<T>(path: string): Promise<T> {
    const r = await page.request.get(`${origin}/api/v1${path}`);
    expect(r.ok(), await r.text()).toBeTruthy();
    return (await r.json()) as T;
  }
  async function post<T>(path: string, data: unknown): Promise<T> {
    const csrf = await get<{ token: string }>('/auth/csrf');
    const r = await page.request.post(`${origin}/api/v1${path}`, {
      data,
      headers: { 'x-csrf-token': csrf.token, origin },
    });
    expect(r.ok(), await r.text()).toBeTruthy();
    return (await r.json()) as T;
  }
  const units = await get<UnitList>('/units');
  const unit = units.items.find((u) => u.decimals === 0)!;
  const suffix = randomUUID().slice(0, 8);
  const product = await post<Product>('/products', {
    name: `E2E service ${suffix}`,
    productType: 'SERVICE',
    description: `Lookup description ${suffix}`,
    baseUnitId: unit.id,
    defaultVariant: {
      retailPrice: '100',
      priceEffectiveFrom: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    },
  });
  const barcode = `E2E${suffix.toUpperCase()}`;
  await post(`/product-variants/${product.variants[0]!.id}/barcodes`, { barcode });
  const stockProduct = await post<Product>('/products', {
    name: `E2E stock ${suffix}`,
    productType: 'STOCK',
    baseUnitId: unit.id,
    defaultVariant: {
      retailPrice: '123.45',
      priceEffectiveFrom: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    },
  });
  await page.goto('/pos-terminal');
  const scanner = page.getByLabel('Scan barcode or SKU');
  await expect(scanner).toBeFocused();
  await expect(page.getByText('Select product', { exact: true })).toHaveCount(0);
  await scanner.press('F6');
  const lookup = page.getByLabel('Lookup barcode, description or price');
  await expect(lookup).toBeFocused();
  await lookup.fill(stockProduct.variants[0]!.sku);
  const stockRow = page
    .getByRole('table', { name: 'Stock lookup results' })
    .getByRole('row')
    .filter({ hasText: stockProduct.variants[0]!.sku });
  await expect(stockRow).toContainText('123.45');
  await expect(stockRow.getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await lookup.press('Escape');
  await expect(scanner).toBeFocused();
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await scanner.press('F1');
  await page.getByLabel('Filter barcode or SKU').fill(barcode.slice(-4));
  await page.getByLabel('Filter description').fill(`Lookup description ${suffix}`);
  await page.getByLabel('Filter retail price').fill('100.0');
  const productRow = page
    .getByRole('table', { name: 'Product lookup results' })
    .getByRole('row')
    .filter({ hasText: product.variants[0]!.sku });
  await expect(productRow).toContainText('100.00');
  await page.getByLabel('Filter retail price').fill('99999');
  await expect(page.getByText('No matching active variants.')).toBeVisible();
  await page.getByLabel('Filter retail price').fill('100');
  await expect(productRow).toContainText('100.00');
  await page.getByLabel('Filter retail price').press('Enter');
  await expect(scanner).toBeFocused();
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('1');
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('2');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(1);
  await scanner.press('F2');
  await expect(page.getByLabel('Quantity 1', { exact: true })).toBeFocused();
  await page.getByLabel('Quantity 1', { exact: true }).fill('1');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Sale items' })).toContainText('100.00');
  await page.getByLabel('Quantity 1', { exact: true }).fill('2');
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toContainText(
    '200.00',
  );
  await page.getByLabel('Quantity 1', { exact: true }).fill('1');
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toContainText(
    '100.00',
  );
  const methods = page.getByRole('group', { name: 'Payment method' });
  for (const method of ['Cash', 'Card', 'Credit', 'Bank', 'Wallet', 'Split']) {
    await expect(methods.getByRole('radio', { name: method, exact: true })).toBeVisible();
  }
  await methods.getByRole('radio', { name: 'Credit' }).check();
  await page.keyboard.press('F10');
  await expect(
    page.getByText('Select a customer with credit permission before starting a credit sale.'),
  ).toBeVisible();
  await methods.getByRole('radio', { name: 'Card' }).check();
  await page.keyboard.press('F10');
  await expect(page.getByLabel('Confirmed transaction reference')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Complete sale (F12)' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await methods.getByRole('radio', { name: 'Split' }).check();
  await page.keyboard.press('F10');
  await expect(page.getByRole('button', { name: 'Add split payment' })).toBeVisible();
  await page.keyboard.press('Escape');
  await methods.getByRole('radio', { name: 'Cash' }).check();
  await page.keyboard.press('F10');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Cash received (optional)').fill('150');
  const bounds = await page.getByRole('button', { name: 'Complete sale (F12)' }).boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(630);
  expect(await page.locator('#main').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(
    true,
  );
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toContainText('50');
  await page.keyboard.press('F12');
  await expect(page.getByRole('button', { name: 'Complete sale (F12)' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Posted sale receipt' })).toBeVisible();
  const list = await get<SalesInvoiceList>('/sales-invoices?channel=POS');
  const invoice = list.items[0]!;
  expect(invoice.shiftId).toBeNull();
  await page.goto('/sales');
  await page.getByRole('button', { name: invoice.documentNumber, exact: true }).click();
  await expect(page.getByText('DUPLICATE / REPRINT')).toBeVisible();
  await page.getByRole('button', { name: 'Return items' }).click();
  await page.getByLabel(`Return quantity ${product.variants[0]!.sku}`).fill('1');
  await page.getByLabel('Return reason').fill('E2E full refund');
  await expect(page.getByLabel('Register shift (required for cash refund)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add confirmed refund' }).click();
  await page.getByLabel('Refund amount').fill('100');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Post return', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'refunded' })).toBeVisible();
});
