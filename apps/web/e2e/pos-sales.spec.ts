import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { PosShift, Product, UnitList, SalesInvoiceList } from '@erp/contracts';
import { signIn } from './sign-in.ts';

test('sell an actual catalog service from the terminal, print preview data and refund it', async ({
  page,
}) => {
  await signIn(page, '/pos-shifts');
  const register = page.getByLabel('Register', { exact: true });
  await expect(register.locator('option').nth(1)).toBeAttached();
  await register.selectOption({ index: 1 });
  await page.getByLabel('Existing cash in drawer').fill('0');
  await page.getByRole('button', { name: 'Open shift', exact: true }).click();
  await expect(page.getByText(/ — OPEN$/)).toBeVisible();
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
  const shifts = await get<{ items: PosShift[] }>('/pos/shifts?status=OPEN');
  const shift = shifts.items[0]!;
  const units = await get<UnitList>('/units');
  const unit = units.items.find((u) => u.decimals === 0)!;
  const suffix = randomUUID().slice(0, 8);
  const product = await post<Product>('/products', {
    name: `E2E service ${suffix}`,
    productType: 'SERVICE',
    baseUnitId: unit.id,
    defaultVariant: { retailPrice: '100', priceEffectiveFrom: shift.businessDate },
  });
  await page.goto('/pos-terminal');
  await page.getByLabel('Select your open register shift').selectOption(shift.id);
  await page.getByLabel('Scan barcode or SKU').fill(product.variants[0]!.sku);
  await page.getByLabel('Scan barcode or SKU').press('Enter');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Payment (F10)' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Complete sale (F12)' }).click();
  await expect(page.getByRole('region', { name: 'Posted sale receipt' })).toBeVisible();
  const list = await get<SalesInvoiceList>('/sales-invoices?shiftId=' + shift.id);
  const invoice = list.items[0]!;
  await page.goto('/sales');
  await page.getByRole('button', { name: invoice.documentNumber, exact: true }).click();
  await expect(page.getByText('DUPLICATE / REPRINT')).toBeVisible();
  await page.getByRole('button', { name: 'Return items' }).click();
  await page.getByLabel(`Return quantity ${product.variants[0]!.sku}`).fill('1');
  await page.getByLabel('Return reason').fill('E2E full refund');
  await page.getByLabel('Register shift (required for cash refund)').selectOption(shift.id);
  await page.getByRole('button', { name: 'Add confirmed refund' }).click();
  await page.getByLabel('Refund amount').fill('100');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Post return', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'refunded' })).toBeVisible();
  await page.goto('/pos-shifts');
  await page.getByRole('button', { name: shift.registerCode, exact: true }).first().click();
  await page.getByLabel('Counted drawer cash').fill('0');
  await page.getByRole('button', { name: 'Confirm and close shift' }).click();
  await expect(page.getByText(/ — CLOSED$/)).toBeVisible();
});
