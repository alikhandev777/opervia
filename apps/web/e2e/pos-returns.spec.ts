import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type {
  InventoryItemList,
  PosQuote,
  Product,
  SalesInvoice,
  StockAdjustment,
  UnitList,
  WarehouseList,
} from '@erp/contracts';
import { signIn } from './sign-in.ts';
import { chooseOption } from './choose-option.ts';

test('POS Return mode allows scanning without an invoice and reprices a partial return from the original receipt', async ({
  page,
}) => {
  await signIn(page, '/pos-terminal');
  const origin = new URL(page.url()).origin;
  async function get<T>(path: string): Promise<T> {
    const response = await page.request.get(`${origin}/api/v1${path}`);
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()) as T;
  }
  async function post<T>(path: string, data: unknown, key?: string): Promise<T> {
    const csrf = await get<{ token: string }>('/auth/csrf');
    const response = await page.request.post(`${origin}/api/v1${path}`, {
      data,
      headers: {
        'x-csrf-token': csrf.token,
        origin,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()) as T;
  }
  const warehouse = (await get<WarehouseList>('/warehouses?status=ACTIVE')).items[0]!;
  const unit = (await get<UnitList>('/units')).items.find((row) => row.decimals === 0)!;
  const product = await post<Product>('/products', {
    name: `POS returned stock ${randomUUID().slice(0, 8)}`,
    productType: 'STOCK',
    baseUnitId: unit.id,
    defaultVariant: { retailPrice: '100', priceEffectiveFrom: '2020-01-01' },
  });
  const variant = product.variants[0]!;
  const barcode = `RET${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  await post(`/product-variants/${variant.id}/barcodes`, { barcode });
  const input = { warehouseId: warehouse.id, lines: [{ variantId: variant.id, quantity: '1' }] };
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const datePart = (type: string) => parts.find((part) => part.type === type)?.value;
  const opening = await post<StockAdjustment>('/stock-adjustments', {
    kind: 'OPENING',
    warehouseId: warehouse.id,
    businessDate: `${datePart('year')}-${datePart('month')}-${datePart('day')}`,
    reason: 'POS Return mode test',
    lines: [{ variantId: variant.id, quantity: '3', unitCost: '40' }],
  });
  await post(`/stock-adjustments/${opening.id}/post`, { version: opening.version }, randomUUID());
  async function quantity() {
    const result = await get<InventoryItemList>(
      `/inventory/items?warehouseId=${warehouse.id}&q=${encodeURIComponent(variant.sku)}`,
    );
    return Number(result.items.find((row) => row.variantId === variant.id)?.quantity);
  }
  expect(await quantity()).toBe(3);
  const saleInput = { ...input, orderDiscount: '10', lines: [{ variantId: variant.id, quantity: '2', unitPrice: '100', discount: '40' }] };
  const quote = await post<PosQuote>('/pos/quotes', saleInput);
  const key = randomUUID();
  const invoice = await post<SalesInvoice>(
    '/pos/checkouts',
    {
      ...saleInput,
      overrideReason: 'Original invoice rate',
      quoteVersion: quote.quoteVersion,
      clientCommandId: key,
      tenders: [{ method: 'CASH', amount: quote.totals.gross }],
    },
    key,
  );
  expect(await quantity()).toBe(1);
  expect(Number(invoice.totals.gross)).toBe(150);
  // The promotional price is no longer current when the customer returns one item.
  await post(`/product-variants/${variant.id}/prices`, {
    priceType: 'RETAIL', amount: '150', effectiveFrom: quote.businessDate,
  });

  await page.reload();
  const location = page.getByLabel('Selling warehouse');
  if (await location.count()) await chooseOption(location, warehouse.id);
  const toggle = page.getByRole('checkbox', { name: 'Return mode' });
  const scanner = page.getByLabel('Scan barcode or SKU');
  const grid = page.getByRole('table', { name: 'Sale items' });
  const summary = page.getByRole('region', { name: 'Sale totals and payment' });
  await expect(toggle).toBeEnabled();
  await expect(scanner).toBeEnabled();
  await toggle.check();
  await expect(grid).toBeVisible();
  await expect(summary).toBeVisible();
  await expect(page.getByLabel('Find customer')).toBeVisible();
  const sourceInvoice = page.getByLabel('Original invoice number');
  await expect(sourceInvoice).toBeVisible();
  await expect(scanner).toBeEnabled();
  await expect(page.getByRole('button', { name: 'F1 Products' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'F6 Stock' })).toBeEnabled();
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByLabel('Quantity 1')).toHaveValue('1');
  await expect(summary).toContainText(/-150(?:\.00)?/);
  await sourceInvoice.fill(invoice.documentNumber);
  await expect(scanner).toBeEnabled();
  await sourceInvoice.press('Enter');
  await expect(scanner).toBeEnabled();
  await expect(page.getByLabel('Quantity 1')).toHaveValue('1');
  await expect(summary).toContainText(/-75(?:\.00)?/);
  await expect(page.getByLabel('Sale price 1')).toHaveValue(/100(?:\.0+)?/);
  await expect(page.getByLabel('Line discount 1')).toHaveValue(/20(?:\.0+)?/);
  expect(await quantity()).toBe(1);
  await page.getByRole('checkbox', { name: 'Print', exact: true }).uncheck();
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/v1/pos/checkouts') && r.request().method() === 'POST');
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  await page.getByLabel('Quantity 1').press('Control+s');
  const response = await posted;
  expect(response.ok(), await response.text()).toBeTruthy();
  const receipt = (await response.json()) as SalesInvoice;
  expect(Number(receipt.totals.gross)).toBe(-75);
  expect(Number(receipt.paidTotal)).toBe(-75);
  expect(Number(receipt.lines[0]!.quantity)).toBe(-1);
  expect(await quantity()).toBe(2);
  expect((await get<SalesInvoice>(`/sales-invoices/${invoice.id}`)).returnStatus).toBe('PARTIAL');
  await expect(grid).toBeVisible();
  await expect(toggle).toBeEnabled();
  // Next return without an invoice uses the current price, and does not modify the original sale.
  await expect(sourceInvoice).toHaveValue('');
  await scanner.fill(barcode);
  await scanner.press('Enter');
  await expect(page.getByLabel('Quantity 1')).toHaveValue('1');
  await expect(summary).toContainText(/-150(?:\.00)?/);
  // A mistyped number must not silently become a current-price refund.
  await sourceInvoice.fill('NOT-A-REAL-INVOICE');
  await expect(scanner).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save (Ctrl+S)', exact: true })).toBeDisabled();
  await sourceInvoice.clear();
  await expect(summary).toContainText(/-150(?:\.00)?/);
  const unlinkedPosted = page.waitForResponse((r) => r.url().endsWith('/api/v1/pos/checkouts') && r.request().method() === 'POST');
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  await page.getByLabel('Quantity 1').press('Control+s');
  const unlinkedResponse = await unlinkedPosted;
  expect(unlinkedResponse.ok(), await unlinkedResponse.text()).toBeTruthy();
  expect(unlinkedResponse.request().postDataJSON()).not.toHaveProperty('returnInvoiceId');
  const unlinked = (await unlinkedResponse.json()) as SalesInvoice;
  expect(Number(unlinked.totals.gross)).toBe(-150);
  expect(Number(unlinked.paidTotal)).toBe(-150);
  expect(await quantity()).toBe(3);
  expect((await get<SalesInvoice>(`/sales-invoices/${invoice.id}`)).returnStatus).toBe('PARTIAL');
  await expect(toggle).toBeEnabled();
  await toggle.uncheck();
  await expect(sourceInvoice).toHaveCount(0);
  await expect(scanner).toBeEnabled();
  // Reopening an eligible receipt must not depend on a second return-detail request.
  await page.route(`**/api/v1/sales-returns/${unlinked.id}`, (route) => route.abort());
  await page.goto('/sales');
  await page.getByRole('table', { name: 'Sales invoices' }).getByRole('row').filter({ hasText: unlinked.documentNumber }).click();
  await expect(page).toHaveURL(/pos-terminal\?invoice=/);
  await expect(page.getByRole('table', { name: 'Sale items' })).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(page.getByLabel('Quantity 1')).toHaveValue('1');
  await expect(summary).toContainText(/-150(?:\.00)?/);
  await expect(page.getByRole('button', { name: 'Save (Ctrl+S)', exact: true })).toBeDisabled();
  const remove = page.getByRole('button', { name: 'Delete (Ctrl+D)', exact: true });
  await expect(remove).toBeEnabled();
  const update = page.getByRole('button', { name: 'Update (Ctrl+U)', exact: true });
  await expect(update).toBeEnabled();
  await update.click();
  const updateDialog = page.getByRole('dialog', { name: `Update return ${unlinked.documentNumber}?` });
  const reverseAndEdit = updateDialog.getByRole('button', { name: 'Reverse and open draft' });
  await expect(updateDialog.getByLabel('Correction reason')).toBeFocused();
  await expect(reverseAndEdit).toBeDisabled();
  await updateDialog.getByLabel('Correction reason').fill('Incorrect quantity');
  await expect(reverseAndEdit).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(updateDialog).toHaveCount(0);
  await expect(update).toBeFocused();
  expect((await get<SalesInvoice>(`/sales-invoices/${unlinked.id}`)).voided).toBe(false);
  await page.keyboard.press('Control+u');
  await expect(updateDialog.getByLabel('Correction reason')).toHaveValue('');
  await updateDialog.getByRole('checkbox', { name: 'I have recovered PKR 150 in cash.' }).check();
  await expect(reverseAndEdit).toBeDisabled();
  await updateDialog.getByLabel('Correction reason').fill('Incorrect quantity');
  await reverseAndEdit.click();
  await expect(page.getByLabel('Quantity 1')).toBeEditable();
  await expect(toggle).toBeChecked();
  expect((await get<SalesInvoice>(`/sales-invoices/${unlinked.id}`)).voided).toBe(true);
  expect(await quantity()).toBe(2);
  await page.getByLabel('Quantity 1').fill('2');
  await expect(summary).toContainText(/-300(?:\.00)?/);
  await expect(page.getByText('Server-priced', { exact: false })).toBeVisible();
  const replacementPosted = page.waitForResponse((r) =>
    r.url().endsWith('/api/v1/pos/checkouts') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Save (Ctrl+S)', exact: true }).click();
  const replacementResponse = await replacementPosted;
  expect(replacementResponse.ok(), await replacementResponse.text()).toBeTruthy();
  const replacement = (await replacementResponse.json()) as SalesInvoice;
  expect(replacement.id).not.toBe(unlinked.id);
  expect(Number(replacement.totals.gross)).toBe(-300);
  expect(await quantity()).toBe(4);
  await page.getByRole('button', { name: 'Last invoice (Ctrl+X)', exact: true }).click();
  await expect(update).toBeEnabled();
  await remove.click();
  const deleteDialog = page.getByRole('dialog', { name: `Delete return ${replacement.documentNumber}?` });
  await deleteDialog.getByLabel('Correction reason').fill('Incorrect return');
  await deleteDialog.getByRole('checkbox', { name: 'I have recovered PKR 300 in cash.' }).check();
  await deleteDialog.getByRole('button', { name: 'Reverse return' }).click();
  await expect(page.getByText(`${replacement.documentNumber} reversed. Inventory and cash updated.`)).toBeVisible();
  expect(await quantity()).toBe(2);
  expect((await get<SalesInvoice>(`/sales-invoices/${replacement.id}`)).voided).toBe(true);

});
