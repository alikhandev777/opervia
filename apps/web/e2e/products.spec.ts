import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

test('create products on their own page with a scanned or F2 code, update, delete and restore', async ({
  page,
}) => {
  await signIn(page, '/catalog/products');
  await page.getByRole('button', { name: 'New product' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/catalog/products/new');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Description')).toHaveCount(0);
  await expect(page.getByLabel('Barcode', { exact: true })).toHaveCount(0);

  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const code = page.getByLabel('Product code');

  // 1. No barcode on the item: F2 puts a system code into the same field.
  await expect(code).toBeFocused();
  await page.keyboard.press('F2');
  await expect(code).not.toHaveValue('');
  await expect(page.getByText('System generated code')).toBeVisible();
  const systemCode = await code.inputValue();
  await page.getByLabel('Product name').fill(`E2E system code ${suffix}`);
  await page.keyboard.press('Control+s');
  await expect(page).toHaveURL((url) => /^\/catalog\/products\/[0-9a-f-]{36}$/.test(url.pathname));
  await expect(page.getByRole('heading', { name: `E2E system code ${suffix}` })).toBeVisible();
  await expect(code).toHaveValue(systemCode);

  // 2. Item with its own barcode: scan it into the product code field.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/catalog/products/new');
  const barcode = `E2EP${suffix}`;
  await code.fill(barcode);
  await code.press('Enter');
  await expect(page.getByText('Code not in the catalog.')).toBeVisible();
  await expect(page.getByLabel('Product name')).toBeFocused();
  await page.keyboard.press('F2'); // ignored: the field already holds the scanned code
  await expect(code).toHaveValue(barcode);
  await page.getByLabel('Product name').fill(`E2E page product ${suffix}`);
  await page.getByLabel('HS code').fill('3304.99');
  await page.getByLabel('Cost price').fill('40');
  await page.getByLabel('Sales price').fill('65.5');
  await page.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(page).toHaveURL((url) => /^\/catalog\/products\/[0-9a-f-]{36}$/.test(url.pathname));
  await expect(page.getByRole('heading', { name: `E2E page product ${suffix}` })).toBeVisible();
  await expect(code).toHaveValue(barcode);
  await expect(page.getByText(/Item barcode · system code \S+/)).toBeVisible();
  await expect(page.getByLabel('HS code')).toHaveValue('3304.99');
  await expect(page.getByLabel('Sales price')).toHaveValue(/^65\.5/);
  const productUrl = page.url();

  // Update: master data and cost change now; a same-day price change starts tomorrow.
  await page.getByLabel('HS code').fill('3305.10');
  await page.getByLabel('Cost price').fill('42');
  await page.getByLabel('Sales price').fill('70');
  await expect(page.getByText('The price already changed today')).toBeVisible();
  await page.getByRole('button', { name: 'Update' }).click();
  await expect(page.getByText(/Product updated\. New sales price starts on \d{4}-\d{2}-\d{2}\./)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('HS code')).toHaveValue('3305.10');
  await expect(page.getByLabel('Cost price')).toHaveValue(/^42/);

  // Scanning an existing code on the new-product page points to the owning product.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await code.fill(barcode);
  await code.press('Enter');
  await expect(page.getByText(`E2E page product ${suffix}`)).toBeVisible();
  await page.getByRole('button', { name: 'Open that product' }).click();
  await expect(page).toHaveURL(productUrl);

  // Delete archives the product; Restore brings it back.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('archived, not erased');
  await confirm.getByRole('button', { name: 'Delete product' }).click();
  await expect(page.getByText('This product is deleted (archived).')).toBeVisible();
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('This product is deleted (archived).')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
});
