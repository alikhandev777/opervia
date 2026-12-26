import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

const OPERATOR = 'platform@erp.example';

test('reference-sized cards show free pricing, paid trials and live website visibility', async ({
  browser,
}) => {
  test.setTimeout(90000);
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await signIn(page, '/platform/plans', OPERATOR);
  for (const template of ['free', 'premium']) {
    await page.getByRole('button', { name: 'New plan' }).click();
    await page.getByLabel('Start from').selectOption(template);
    await page.getByLabel('Code', { exact: true }).fill(`${template.toUpperCase()}-${suffix}`);
    await page
      .getByLabel('Name', { exact: true })
      .fill(`${template === 'free' ? 'Basic Free' : 'Premium'} ${suffix}`);
    await page.getByLabel('Normal price').fill(template === 'free' ? '5000' : '10000');
    if (template === 'premium') await page.getByLabel('Trial days').fill('15');
    await page.getByLabel('Show on website').check();
    await page.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  const visitor = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await visitor.goto('/#plans');
  const free = visitor.getByRole('article').filter({ hasText: `Basic Free ${suffix}` });
  const premium = visitor.getByRole('article').filter({ hasText: `Premium ${suffix}` });
  await expect(free).toContainText('Free forever');
  await expect(free).toContainText('PKR 0');
  await expect(premium).toContainText('PKR 5,000');
  await expect(premium).toContainText('15 Days Free Trial');
  await expect(premium).toContainText('No payment required during the trial');
  const freeBox = (await free.boundingBox())!;
  const premiumBox = (await premium.boundingBox())!;
  expect(freeBox.width).toBe(263);
  expect(premiumBox.width).toBe(263);
  expect(freeBox.height).toBe(premiumBox.height);
  expect(freeBox.height).toBeGreaterThanOrEqual(409);
  const freeButton = (await free.getByRole('link').boundingBox())!;
  const premiumButton = (await premium.getByRole('link').boundingBox())!;
  expect(freeButton.height).toBe(40);
  expect(premiumButton.height).toBe(40);
  expect(freeButton.y).toBe(premiumButton.y);
  await visitor
    .locator('#plans')
    .screenshot({ path: test.info().outputPath('pricing-desktop.png') });
  await visitor.setViewportSize({ width: 375, height: 812 });
  expect(
    await visitor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await expect(free.getByRole('link')).toBeVisible();
  await free.getByRole('link', { name: 'Choose plan' }).click();
  await expect(visitor.getByLabel('Upload receipt')).toHaveCount(0);
  await visitor.getByLabel('Business name').fill(`Free ${suffix}`);
  await visitor.getByLabel('Workspace code').fill(`FREE-${suffix}`);
  await visitor.getByLabel('Your name').fill('Free Owner');
  await visitor
    .getByLabel('Email', { exact: true })
    .fill(`free-${suffix.toLowerCase()}@e2e.example`);
  await visitor.getByLabel('Password', { exact: true }).fill('test-free-password-123');
  await visitor.getByLabel('Confirm password').fill('test-free-password-123');
  await visitor.getByRole('button', { name: 'Submit application' }).click();
  await expect(visitor.getByText('Your workspace is ready.', { exact: false })).toBeVisible();
  const freeRow = page.getByRole('row').filter({ hasText: `Basic Free ${suffix}` });
  await freeRow.getByRole('button', { name: 'Hide from website' }).click();
  await expect(freeRow.getByText('Hidden', { exact: true })).toBeVisible();
  await visitor.goto('/#plans');
  await expect(free).toHaveCount(0);
  await premium.getByRole('link', { name: 'Start 15-Day Free Trial' }).click();
  await expect(visitor.getByLabel('Upload receipt')).toHaveCount(0);
  await expect(visitor.getByText(/After the trial: PKR 5,000 per month/)).toBeVisible();
  await page.close();
  await visitor.close();
});

test('a workspace application is approved, viewed read-only and suspended by the operator', async ({
  browser,
}) => {
  test.setTimeout(90000);
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const code = `E2E-${suffix}`;
  const ownerEmail = `owner-${suffix.toLowerCase()}@e2e.example`;
  const ownerPassword = `pw-${randomUUID()}`;

  // 1. Publish a paid plan from the platform console.
  const page = await browser.newPage();
  await signIn(page, '/platform/plans', OPERATOR);
  await page.getByRole('button', { name: 'New plan' }).click();
  await page.getByLabel('Code').fill(`P-${suffix}`);
  await page.getByLabel('Name', { exact: true }).fill(`Shop ${suffix}`);
  await page.getByLabel('Monthly price').fill('2500');
  await page.getByLabel('Show on website').check();
  await page.getByLabel('Payment instructions').fill('Transfer to the test account.');
  await page.getByLabel('Maximum active users').fill('5');
  await page.getByLabel('Payroll').uncheck();
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`Shop ${suffix}`) })).toBeVisible();

  // 2. A visitor chooses a plan from the public landing page and uploads a receipt.
  const visitor = await browser.newPage();
  await visitor.goto('/');
  await expect(
    visitor.getByRole('heading', { name: 'Run your business in one connected workspace.' }),
  ).toBeVisible();
  await visitor
    .getByRole('article')
    .filter({ hasText: `Shop ${suffix}` })
    .getByRole('link', { name: 'Choose plan' })
    .click();
  await visitor.getByLabel('Business name').fill(`Traders ${suffix}`);
  await visitor.getByLabel('Workspace code').fill(code);
  await visitor.getByLabel('Your name').fill('E2E Owner');
  await visitor.getByLabel('Email').fill(ownerEmail);
  await visitor.getByLabel('Password', { exact: true }).fill(ownerPassword);
  await visitor.getByLabel('Confirm password').fill('mismatch-password');
  await visitor.getByLabel('Upload receipt').setInputFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 test receipt'),
  });
  await visitor.getByRole('button', { name: 'Submit application' }).click();
  await expect(visitor.getByText('Passwords do not match')).toBeVisible();
  await visitor.getByLabel('Confirm password').fill(ownerPassword);
  await visitor.getByRole('button', { name: 'Submit application' }).click();
  await expect(visitor.getByText(/payment proof were received/)).toBeVisible();
  await visitor.close();

  await page.getByRole('link', { name: 'Applications' }).click();
  const application = page.getByRole('row', { name: new RegExp(code) });
  await application.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByLabel('I have verified the payment against the account records.').check();
  await page.getByRole('button', { name: 'Approve and create' }).click();
  await expect(page.getByText(`on the Shop ${suffix} plan`)).toBeVisible();

  // 3. The operator views the workspace as its owner, read-only, then returns.
  await page.getByRole('link', { name: 'Tenants' }).click();
  await page.getByLabel('Search tenants').fill(code);
  const tenant = page.getByRole('row', { name: new RegExp(code) });
  await expect(tenant).toContainText(`Shop ${suffix}`);
  await tenant.getByRole('button', { name: 'Manage' }).click();
  await page.getByLabel('Reason for viewing').fill('E2E support check');
  await page.getByRole('button', { name: 'View as member' }).click();
  const banner = page.getByRole('status').filter({ hasText: 'Read-only view as' });
  await expect(banner).toContainText(ownerEmail);
  await expect(page.getByRole('link', { name: 'Tenants' })).toHaveCount(0);
  await page.goto('/organization');
  await expect(page.getByRole('heading', { name: 'Organization' }).first()).toBeVisible();
  await banner.getByRole('button', { name: 'End impersonation' }).click();
  await expect(page).toHaveURL(/\/platform\/tenants$/);
  await expect(banner).toHaveCount(0);

  // 4. The owner can sign in; after suspension the workspace is no longer available.
  const owner = await browser.newPage();
  await signIn(owner, '/organization', ownerEmail, ownerPassword);
  await expect(owner.getByRole('heading', { name: 'No organization selected' })).toHaveCount(0);

  await page.getByLabel('Search tenants').fill(code);
  await page
    .getByRole('row', { name: new RegExp(code) })
    .getByRole('button', { name: 'Manage' })
    .click();
  await page.getByLabel('Suspension reason').fill('E2E overdue invoice');
  await page.getByRole('button', { name: 'Suspend tenant' }).click();
  await expect(page.getByRole('button', { name: 'Reactivate tenant' })).toBeVisible();

  await owner.reload();
  await expect(owner.getByRole('heading', { name: 'No organization selected' })).toBeVisible();
  await owner.close();
  await page.close();
});
