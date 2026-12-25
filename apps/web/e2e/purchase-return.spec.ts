import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type {
  GoodsReceipt,
  Product,
  PurchaseInvoice,
  UnitList,
  Vendor,
  WarehouseList,
} from '@erp/contracts';
import { signIn } from './sign-in.ts';

test('purchase return shows GRN rate and discount, then credits the invoiced vendor', async ({
  page,
}) => {
  await signIn(page, '/purchase-returns');
  const origin = new URL(page.url()).origin;
  const csrf = await page.request.get('/api/v1/auth/csrf');
  const headers = { origin, 'x-csrf-token': (await csrf.json()).token as string };
  const date = new Date().toISOString().slice(0, 10);
  const label = `Return ${randomUUID().slice(0, 8)}`;
  const unitId = ((await (await page.request.get('/api/v1/units')).json()) as UnitList).items[0]!
    .id;
  const warehouseId = (
    (await (await page.request.get('/api/v1/warehouses')).json()) as WarehouseList
  ).items[0]!.id;
  const vendorResponse = await page.request.post('/api/v1/vendors', {
    headers,
    data: { name: label },
  });
  expect(vendorResponse.ok(), await vendorResponse.text()).toBeTruthy();
  const vendorId = ((await vendorResponse.json()) as Vendor).id;
  const productResponse = await page.request.post('/api/v1/products', {
    headers,
    data: { name: label, productType: 'STOCK', baseUnitId: unitId },
  });
  expect(productResponse.ok(), await productResponse.text()).toBeTruthy();
  const variant = ((await productResponse.json()) as Product).variants[0]!;
  const draftResponse = await page.request.post('/api/v1/goods-receipts', {
    headers,
    data: {
      vendorId,
      warehouseId,
      businessDate: date,
      lines: [{ variantId: variant.id, receivedQuantity: '3', unitPrice: '10', discount: '2' }],
    },
  });
  expect(draftResponse.ok(), await draftResponse.text()).toBeTruthy();
  const draft = (await draftResponse.json()) as GoodsReceipt;
  const postedResponse = await page.request.post(`/api/v1/goods-receipts/${draft.id}/post`, {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { version: draft.version },
  });
  expect(postedResponse.ok(), await postedResponse.text()).toBeTruthy();
  const receipt = (await postedResponse.json()) as GoodsReceipt;
  const invoiceDraftResponse = await page.request.post('/api/v1/purchase-invoices', {
    headers,
    data: {
      vendorId,
      supplierInvoiceNumber: label,
      businessDate: date,
      lines: [
        { goodsReceiptLineId: receipt.lines[0]!.id, quantity: '3', unitPrice: '10', discount: '2' },
      ],
    },
  });
  expect(invoiceDraftResponse.ok(), await invoiceDraftResponse.text()).toBeTruthy();
  const invoiceDraft = (await invoiceDraftResponse.json()) as PurchaseInvoice;
  const invoiceResponse = await page.request.post(
    `/api/v1/purchase-invoices/${invoiceDraft.id}/post`,
    {
      headers: { ...headers, 'Idempotency-Key': randomUUID() },
      data: { version: invoiceDraft.version },
    },
  );
  expect(invoiceResponse.ok(), await invoiceResponse.text()).toBeTruthy();

  await page.reload();
  await page.getByRole('button', { name: 'New purchase return' }).click();
  const picker = page.getByRole('dialog', { name: 'Return goods from which GRN?' });
  await picker.getByLabel('Search GRNs').fill(label);
  await picker.getByRole('button', { name: new RegExp(receipt.documentNumber!) }).click();
  const form = page.getByRole('dialog', { name: 'New purchase return' });
  await expect(form).toContainText(label);
  await expect(form.getByRole('cell', { name: '10', exact: true })).toBeVisible();
  await expect(form.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await form.getByLabel(`Return quantity ${variant.sku}`).fill('1');
  await expect(form).toContainText('Estimated return total 8.00');
  await form.getByLabel('Return reason').fill('Damaged packaging');
  await form.getByRole('button', { name: 'Save draft return' }).click();
  const detail = page.getByRole('dialog', { name: 'Draft document' });
  await expect(detail.getByRole('button', { name: 'Post return' })).toBeVisible();
  await detail.getByRole('button', { name: 'Post return' }).click();
  await expect(page.getByRole('dialog')).toContainText('Vendor credit 8.00');
});
