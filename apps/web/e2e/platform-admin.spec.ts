import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

const OPERATOR = 'platform@erp.example';

test('a workspace application is approved, viewed read-only and suspended by the operator', async ({
  browser,
}) => {
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const code = `E2E-${suffix}`;
  const ownerEmail = `owner-${suffix.toLowerCase()}@e2e.example`;
  const ownerPassword = `pw-${randomUUID()}`;

  // 1. A visitor applies from the sign-in page.
  const visitor = await browser.newPage();
  await visitor.goto('/login');
  await visitor.getByRole('link', { name: 'Create a workspace' }).click();
  await expect(visitor.getByText('Create your workspace')).toBeVisible();
  await visitor.getByLabel('Business name').fill(`Traders ${suffix}`);
  await visitor.getByLabel('Workspace code').fill(code);
  await visitor.getByLabel('Your name').fill('E2E Owner');
  await visitor.getByLabel('Email').fill(ownerEmail);
  await visitor.getByLabel('Password', { exact: true }).fill(ownerPassword);
  await visitor.getByLabel('Confirm password').fill('mismatch-password');
  await visitor.getByRole('button', { name: 'Submit application' }).click();
  await expect(visitor.getByText('Passwords do not match')).toBeVisible();
  await visitor.getByLabel('Confirm password').fill(ownerPassword);
  await visitor.getByRole('button', { name: 'Submit application' }).click();
  await expect(visitor.getByText('waiting for review')).toBeVisible();
  await visitor.close();

  // 2. The operator approves it on a new plan.
  const page = await browser.newPage();
  await signIn(page, '/platform/plans', OPERATOR);
  await page.getByRole('button', { name: 'New plan' }).click();
  await page.getByLabel('Code').fill(`P-${suffix}`);
  await page.getByLabel('Name', { exact: true }).fill(`Shop ${suffix}`);
  await page.getByLabel('Maximum active users').fill('5');
  await page.getByLabel('Payroll').uncheck();
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`Shop ${suffix}`) })).toBeVisible();

  await page.getByRole('link', { name: 'Applications' }).click();
  const application = page.getByRole('row', { name: new RegExp(code) });
  await application.getByRole('button', { name: 'Approve', exact: true }).click();
  await page
    .getByLabel('Plan')
    .selectOption({ label: `Shop ${suffix} · 5 users · Unlimited branches` });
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
