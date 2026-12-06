import { expect, test } from '@playwright/test';
import type { GoodsReceipt, Product, UnitList, Vendor, WarehouseList } from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import { signIn } from './sign-in.ts';

test('new purchasing forms show only the automatic document number for the selected year', async ({
  page,
}) => {
  await signIn(page, '/dashboard');
  await page.goto('/purchase-orders');
  const po = page.getByLabel('PO no.', { exact: true });
  await expect(po).toHaveValue(/^PO-\d{4}-\d{6}$/);
  await expect(po).not.toBeEditable();
  await page.goto('/grn');
  const grn = page.getByLabel('GRN no.', { exact: true });
  await expect(grn).toHaveValue(/^GRN-\d{4}-\d{6}$/);
  await page.getByLabel('Date', { exact: true }).fill('2031-03-01');
  await expect(grn).toHaveValue(/^GRN-2031-\d{6}$/);
  for (const label of ['Invoice no.', 'Batch no.']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }

  const discount = page.getByLabel('Disc % all rows', { exact: true });
  const applyDiscount = page.getByRole('button', { name: 'Apply discount to all rows' });
  const tax = page.getByLabel('Tax % all rows', { exact: true });
  const applyTax = page.getByRole('button', { name: 'Apply tax to all rows' });
  for (const width of [1365, 960, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const [discountBox, discountButton, taxBox, taxButton] = await Promise.all(
      [discount, applyDiscount, tax, applyTax].map((field) => field.boundingBox()),
    );
    expect(discountBox!.y).toBeCloseTo(discountButton!.y, 0);
    expect(taxBox!.y).toBeCloseTo(taxButton!.y, 0);
    expect(discountBox!.width).toBeCloseTo(taxBox!.width, 0);
    expect(taxButton!.x + taxButton!.width).toBeLessThanOrEqual(width);
    expect(await grn.evaluate((field) => field.scrollWidth <= field.clientWidth)).toBe(true);
  }
  await page.goto('/grn-list');
  await expect(page).toHaveURL((url) => url.pathname === '/grn');
  const list = page.getByRole('dialog', { name: 'Saved GRNs' });
  await expect(list.getByRole('table')).toBeVisible();
  await list.getByRole('button', { name: 'Close' }).click();
  await expect(grn).toHaveValue(/^GRN-2031-\d{6}$/);
});

test('scan a receipt item and print a selling label with or without its retail price', async ({
  page,
}) => {
  await signIn(page, '/dashboard');
  const origin = new URL(page.url()).origin;
  const csrf = await page.request.get('/api/v1/auth/csrf');
  const headers = { origin, 'x-csrf-token': (await csrf.json()).token as string };
  const units = await page.request.get('/api/v1/units');
  const unitId = ((await units.json()) as UnitList).items[0]!.id;
  const code = 'LABEL' + randomUUID().slice(0, 8);
  const product = await page.request.post('/api/v1/products', {
    headers,
    data: {
      name: 'Label ' + code,
      productType: 'STOCK',
      baseUnitId: unitId,
      defaultVariant: { retailPrice: '17.25', priceEffectiveFrom: '2026-01-01' },
    },
  });
  expect(product.ok(), await product.text()).toBeTruthy();
  const variant = ((await product.json()) as Product).variants[0]!;
  const barcode = await page.request.post('/api/v1/product-variants/' + variant.id + '/barcodes', {
    headers,
    data: { barcode: code },
  });
  expect(barcode.ok(), await barcode.text()).toBeTruthy();
  await page.goto('/grn');
  await expect(page.getByRole('button', { name: 'Search (F1)' })).toHaveCount(0);
  const print = page.getByRole('button', { name: 'Print barcodes' });
  await expect(print).toBeDisabled();
  const plus = page.getByRole('button', { name: 'New product' });
  await expect(plus).toHaveText('');
  const scan = page.getByLabel('Scan or enter product');
  await expect(scan).toHaveAttribute('placeholder', /Barcode or SKU/);
  await scan.fill(code);
  await scan.press('Enter');
  await expect(print).toBeEnabled();
  await print.click();
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.printCalled = 'yes';
    };
  });
  for (const withPrice of [true, false]) {
    await page
      .getByRole('button', { name: withPrice ? 'With retail price' : 'Without price' })
      .click();
    await expect(page.locator('body')).toHaveAttribute('data-print-called', 'yes');
    await page.emulateMedia({ media: 'print' });
    const label = page.locator('.grn-barcode-sheet article');
    await expect(label).toBeVisible();
    await expect(label.locator('svg text')).toHaveText(code);
    expect(await label.locator('svg rect').count()).toBeGreaterThan(1);
    if (withPrice) await expect(label).toContainText('17.25');
    else await expect(label).not.toContainText('17.25');
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => {
      delete document.body.dataset.printCalled;
      window.dispatchEvent(new Event('afterprint'));
    });
    await expect(label).toHaveCount(0);
  }
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  const vendor = await page.request.post('/api/v1/vendors', {
    headers,
    data: { name: 'Vendor ' + code },
  });
  expect(vendor.ok(), await vendor.text()).toBeTruthy();
  const warehouses = await page.request.get('/api/v1/warehouses');
  const receipt = await page.request.post('/api/v1/goods-receipts', {
    headers,
    data: {
      vendorId: ((await vendor.json()) as Vendor).id,
      warehouseId: ((await warehouses.json()) as WarehouseList).items[0]!.id,
      businessDate: '2026-01-01',
      reference: code,
      lines: [{ variantId: variant.id, receivedQuantity: '1', unitPrice: '10' }],
    },
  });
  expect(receipt.ok(), await receipt.text()).toBeTruthy();
  const saved = (await receipt.json()) as GoodsReceipt;
  await page.getByRole('button', { name: 'Saved GRNs' }).click();
  const list = page.getByRole('dialog', { name: 'Saved GRNs' });
  await list.getByLabel('Search').fill(code);
  const row = list.getByRole('row', {
    name: 'Open GRN ' + saved.documentNumber + ' from Vendor ' + code,
  });
  await row.click();
  await page.getByRole('button', { name: 'Open GRN', exact: true }).click();
  await expect(page.getByLabel('GRN no.', { exact: true })).toHaveValue(saved.documentNumber!);
  await expect(page.getByLabel('Delivery note / reference')).toHaveValue(code);
  await expect(page).toHaveURL((url) => url.pathname === '/grn');
});
