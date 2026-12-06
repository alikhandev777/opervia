import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Product, UnitList, SalesInvoiceList, PosQuoteRequest } from '@erp/contracts';
import { signIn } from './sign-in.ts';
import { chooseOption } from './choose-option.ts';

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
  let catalogRequests = 0;
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === 'GET' &&
      (/^\/api\/v1\/products(?:\/|$)/.test(path) || path === '/api/v1/units')
    )
      catalogRequests++;
  });
  await scanner.press('F1');
  await expect(page.getByRole('button', { name: 'Add selected (Enter)' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  const loadedRequests = catalogRequests;
  await lookup.press('Escape');
  await scanner.press('F1');
  await expect(page.getByRole('button', { name: 'Add selected (Enter)' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  expect(catalogRequests).toBe(loadedRequests);
  // Filters share the exact column tracks with their headers, including the numeric price.
  const lookupTable = page.getByRole('table', { name: 'Product lookup results' });
  for (const [heading, filter] of [
    ['SKU / barcode', 'Filter barcode or SKU'],
    ['Product / description', 'Filter description'],
    ['Retail price', 'Filter retail price'],
  ] as const) {
    const headerBox = await lookupTable.getByRole('columnheader', { name: heading }).boundingBox();
    const filterBox = await lookupTable.getByLabel(filter).locator('..').boundingBox();
    expect(headerBox).not.toBeNull();
    expect(filterBox).not.toBeNull();
    expect(Math.abs(headerBox!.x - filterBox!.x)).toBeLessThan(2);
    expect(Math.abs(headerBox!.width - filterBox!.width)).toBeLessThan(2);
  }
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
  // Deliberate one-request failure in this browser test only: the catalog price must still be
  // visible, but it must not be submitted as an override or treated as an authoritative quote.
  await page.route(
    '**/api/v1/pos/quotes',
    async (route) => {
      const payload = route.request().postDataJSON() as PosQuoteRequest;
      expect(payload.lines[0]?.unitPrice).toBeUndefined();
      expect(payload.lines[0]).not.toHaveProperty('catalogPrice');
      await route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        json: {
          type: 'about:blank',
          title: 'Quote unavailable',
          status: 422,
          code: 'WALK_IN_MISSING',
          detail: 'No walk-in customer is configured; select a customer.',
        },
      });
    },
    { times: 1 },
  );
  await page.getByLabel('Filter retail price').press('Enter');
  await expect(scanner).toBeFocused();
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('1');
  await expect(page.getByLabel('Sale price 1', { exact: true })).toHaveValue('100.00');
  await expect(page.getByText('Prices not confirmed', { exact: false })).toBeVisible();
  await expect(
    page.getByRole('table', { name: 'Sale items' }).getByText('Estimate', { exact: true }),
  ).toBeVisible();
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('Sale price 1', { exact: true })).toHaveValue('100.00');
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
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
  // All distinct cart rows must remain rendered, even when the viewport cannot fit them.
  const thirdProduct = await post<Product>('/products', {
    name: `E2E third ${suffix}`,
    productType: 'SERVICE',
    baseUnitId: unit.id,
    defaultVariant: {
      retailPrice: '75',
      priceEffectiveFrom: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    },
  });
  await scanner.fill(stockProduct.variants[0]!.sku);
  await scanner.press('Enter');
  await expect(page.getByText('2 lines', { exact: false })).toBeVisible();
  await scanner.fill(thirdProduct.variants[0]!.sku);
  await scanner.press('Enter');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(3);
  const extraProducts: Product[] = [];
  for (let i = 0; i < 5; i++) {
    extraProducts.push(
      await post<Product>('/products', {
        name: `E2E extra ${suffix} ${i}`,
        productType: 'SERVICE',
        baseUnitId: unit.id,
        defaultVariant: {
          retailPrice: '10',
          priceEffectiveFrom: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
        },
      }),
    );
  }
  for (const extra of extraProducts) {
    await scanner.fill(extra.variants[0]!.sku);
    await scanner.press('Enter');
    await expect(page.getByRole('table', { name: 'Sale items' })).toContainText(extra.name);
  }
  const cartTable = page.getByRole('table', { name: 'Sale items' });
  const removes = cartTable.getByRole('button', { name: 'Remove', exact: true });
  await expect(removes).toHaveCount(8);
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  const cartScroll = page.getByRole('region', { name: 'Scrollable sale items' });
  const summary = page.getByRole('region', { name: 'Sale totals and payment' });
  const footer = cartTable.locator('tfoot');
  expect(await page.locator('#main').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(
    true,
  );
  expect(await cartScroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await cartScroll.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe('none');
  const scrollBounds = (await cartScroll.boundingBox())!;
  const footerBefore = (await footer.boundingBox())!;
  expect(
    Math.abs(footerBefore.y + footerBefore.height - scrollBounds.y - scrollBounds.height),
  ).toBeLessThan(2);
  await cartScroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  const footerAtTop = (await footer.boundingBox())!;
  expect(Math.abs(footerAtTop.y - footerBefore.y)).toBeLessThan(2);
  const summaryBefore = (await summary.boundingBox())!;
  const firstRow = cartTable.locator('tbody tr').first();
  const rowBefore = (await firstRow.boundingBox())!;
  await page.route(
    '**/api/v1/pos/quotes',
    async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.getByLabel('Quantity 1', { exact: true }).fill('2');
  await expect(page.getByText('Confirming prices…', { exact: false })).toBeVisible();
  const summaryDuring = (await summary.boundingBox())!;
  const rowDuring = (await firstRow.boundingBox())!;
  expect(Math.abs(summaryDuring.y - summaryBefore.y)).toBeLessThan(2);
  expect(Math.abs(summaryDuring.height - summaryBefore.height)).toBeLessThan(2);
  expect(Math.abs(rowDuring.height - rowBefore.height)).toBeLessThan(2);
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  await page.getByLabel('Quantity 1', { exact: true }).fill('1');
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(removes).toHaveCount(8);
  await expect(page.getByRole('region', { name: 'Sale totals and payment' })).toContainText(
    '348.45',
  );
  await page.setViewportSize({ width: 946, height: 546 });
  await expect(removes).toHaveCount(8);
  const tableBounds = await cartTable.boundingBox();
  const summaryBounds = await page
    .getByRole('region', { name: 'Sale totals and payment' })
    .boundingBox();
  expect(tableBounds).not.toBeNull();
  expect(summaryBounds).not.toBeNull();
  expect(summaryBounds!.y).toBeGreaterThanOrEqual(tableBounds!.y + tableBounds!.height);
  await removes.last().scrollIntoViewIfNeeded();
  await expect(removes.last()).toBeInViewport();
  await page.setViewportSize({ width: 1365, height: 630 });
  for (let remaining = 8; remaining > 1; remaining--) {
    await removes.last().click();
    await expect(removes).toHaveCount(remaining - 1);
  }
  const heldLabel = `Refresh cart ${suffix}`;
  await page.locator('#pos-hold-label').fill(heldLabel);
  await page.getByRole('button', { name: 'Hold', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('option', { name: heldLabel })).toHaveCount(1);
  await chooseOption(page.getByLabel('Recall held cart'), { label: heldLabel });
  await expect(page.getByRole('table', { name: 'Sale items' })).toContainText('100.00');
  await page.getByLabel('Quantity 1', { exact: true }).fill('2');
  await page.keyboard.press('Control+u');
  await expect(page.getByText('Held draft updated')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('2');
  await page.getByLabel('Quantity 1', { exact: true }).fill('1');
  await page.keyboard.press('Control+u');
  await expect(page.getByText('Held draft updated')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('1');
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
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
  await expect(page.getByLabel('Print', { exact: true })).toBeChecked();
  await page.evaluate(() => {
    window.print = () => {
      const receipt = document.querySelector('.pos-auto-print .erp-sale-print');
      if (receipt) document.body.dataset.printedReceipt = receipt.textContent ?? '';
      window.dispatchEvent(new Event('afterprint'));
    };
  });
  await page.keyboard.press('Control+s');
  await expect(page.locator('body')).toHaveAttribute('data-printed-receipt', /SALES RECEIPT/);
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Last invoice (Ctrl+X)' })).toBeEnabled();
  await page.keyboard.press('Control+x');
  await expect(page.getByRole('button', { name: 'Reprint', exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Sale items' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+x');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Last invoice (Ctrl+X)' })).toBeEnabled();
  await page.keyboard.press('Control+x');
  await expect(page.getByRole('button', { name: 'Reprint', exact: true })).toBeVisible();
  const list = await get<SalesInvoiceList>('/sales-invoices?channel=POS');
  const invoice = list.items[0]!;
  expect(invoice.shiftId).toBeNull();
  await page.goto('/sales');
  await page.getByRole('row').filter({ hasText: invoice.documentNumber }).first().click();
  await expect(page).toHaveURL(/pos-terminal\?invoice=/);
  await expect(page.getByRole('button', { name: 'Reprint', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save (Ctrl+S)', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Return items' }).click();
  await page.getByLabel(`Return quantity ${product.variants[0]!.sku}`).fill('1');
  await page.getByLabel('Return reason').fill('E2E full refund');
  await expect(page.getByLabel('Register shift (required for cash refund)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add confirmed refund' }).click();
  await page.getByLabel('Refund amount').fill('100');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Post return', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'refunded' })).toBeVisible();
  await page.goto('/pos-terminal');
  await expect(page.getByLabel('Print', { exact: true })).toBeChecked();
  await page.getByLabel('Print', { exact: true }).uncheck();
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.unexpectedPrint = 'yes';
    };
  });
  // Simulate a failed background quote. Save must make a fresh quote and post
  // without requiring a second Ctrl+S when the server total matches the estimate.
  await page.route('**/api/v1/pos/quotes', (route) => route.abort(), { times: 1 });
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByText('Prices not confirmed', { exact: false })).toBeVisible();
  // An input-level keyboard handler must not swallow the POS shortcut.
  const quantityInput = page.getByLabel('Quantity 1', { exact: true });
  await quantityInput.evaluate((el) => {
    el.addEventListener('keydown', (event) => {
      if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's')
        event.stopPropagation();
    });
  });
  const savedResponse = page.waitForResponse((r) => r.url().endsWith('/api/v1/pos/checkouts') && r.request().method() === 'POST');
  await quantityInput.press('Control+s');
  const saved = await savedResponse;
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await expect(page.getByText(/Sale saved ·/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-unexpected-print', 'yes');
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(1);
  page.once('dialog', (d) => void d.accept());
  await page.keyboard.press('Control+d');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(1);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
});
