import { randomUUID } from 'node:crypto';
import type { Product, UnitList } from '@erp/contracts';
import { expect, test } from '@playwright/test';
import { chooseOption } from './choose-option.ts';
import { signIn } from './sign-in.ts';

test('schedule a catalog discount and sell the product at the discounted total', async ({
  page,
}) => {
  await signIn(page, '/catalog/discounts');
  const units = await page.request.get('/api/v1/units');
  const unit = ((await units.json()) as UnitList).items[0]!;
  const csrf = await page.request.get('/api/v1/auth/csrf');
  const suffix = randomUUID().slice(0, 8);
  const name = `Weekend ${suffix}`;
  const headers = { 'x-csrf-token': (await csrf.json()).token, origin: new URL(page.url()).origin };
  const brand = await page.request.post('/api/v1/brands', {
    headers,
    data: { code: 'D' + suffix.toUpperCase(), name: 'Dove ' + suffix },
  });
  const category = await page.request.post('/api/v1/categories', {
    headers,
    data: { code: 'S' + suffix.toUpperCase(), name: 'Skin Care ' + suffix },
  });
  expect(brand.ok() && category.ok()).toBeTruthy();
  const brandId = (await brand.json()).id;
  const categoryId = (await category.json()).id;
  const created = await page.request.post('/api/v1/products', {
    headers,
    data: {
      name: `Discount service ${suffix}`,
      baseUnitId: unit.id,
      brandId,
      categoryId,
      productType: 'SERVICE',
      defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const sku = ((await created.json()) as Product).variants[0]!.sku;
  // The fixture was created outside the browser after its initial catalog preload.
  await page.reload();
  await page.getByLabel('Discount name').fill(name);
  await page.getByLabel('Percentage (%)', { exact: true }).fill('15');
  await page.getByRole('button', { name: 'Select products' }).click();
  await page.getByLabel('Lookup barcode, description or price').fill(sku);
  await page.getByRole('button', { name: `Select ${sku}`, exact: true }).click();
  await page.getByRole('button', { name: /Add 1 selected/ }).click();
  await page.getByRole('button', { name: 'Create discount' }).click();
  const row = page
    .getByRole('table', { name: 'Discount schedule' })
    .getByRole('row')
    .filter({ hasText: name });
  await expect(row).toContainText('Active');
  await expect(row).toContainText('15%');
  const search = page.getByRole('searchbox', { name: 'Search discounts by name' });
  await search.fill('unmatched-' + suffix);
  await expect(page.getByText(`No discounts match "unmatched-${suffix}".`)).toBeVisible();
  await search.fill(name.slice(2).toUpperCase());
  await expect(row).toBeVisible();
  await search.clear();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: `Remove Discount service ${suffix}` }).click();
  await chooseOption(page.getByLabel('Brand', { exact: true }), { value: brandId });
  await chooseOption(page.getByLabel('Category', { exact: true }), { value: categoryId });
  await page.getByLabel('Percentage (%)', { exact: true }).fill('20');
  await page.getByRole('button', { name: 'Update discount' }).click();
  await expect(row).toContainText('20%');
  await page.goto('/pos-terminal');
  const scanner = page.getByLabel('Scan barcode or SKU');
  await scanner.fill(sku);
  await scanner.press('Enter');
  await expect(page.getByRole('table', { name: 'Sale items' })).toContainText(name);
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toContainText(
    '80.00',
  );
  const posted = page.waitForResponse(
    (r) => r.url().endsWith('/pos/checkouts') && r.request().method() === 'POST',
  );
  await page.keyboard.press('Control+s');
  const invoice = await posted;
  expect(invoice.ok(), await invoice.text()).toBeTruthy();
  expect(await invoice.json()).toMatchObject({
    lines: [{ catalogDiscountName: name }],
    totals: { gross: expect.stringMatching(/^80\.0+$/) },
  });
  await page.goto('/catalog/discounts');
  await row.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete discount', exact: true }).click();
  await expect(row).toHaveCount(0);
});

test('aligns discount fields on desktop, stacks on mobile and explains invalid entries inline', async ({
  page,
}, info) => {
  await signIn(page, '/catalog/discounts');
  const name = page.getByLabel('Discount name', { exact: true });
  const value = page.getByLabel('Percentage (%)', { exact: true });
  const eligibility = page.getByRole('region', { name: 'Eligible products' });
  const details = page.getByRole('region', { name: 'Discount details' });
  const editor = page.locator('section[data-slot="card"]').filter({ has: name });
  await page.setViewportSize({ width: 1366, height: 850 });
  await expect(eligibility).toBeVisible();
  expect((await eligibility.boundingBox())!.x).toBeGreaterThan((await details.boundingBox())!.x);
  await info.attach('Desktop discount form', {
    body: await editor.screenshot({ path: info.outputPath('discount-desktop.png') }),
    contentType: 'image/png',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await eligibility.boundingBox())!.y).toBeGreaterThan((await details.boundingBox())!.y);
  expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await info.attach('Mobile discount form', {
    body: await editor.screenshot({ path: info.outputPath('discount-mobile.png') }),
    contentType: 'image/png',
  });
  await page.getByRole('button', { name: 'Create discount' }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription('Enter a discount name.');
  await name.fill('Weekend');
  await value.fill('101');
  await expect(value).toHaveAccessibleDescription('Enter a percentage of 100 or less.');
  await value.fill('10');
  await page.getByLabel('Start date').fill('2026-12-10');
  const end = page.getByLabel('End date (inclusive)');
  await end.fill('2026-12-09');
  await page.getByRole('button', { name: 'Create discount' }).click();
  await expect(end).toBeFocused();
  await expect(end).toHaveAccessibleDescription('Choose an end date on or after the start date.');
  await end.fill('2026-12-10');
  await page.getByRole('button', { name: 'Create discount' }).click();
  await expect(page.getByRole('button', { name: 'Select products' })).toBeFocused();
});
