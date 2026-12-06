import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { chooseOption } from './choose-option.ts';

/** The E2E database is reset with every committed migration, so the journal is the expected count. */
const MIGRATION_COUNT = (
  JSON.parse(
    readFileSync(
      new URL('../../../packages/db/migrations/meta/_journal.json', import.meta.url),
      'utf8',
    ),
  ) as { entries: unknown[] }
).entries.length;

test.describe('Phase 0 vertical slice (real API + PostgreSQL)', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });
  test('status page renders live data from the database', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'System status' })).toBeVisible();
    await expect(page.getByText('Database up')).toBeVisible();
    await expect(page.getByText('Operational', { exact: true })).toBeVisible();
    const migrations = page
      .locator('dt', { hasText: 'Applied migrations' })
      .locator('xpath=following-sibling::dd[1]');
    await expect(migrations).toHaveText(String(MIGRATION_COUNT));
  });

  test('contract probe: CSRF cookie flow and exact server-side decimals', async ({
    page,
    context,
  }) => {
    await page.goto('/system/contract-probe');
    await page.getByRole('button', { name: 'Submit probe' }).click();
    // 10.125 × 3 = 30.375 → HALF_UP at 2 dp
    await expect(page.getByTestId('line-total')).toHaveText('PKR 30.38');

    const csrfCookie = (await context.cookies()).find((c) => c.name === 'erp_csrf');
    expect(csrfCookie).toMatchObject({ httpOnly: true, sameSite: 'Strict' });

    await page.getByLabel('Unit amount').fill('1.125');
    await page.getByLabel('Quantity').fill('1');
    await chooseOption(page.getByLabel('Rounding (header)'), 'HALF_EVEN');
    await page.getByRole('button', { name: 'Submit probe' }).click();
    await expect(page.getByTestId('line-total')).toHaveText('PKR 1.12');
  });

  test('server contract validation errors map onto form fields', async ({ page }) => {
    await page.goto('/system/contract-probe');
    await page.getByLabel(/Validate in the browser first/).uncheck();
    await chooseOption(page.getByLabel('Result scale (query)'), '7');
    await page.getByLabel('Currency').fill('PK');
    await page.getByRole('button', { name: 'Submit probe' }).click();
    await expect(page.getByText('The server rejected the request')).toBeVisible();
    await expect(page.getByLabel('Currency')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[id$="-scale-error"]')).toContainText('6');
  });

  test('keyboard-only: skip link, navigation and form submission', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'System status' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.getByRole('link', { name: 'Contract probe' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Contract probe' })).toBeVisible();
    await page.getByLabel('Quantity').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('line-total')).toHaveText('PKR 30.38');
  });
});
